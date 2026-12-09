import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'No central server',
      text: 'Email has no one big computer in the middle. Every company runs its own mail servers. They pass messages to each other with SMTP, a protocol from the 1980s. Your service must work with servers that you do not control.',
      focus: ['Mail Client', 'Other Mail Servers'],
      remember: 'Assume the other side is slow, down, or full of spam.',
    },
    {
      title: 'Accept first, deliver later',
      text: 'When Asha presses Send, the Mail API saves the message and puts a job on a durable queue. Then it says "sent". It does not wait for the other company. This is called store and forward.',
      focus: ['Mail API', 'Outbound Queue', 'Mailbox Store'],
      example: 'INSERT outbound_jobs → reply 200 OK',
      remember: 'A message is safe once the job is saved.',
    },
    {
      title: 'Find the right server',
      text: 'To send to ben@acme.example, a worker asks DNS for the MX record of acme.example. The MX record names the server that takes mail for that domain. The answer is cached.',
      focus: ['Outbound SMTP Workers', 'DNS (MX Records)'],
      example: 'dig MX acme.example\n10 mx1.acme.example.',
    },
    {
      title: 'One session for each company',
      text: 'Fifty people at 10 companies need 10 SMTP sessions, not 50. A session can carry one message to many people at the same company. An attachment is sent as base64, a third bigger, so this saves a lot.',
      focus: ['Outbound Queue', 'Outbound SMTP Workers'],
      example: '20 MB × 4 ÷ 3 = 26.67 MB a copy\n10 copies = 266.87 MB\n50 copies = 1.33 GB',
      remember: 'Group by the part after the @.',
    },
    {
      title: 'Retry or bounce',
      text: 'An SMTP reply that starts with 4 is temporary, so the queue tries again later: 5, 10, 20, 40 minutes, then every hour, for up to 5 days. A reply that starts with 5, such as 550 no such user, is permanent. It bounces at once.',
      focus: ['Outbound SMTP Workers', 'Other Mail Servers'],
      example: 'server down for 2 h\ntries at 0, 5, 15, 35, 75, 135 min\nattempt 6 delivers',
      remember: '4xx means try later. 5xx means never.',
    },
    {
      title: 'Is it really from them?',
      text: 'Anyone can type any From address. So the receiving server checks proofs. SPF lists the servers allowed to send for a domain. DKIM is a signature checked with a key in DNS. DMARC says what to do when both fail.',
      focus: ['Inbound SMTP Gateway', 'Spam and Virus Filter'],
      remember: 'No SPF, DKIM and DMARC: your mail goes to spam.',
    },
    {
      title: 'Spam filter',
      text: 'About 40 billion messages arrive every day on a big service. The filter gives each one a score from the sender proofs, the content and the sender\'s reputation. Clean mail goes to the Inbox. Likely spam goes to the Spam folder.',
      focus: ['Spam and Virus Filter', 'Mailbox Store'],
      example: 'X-Spam-Score: 0.4 (limit 5) → Inbox',
    },
    {
      title: 'Store once',
      text: 'A message sent to 50 people on your service is one message row and 50 small rows that point to it. Each attachment is stored once, named by its hash. Mail is sharded by user, so opening the inbox reads one shard.',
      focus: ['Mailbox Store', 'Attachment Store (S3)'],
      example: 'messages: 1 row\nuser_messages: 50 rows\nattachment: stored once',
    },
    {
      title: 'Search and push',
      text: 'The Search Index lists, for each word, the messages that contain it. It is updated after delivery, so a slow index never delays mail. The Sync and Push Service then tells the open app about new mail, so the inbox updates in about a second.',
      focus: ['Search Index', 'Sync and Push Service', 'Mail Client'],
      remember: 'The index can always be rebuilt from the mailbox.',
    },
  ],
  quiz: [
    {
      question: 'A company\'s mail server is down. What should the queue do?',
      options: ['Bounce the message at once', 'Retry later, with growing gaps, for days', 'Delete the message', 'Ask the sender to send it again'],
      answer: 1,
      why: 'A connection failure is temporary (4xx). The message stays on the queue and is retried, and bounces only after about 5 days.',
    },
    {
      question: 'Asha sends a 20 MB file to 50 people at 10 companies. How many SMTP sessions are best?',
      options: ['50', '10', '1', '500'],
      answer: 1,
      why: 'One session for each company carries the message once to all its recipients. That is 10 copies on the wire instead of 50.',
    },
    {
      question: 'What does the reply 550 no such user mean?',
      options: ['Try again in 5 minutes', 'The server is busy', 'A permanent failure: bounce it now', 'The message was delivered'],
      answer: 2,
      why: 'Replies that start with 5 are permanent. Asking again will give the same answer, so the sender gets a bounce.',
    },
  ],
}

export default lesson
