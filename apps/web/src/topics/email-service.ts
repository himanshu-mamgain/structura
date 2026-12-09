import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, json, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written for Structura from general knowledge, not adapted from a source.
// The simulator sends one email to a group of people at other companies and works out, from the
// inputs: how many SMTP sessions are opened, how many bytes cross the network, which recipients
// get the mail at once, which wait for a retry and which bounce.

const BODY_BYTES = 20_000 // the text and headers of a normal email: 20 KB
const RETRY_DELAYS_MIN = [5, 10, 20, 40, 60] // then 60 every time, like a mail server's queue
const GIVE_UP_MIN = 5 * 24 * 60 // a queue gives up after 5 days
const DOWN_MIN = 120

const RECIPIENTS = ['1 person', '50 people at 10 companies', 'A 5,000-person list at 500 companies']
const RECIPIENT_COUNT = [1, 50, 5000]
const DOMAIN_COUNT = [1, 10, 500]
const ATTACHMENTS = ['None (text only)', 'A 5 MB photo', 'A 20 MB PDF']
const ATTACHMENT_BYTES = [0, 5_000_000, 20_000_000]
const SERVERS = ['Every server is up', 'One company\'s server is down for 2 hours', 'One address does not exist (550)']
const GROUPING = ['One SMTP session for each recipient', 'One SMTP session for each company (grouped)']

const bytes = (n: number) => (n >= 1e9 ? `${+(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${+(n / 1e6).toFixed(2)} MB` : `${+(n / 1e3).toFixed(1)} KB`)
const count = (n: number) => shortNumber(n)
const clock = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`)

// The times (in minutes after the first try) at which the queue tries a failing server again,
// and the first one that lands after the server is back.
function retryTimes(downMin: number) {
  const times = [0]
  let i = 0
  while (times[times.length - 1] < downMin && times[times.length - 1] < GIVE_UP_MIN) {
    const delay = RETRY_DELAYS_MIN[Math.min(i, RETRY_DELAYS_MIN.length - 1)]
    times.push(times[times.length - 1] + delay)
    i++
  }
  return times
}

function simulate(recipients: string, attachment: string, server: string, grouping: string) {
  const ri = Math.max(0, RECIPIENTS.indexOf(recipients))
  const N = RECIPIENT_COUNT[ri]
  const D = DOMAIN_COUNT[ri]
  const perDomain = N / D
  const attach = ATTACHMENT_BYTES[Math.max(0, ATTACHMENTS.indexOf(attachment))]
  const grouped = GROUPING.indexOf(grouping) === 1
  const si = Math.max(0, SERVERS.indexOf(server))
  const down = si === 1
  const badAddress = si === 2

  const wire = BODY_BYTES + Math.ceil((attach * 4) / 3) // attachments are sent as base64: 4 bytes for every 3
  const sessions = grouped ? D : N
  const badDomainSessions = grouped ? 1 : perDomain
  // A session sends the message only if the server accepts at least one address in it.
  const validInBadDomain = badAddress ? perDomain - 1 : perDomain
  const sendingSessions = badAddress && validInBadDomain === 0 ? sessions - 1 : sessions
  const times = down ? retryTimes(DOWN_MIN) : [0]
  const attempts = times.length
  const deliveredAtOnce = down ? N - perDomain : badAddress ? N - 1 : N
  const deliveredLater = down ? perDomain : 0
  const bounced = badAddress ? 1 : 0
  return {
    N, D, perDomain, attach, wire, grouped, down, badAddress, sessions, badDomainSessions, sendingSessions,
    times, attempts, deliveredAtOnce, deliveredLater, bounced,
    totalWire: sendingSessions * wire,
    ungroupedWire: (badAddress ? N - 1 : N) * wire,
    delivered: deliveredAtOnce + deliveredLater,
  }
}

const simulator: Simulator = {
  fields: [
    { id: 'recipients', label: 'Send to', options: RECIPIENTS },
    { id: 'attachment', label: 'Attachment', options: ATTACHMENTS },
    { id: 'server', label: 'What goes wrong', options: SERVERS },
    { id: 'grouping', label: 'Delivery', options: GROUPING },
  ],
  defaults: { recipients: RECIPIENTS[1], attachment: ATTACHMENTS[2], server: SERVERS[1], grouping: GROUPING[1] },
  run({ recipients, attachment, server, grouping }) {
    const r = simulate(recipients, attachment, server, grouping)
    const steps: Trace['steps'] = []
    const attachText = r.attach ? `${bytes(r.attach)} attachment` : 'no attachment'

    steps.push({
      text: `Asha writes one email to ${r.N === 1 ? '1 person' : `${count(r.N)} people at ${r.D} ${r.D === 1 ? 'company' : 'companies'}`}, with ${attachText}, and presses Send. The text and headers are ${bytes(BODY_BYTES)}. Email can only carry text, so an attachment is turned into base64 text first: 4 bytes for every 3, a third bigger. The whole message is ${bytes(r.wire)}.`,
      nodes: ['Mail Client'],
      data: `To: ${count(r.N)} address${r.N === 1 ? '' : 'es'} at ${r.D} domain${r.D === 1 ? '' : 's'}\nattachment: ${r.attach ? `${bytes(r.attach)} → ${bytes(Math.ceil((r.attach * 4) / 3))} as base64` : 'none'}\nmessage size: ${bytes(BODY_BYTES)} + ${bytes(Math.ceil((r.attach * 4) / 3))} = ${bytes(r.wire)}`,
    })

    steps.push({
      text: `The Mail API does three quick things and answers "sent". It stores the attachment once in the Attachment Store (S3), named by its hash. It saves the message and Asha's Sent copy in the Mailbox Store. It puts a delivery job on the Outbound Queue. Asha does not wait for the other servers.`,
      nodes: ['Mail API', 'Attachment Store (S3)', 'Mailbox Store', 'Outbound Queue'],
      data: `PUT attachments/${r.attach ? 'sha256-9f2c…' : '(none)'}  ${r.attach ? bytes(r.attach) : ''}\nINSERT messages, user_messages (folder = Sent)\nINSERT outbound_jobs: ${r.sessions} job${r.sessions === 1 ? '' : 's'} (${r.grouped ? 'one per company' : 'one per recipient'})\nreply to Asha: 200 OK`,
    })

    steps.push({
      text: r.grouped
        ? `An Outbound SMTP Worker groups the ${count(r.N)} address${r.N === 1 ? '' : 'es'} by the part after the @. That makes ${r.D} group${r.D === 1 ? '' : 's'}, so ${r.D} SMTP session${r.D === 1 ? '' : 's'}: the message crosses the network once for each company, with ${r.perDomain} address${r.perDomain === 1 ? '' : 'es'} in each.`
        : `Delivery is not grouped, so an Outbound SMTP Worker opens one SMTP session for every address: ${r.N} session${r.N === 1 ? '' : 's'}. The same message is sent over the network again for each person, even when they work at the same company.`,
      nodes: ['Outbound Queue', 'Outbound SMTP Workers'],
      data: `sessions: ${r.sessions}\nmessage copies on the wire: ${r.sendingSessions}${r.sendingSessions ? ` × ${bytes(r.wire)}` : ' (nothing to send)'}\ntotal sent: ${bytes(r.totalWire)}${r.grouped && r.N > 1 ? `\nungrouped it would be ${bytes(r.ungroupedWire)} (${+(r.ungroupedWire / r.totalWire).toFixed(1)}× more)` : ''}`,
    })

    steps.push({
      text: `For each company the worker asks DNS: "which server takes mail for this domain?" The answer is an MX record, such as 10 mx1.acme.example. ${r.D} lookup${r.D === 1 ? ' is' : 's are'} needed, and the answers are cached. Then the worker opens a TCP connection to that server on port 25 and speaks SMTP.`,
      nodes: ['Outbound SMTP Workers', 'DNS (MX Records)', 'Other Mail Servers'],
      data: `dig MX acme.example\n  acme.example. 3600 IN MX 10 mx1.acme.example.\nlookups: ${r.D}\nS: 220 mx1.acme.example ESMTP\nC: EHLO mail.ourmail.example\nC: MAIL FROM:<asha@ourmail.example>\nC: RCPT TO:<ben@acme.example>`,
    })

    if (r.badAddress) {
      steps.push({
        text: `One address does not exist. At RCPT TO, that company's server answers 550, a permanent error. The worker does not retry: nothing would change. ${r.perDomain > 1 ? `The other ${r.perDomain - 1} address${r.perDomain === 2 ? '' : 'es'} at that company are accepted in the same session.` : 'That company had only this one address, so the worker never sends the message to it.'} Asha gets a bounce message (a delivery status notification) naming the bad address.`,
        nodes: ['Outbound SMTP Workers', 'Other Mail Servers'],
        data: `C: RCPT TO:<bne@acme.example>\nS: 550 5.1.1 No such user here\n→ permanent failure, no retry\nbounces: 1 of ${r.N}\ndelivered at once: ${r.deliveredAtOnce}`,
      })
    } else if (r.down) {
      const lastWait = r.times[r.times.length - 1]
      steps.push({
        text: `One company's server is down for ${clock(DOWN_MIN)}. The connection fails, so its ${r.badDomainSessions} session${r.badDomainSessions === 1 ? '' : 's'} stay${r.badDomainSessions === 1 ? 's' : ''} in the queue. That is a temporary failure, so the worker tries again at growing gaps: ${RETRY_DELAYS_MIN.join(', ')} min, then every 60 min. The ${r.N - r.perDomain === 0 ? 'only recipient' : `other ${count(r.N - r.perDomain)} people`} ${r.N - r.perDomain === 0 ? 'waits' : 'already have the email'}. Attempt ${r.attempts}, at ${clock(lastWait)}, finds the server back and delivers.`,
        nodes: ['Outbound Queue', 'Outbound SMTP Workers', 'Other Mail Servers'],
        data: `server down for ${clock(DOWN_MIN)}\ntry at: ${r.times.map(clock).join(', ')}\n→ ${r.attempts - 1} failed, attempt ${r.attempts} delivered\ngives up after ${GIVE_UP_MIN / 1440} days\nrecipients delayed: ${r.deliveredLater}, delivered at once: ${r.deliveredAtOnce}`,
      })
    } else {
      steps.push({
        text: `Every server is up. Each one answers 250 OK for every address, so all ${count(r.N)} recipient${r.N === 1 ? '' : 's'} are delivered on the first try.`,
        nodes: ['Outbound SMTP Workers', 'Other Mail Servers'],
        data: `S: 250 2.1.5 OK  (each address)\nS: 250 2.0.0 queued as 7F3A1\ndelivered at once: ${count(r.deliveredAtOnce)} of ${count(r.N)}`,
      })
    }

    if (r.delivered === 0) {
      steps.push({
        text: `Nothing was delivered. The Outbound Queue marks the job bounced, and the Mail API puts a bounce message in Asha's Inbox, so she can fix the address. The bounce is not a failure of the system: it is the answer.`,
        nodes: ['Outbound Queue', 'Mail API', 'Mail Client'],
        data: `outbound_jobs.status = bounced\nlast_error = 550 5.1.1 No such user here\ndelivered: 0 of ${r.N}`,
      })
      return { input: `${recipients}; ${attachment}; ${server}; ${r.grouped ? 'grouped by company' : 'one session each'}`, steps }
    }

    steps.push({
      text: `On the other side the Inbound SMTP Gateway at each company takes the message, and the Spam and Virus Filter checks it: the sender's SPF and DKIM records (proofs that our servers may send for this domain), the content, and the sender's reputation. A clean message is saved to the recipient's mailbox. ${count(r.delivered)} of ${count(r.N)} recipient${r.N === 1 ? '' : 's'} end up with it${r.bounced ? `, and ${r.bounced} bounced` : ''}.`,
      nodes: ['Inbound SMTP Gateway', 'Spam and Virus Filter', 'Mailbox Store'],
      data: `Authentication-Results: spf=pass dkim=pass dmarc=pass\nX-Spam-Score: 0.4 (limit 5)\ninbox rows written: ${count(r.delivered)}\nbody stored: ${bytes(BODY_BYTES)} each; attachment by hash, once per provider`,
    })

    steps.push({
      text: `The Mailbox Store hands each new message to the Search Index, which makes its words searchable. It also tells the Sync and Push Service, which pushes a "new mail" event to the recipient's Mail Client over a long-lived connection, so the inbox updates in a second without polling.`,
      nodes: ['Mailbox Store', 'Search Index', 'Sync and Push Service', 'Mail Client'],
      data: json({ event: 'new_message', user: 'ben@acme.example', folder: 'INBOX', message_id: 'm_8841203', unread: 3 }),
    })

    return { input: `${recipients}; ${attachment}; ${server}; ${r.grouped ? 'grouped by company' : 'one session each'}`, steps }
  },
}

export const emailService: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'email-service',
  title: 'Email Service (Gmail)',
  blurb: 'How one email travels between servers: SMTP, MX records, retries, spam checks, storage and search',
  guides: ['design-gmail', 'how-is-email-delivered', 'scale-scaling-email-infrastructure-at-medium', 'scale-deduplication-at-mailru'],
  takeaways: [
    'Email is store-and-forward: your provider accepts the message at once, queues it, and delivers it later, with retries.',
    'DNS MX records tell a sender which server takes mail for a domain, and one SMTP session can carry one message to many people at the same company.',
    'Temporary errors (4xx, a server down) are retried with growing gaps; permanent errors (550, no such user) bounce at once.',
    'Every incoming message passes the spam filter: SPF, DKIM and DMARC prove who sent it, and content and reputation decide the rest.',
    'Store each message body once and each attachment once by its hash; give every user a small row that points to them.',
    'Metadata, bodies and the search index live in three different stores, because each is read in a different way.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'send', label: 'Send path' },
      { id: 'receive', label: 'Receive path' },
    ],
    nodes: [
      { id: 'client', label: 'Mail Client', shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: 'Mail API', shape: 'rectangle', color: 'violet', group: 'send' },
      { id: 'queue', label: 'Outbound Queue', shape: 'rectangle', color: 'yellow', group: 'send' },
      { id: 'workers', label: 'Outbound SMTP Workers', shape: 'rectangle', color: 'orange', group: 'send' },
      { id: 'dns', label: 'DNS (MX Records)', shape: 'cloud', color: 'blue', group: null },
      { id: 'others', label: 'Other Mail Servers', shape: 'cloud', color: 'blue', group: null },
      { id: 'inbound', label: 'Inbound SMTP Gateway', shape: 'rectangle', color: 'violet', group: 'receive' },
      { id: 'spam', label: 'Spam and Virus Filter', shape: 'rectangle', color: 'orange', group: 'receive' },
      { id: 'mailbox', label: 'Mailbox Store', shape: 'rectangle', color: 'green', group: null },
      { id: 'attach', label: 'Attachment Store (S3)', shape: 'rectangle', color: 'green', group: null },
      { id: 'search', label: 'Search Index', shape: 'rectangle', color: 'green', group: null },
      { id: 'push', label: 'Sync and Push Service', shape: 'rectangle', color: 'violet', group: 'receive' },
    ],
    edges: [
      { from: 'client', to: 'api', label: 'send, open, search', dashed: false },
      { from: 'api', to: 'attach', label: 'store attachment once', dashed: false },
      { from: 'api', to: 'mailbox', label: 'save Sent copy', dashed: false },
      { from: 'api', to: 'queue', label: 'enqueue delivery jobs', dashed: false },
      { from: 'api', to: 'search', label: 'search query', dashed: true },
      { from: 'queue', to: 'workers', label: 'one job per company', dashed: false },
      { from: 'workers', to: 'dns', label: 'who takes mail for this domain?', dashed: false },
      { from: 'workers', to: 'others', label: 'SMTP, retry if it fails', dashed: false },
      { from: 'others', to: 'inbound', label: 'SMTP: mail for our users', dashed: false },
      { from: 'inbound', to: 'spam', label: 'check message', dashed: false },
      { from: 'spam', to: 'mailbox', label: 'save to Inbox', dashed: false },
      { from: 'spam', to: 'attach', label: 'save attachment by hash', dashed: true },
      { from: 'mailbox', to: 'search', label: 'index new mail', dashed: true },
      { from: 'mailbox', to: 'push', label: 'new-mail event', dashed: false },
      { from: 'push', to: 'client', label: 'push to the app', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'users',
        name: 'users',
        columns: [
          { name: 'user_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'address', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'quota_bytes', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'used_bytes', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'messages',
        name: 'messages',
        columns: [
          { name: 'message_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'header_message_id', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'thread_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'from_addr', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'subject', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'body_ref', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'size_bytes', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'sent_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(thread_id)'],
      },
      {
        id: 'user_messages',
        name: 'user_messages',
        columns: [
          { name: 'user_id', type: 'bigint', pk: true, fk: 'users.user_id', nullable: false, unique: false },
          { name: 'message_id', type: 'bigint', pk: true, fk: 'messages.message_id', nullable: false, unique: false },
          { name: 'folder', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'is_read', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
          { name: 'received_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(user_id, folder, received_at DESC)'],
      },
      {
        id: 'attachments',
        name: 'attachments',
        columns: [
          { name: 'sha256', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'size_bytes', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'content_type', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'ref_count', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'message_attachments',
        name: 'message_attachments',
        columns: [
          { name: 'message_id', type: 'bigint', pk: true, fk: 'messages.message_id', nullable: false, unique: false },
          { name: 'sha256', type: 'text', pk: true, fk: 'attachments.sha256', nullable: false, unique: false },
          { name: 'filename', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'outbound_jobs',
        name: 'outbound_jobs',
        columns: [
          { name: 'job_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'message_id', type: 'bigint', pk: false, fk: 'messages.message_id', nullable: false, unique: false },
          { name: 'domain', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'attempts', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'next_attempt_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
          { name: 'last_error', type: 'text', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(status, next_attempt_at)'],
      },
    ],
    relations: [
      { from: 'user_messages', to: 'users', kind: 'one-to-many', label: 'is in the mailbox of' },
      { from: 'user_messages', to: 'messages', kind: 'one-to-many', label: 'points to' },
      { from: 'message_attachments', to: 'messages', kind: 'one-to-many', label: 'is attached to' },
      { from: 'message_attachments', to: 'attachments', kind: 'one-to-many', label: 'uses file' },
      { from: 'outbound_jobs', to: 'messages', kind: 'one-to-many', label: 'delivers' },
    ],
  },
  explanation: {
    title: 'Email Service (Gmail)',
    summary:
      'Email is a chain of servers that pass a message along. Your provider accepts it, queues it, finds the recipient\'s server through DNS, and hands it over with SMTP, retrying if the server is down. On the receiving side a spam filter checks it, then it is stored, indexed for search and pushed to the app.',
    sections: [
      {
        heading: 'Overview',
        body: 'An email service lets people send and receive messages at an address like asha@ourmail.example. The hard part is that there is no central server. Many companies run their own mail servers, and they all talk to each other with one old protocol, SMTP (Simple Mail Transfer Protocol). Your service must follow it, survive other people\'s servers being down, and block the huge amount of spam that comes in.\n\nA second job is the mailbox: billions of messages that people store for years, search in under a second and read on a phone.',
      },
      {
        heading: 'Requirements',
        body: '- Send and receive email with any other provider on the internet.\n- Attachments, folders or labels, threads and read/unread.\n- Search all of a user\'s mail by word, sender or date in under a second.\n- Never lose an accepted message. If a recipient server is down, keep trying for days.\n- Block spam and viruses, and make sure nobody can send mail pretending to be your users.\n- New mail shows up in the app within a second or two.\n- Each user has a storage quota, for example 15 GB.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Assume 1 billion users who each receive 40 emails a day: 1,000,000,000 × 40 = 40 billion a day.\n- Average rate: 40,000,000,000 ÷ 86,400 seconds = 462,963 emails a second. At a peak 3 times the average: 1,388,889, about 1.4 million a second.\n- Size: an average email is about 75 KB with its attachments. 40 billion × 75 KB = 3 PB (petabytes) a day, or 1,095 PB a year, about 1.1 EB (exabytes).\n- Quota: 1 billion users × 15 GB = 15 EB if every user filled the quota. Few do, which is why providers can sell more quota than they have disks.\n- Search index: about 10% of the text size, and it is rebuilt from the messages, so it can be lost and recreated.\n- Attachments are the bulk of the bytes. Storing each file once by its hash can save a lot, because the same PDF is often forwarded to many people.',
      },
      {
        heading: 'Step by step',
        body: '1. The Mail Client sends the message to the Mail API over HTTPS (or SMTP submission on port 587).\n2. The Mail API stores each attachment once in the Attachment Store (S3), named by its hash.\n3. It saves the message and the sender\'s Sent copy in the Mailbox Store.\n4. It puts one delivery job per recipient company on the Outbound Queue and tells the user "sent".\n5. An Outbound SMTP Worker takes a job and asks DNS (MX Records) which server takes mail for the recipient\'s domain.\n6. The worker opens an SMTP session to the Other Mail Servers and sends the message. A temporary error goes back to the Outbound Queue to be retried later. A permanent error becomes a bounce message to the sender.\n7. For incoming mail, Other Mail Servers connect to the Inbound SMTP Gateway and hand over the message.\n8. The Spam and Virus Filter checks SPF, DKIM, DMARC, the content and the sender\'s reputation. Clean mail goes to the Inbox, suspicious mail to Spam.\n9. The Mailbox Store saves the message for each recipient and passes it to the Search Index.\n10. The Sync and Push Service sends a new-mail event to the Mail Client.',
      },
      {
        heading: 'Components',
        body: '- Mail Client: the web page or phone app. It also covers older programs that use IMAP (a protocol for reading a mailbox).\n- Mail API: checks the user, stores the message and answers fast. It does no delivery itself.\n- Outbound Queue: a durable list of delivery jobs, so an accepted message is never lost.\n- Outbound SMTP Workers: take jobs, look up the recipient\'s server, send over SMTP, and decide to retry or bounce.\n- DNS (MX Records): the internet\'s phone book. An MX record names the server that takes mail for a domain.\n- Other Mail Servers: everyone else\'s email servers. We do not control them and they can be slow or down.\n- Inbound SMTP Gateway: the public door for incoming mail. It accepts connections, limits abuse and passes messages on.\n- Spam and Virus Filter: scores each message, checks sender proofs and scans attachments.\n- Mailbox Store: a database of message metadata and each user\'s folders. It is sharded by user_id, so one user\'s mail is in one place.\n- Attachment Store (S3): object storage for attachments and large bodies, named by their hash.\n- Search Index: an inverted index of words, split by user, so a search touches only one user\'s data.\n- Sync and Push Service: keeps a long-lived connection to each open app and sends new-mail events.',
      },
      {
        heading: 'Key decisions',
        body: '- Accept first, deliver later: the Mail API answers as soon as the job is on the durable queue. SMTP is built for this; a message may take seconds or days.\n- Group by company: if 10 recipients work at acme.example, send the message once with 10 RCPT TO lines, not 10 times. With a 20 MB attachment that saves 9 × 26.7 MB.\n- Retry or bounce: SMTP replies starting with 4 (such as 421) are temporary, so retry with growing gaps (5, 10, 20, 40 minutes, then hourly) and give up after about 5 days. Replies starting with 5 (such as 550) are permanent: bounce at once.\n- Prove who sent it: SPF lists the servers allowed to send for a domain, DKIM signs the message with a key published in DNS, and DMARC says what to do when both fail. Without them anyone can send as your CEO.\n- Store the body once, point to it from each user: a message sent to 50 people at your provider is one row in messages and 50 small rows in user_messages. Attachments are stored by hash once.\n- Shard by user: all of a user\'s mail sits on one shard, so listing the inbox and searching are single-shard reads.\n- Index outside the write path: the Search Index is updated asynchronously from the mailbox, so a slow index never delays delivery.\n- Push, don\'t poll: apps hold a connection (or use mobile push), so new mail appears in about a second without thousands of "any mail?" requests.',
      },
      {
        heading: 'Scaling and failure',
        body: '- The Mail API, Inbound SMTP Gateway and workers are stateless: add servers behind a load balancer.\n- The Outbound Queue is partitioned by recipient domain so a slow company cannot block the others. A big domain such as a free mail provider gets many workers.\n- If one recipient company is down, only its jobs wait. Cap the connections to it so you do not hammer it when it comes back.\n- A mailing list of 5,000 people is one message with thousands of jobs. Rate-limit per sender so one account cannot flood the queue or ruin your IP reputation.\n- If a Mailbox Store shard fails, its replica takes over; the Inbound SMTP Gateway answers a temporary 4xx while that happens, and the sender retries. A temporary refusal is safe; a lost message is not.\n- The Search Index can be rebuilt from the Mailbox Store, so losing it costs time, not mail.\n- Spam scoring is the busiest part: run it on a separate pool, and if it is overloaded, defer mail with 4xx instead of skipping the check.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How does a server know where to send mail for a domain?\n- The recipient\'s server is down. What happens to the message, and for how long?\n- A message goes to 50 people. How many copies do you store?\n- How do you stop spoofing, where a stranger sends mail as your user?\n- How do you make search fast over years of mail?\n- How would you design the "Sent" and "unread count" so they stay correct?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Group recipients by company and send one session each',
        language: 'javascript',
        source: `// "ben@acme.example" -> "acme.example"
const domainOf = (address) => address.split('@')[1].toLowerCase()

export function groupByDomain(recipients) {
  const groups = new Map() // domain -> [addresses]
  for (const address of recipients) {
    const domain = domainOf(address)
    if (!groups.has(domain)) groups.set(domain, [])
    groups.get(domain).push(address)
  }
  return groups
}

// One delivery job per company: the message crosses the network once for each.
export async function enqueueJobs(queue, messageId, recipients) {
  for (const [domain, addresses] of groupByDomain(recipients)) {
    await queue.add({ messageId, domain, addresses, attempts: 0 })
  }
}`,
        versions: [
          {
            language: 'java',
            source: `import java.util.*;

public class Grouping {
  // "ben@acme.example" -> "acme.example"
  static String domainOf(String address) {
    return address.substring(address.indexOf('@') + 1).toLowerCase();
  }

  static Map<String, List<String>> groupByDomain(List<String> recipients) {
    Map<String, List<String>> groups = new HashMap<>(); // domain -> addresses
    for (String address : recipients) {
      groups.computeIfAbsent(domainOf(address), d -> new ArrayList<>()).add(address);
    }
    return groups;
  }
}`,
          },
        ],
      },
      {
        title: 'Retry or bounce, depending on the SMTP reply',
        language: 'javascript',
        source: `const DELAYS_MIN = [5, 10, 20, 40, 60] // then 60 every time
const GIVE_UP_AFTER_MS = 5 * 24 * 60 * 60 * 1000 // 5 days

// code is the 3-digit SMTP reply, or 0 when we could not connect at all.
export function nextStep(job, code, now = Date.now()) {
  if (code >= 200 && code < 300) return { status: 'delivered' }
  if (code >= 500) return { status: 'bounced' } // 550 no such user: retrying cannot help
  // 4xx or no connection: a temporary problem
  if (now - job.createdAt > GIVE_UP_AFTER_MS) return { status: 'bounced' }
  const delay = DELAYS_MIN[Math.min(job.attempts, DELAYS_MIN.length - 1)]
  return { status: 'retry', nextAttemptAt: now + delay * 60_000 }
}`,
        versions: [
          {
            language: 'java',
            source: `public class Retry {
  static final int[] DELAYS_MIN = {5, 10, 20, 40, 60}; // then 60 every time
  static final long GIVE_UP_AFTER_MS = 5L * 24 * 60 * 60 * 1000; // 5 days

  // code is the 3-digit SMTP reply, or 0 when we could not connect at all.
  static String nextStep(int attempts, long createdAt, int code, long now) {
    if (code >= 200 && code < 300) return "delivered";
    if (code >= 500) return "bounced"; // 550 no such user: retrying cannot help
    if (now - createdAt > GIVE_UP_AFTER_MS) return "bounced";
    int delay = DELAYS_MIN[Math.min(attempts, DELAYS_MIN.length - 1)];
    return "retry in " + delay + " minutes";
  }
}`,
          },
        ],
      },
      {
        title: 'Look up the mail server and the sender proofs in DNS',
        language: 'bash',
        source: `# Which server takes mail for acme.example? (lower number = tried first)
dig +short MX acme.example
# 10 mx1.acme.example.
# 20 mx2.acme.example.

# SPF: which servers may send mail as ourmail.example
dig +short TXT ourmail.example
# "v=spf1 ip4:203.0.113.0/24 -all"

# DKIM: the public key that checks our signature (selector "s1")
dig +short TXT s1._domainkey.ourmail.example
# "v=DKIM1; k=rsa; p=MIIBIjANBgkq..."`,
      },
      {
        title: 'Open the inbox: newest mail first, one user, one shard',
        language: 'sql',
        source: `-- Uses the index (user_id, folder, received_at DESC), so it reads 50 rows and stops.
SELECT m.message_id, m.from_addr, m.subject, um.is_read, um.received_at
FROM user_messages um
JOIN messages m USING (message_id)
WHERE um.user_id = 4821 AND um.folder = 'INBOX'
ORDER BY um.received_at DESC
LIMIT 50;

-- The unread badge.
SELECT count(*) FROM user_messages
WHERE user_id = 4821 AND folder = 'INBOX' AND NOT is_read;`,
      },
    ],
    related: ['SMTP', 'DNS and MX records', 'SPF, DKIM and DMARC', 'Message queues', 'Inverted index search', 'Object storage'],
  },
  simulator,
}
