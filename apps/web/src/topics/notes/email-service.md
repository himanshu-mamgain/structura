# Email Service (Gmail)

> 💡 **TL;DR**: An **email service** lets people send and receive messages at an address like `asha@ourmail.example`. There is no central server: thousands of companies run their own **mail servers**, and they pass each message along with one old protocol, **SMTP** (Simple Mail Transfer Protocol). To send, your service accepts the message at once, puts it on a **durable queue**, finds the other company's server through a **DNS** (Domain Name System, the internet's phone book) record called **MX** (mail exchanger), and delivers it, retrying if that server is down. To receive, it runs a **spam filter**, stores the message once, **indexes** it so search is fast, and **pushes** it to the app. Without this design a down server would lose mail, spam would bury every inbox, and search over years of mail would take minutes.

## At a glance

The example is one email from Asha to 50 people at 10 companies, with a 20 MB PDF, while one company's server is down for 2 hours.

| Problem | What goes wrong | What fixes it | What it costs |
|---|---|---|---|
| The other company's server is down | The message is lost, or Asha waits | Accept first, queue it, retry at growing gaps for up to 5 days | Delivery can take hours; you need a durable queue |
| 50 people, 10 companies, a 20 MB file | The file is sent 50 times: 1.33 GB | One SMTP session for each company: 10 sessions, 266.87 MB | A little grouping code |
| Anyone can write any "From" address | A stranger sends mail "from" your boss | Sender proofs checked by the receiving server: SPF (Sender Policy Framework), DKIM (DomainKeys Identified Mail) and DMARC (Domain-based Message Authentication, Reporting and Conformance) | The sender must publish DNS records and keep keys safe |
| 40 billion messages a day, a lot of them spam | Inboxes fill with junk and viruses | A filter on the way in: sender proofs, content, reputation | A big pool of servers, and some false positives |
| Years of mail per user | Searching takes minutes | One search index per user, built outside the delivery path | About 10% extra storage |
| A message sent to 50 people at your own provider | 50 full copies | One message row, 50 small pointer rows | One extra join when you read |

## What an email service is

**Email** is a way to send a message to an address such as `ben@acme.example`. The part after the `@` is the **domain** (`acme.example`): the company or provider that holds Ben's mailbox.

A **mail server** (technical writing calls it an MTA (mail transfer agent)) is a program that accepts messages for its domain and hands on messages for other domains. **SMTP** is the language two mail servers speak: short text commands such as `MAIL FROM`, `RCPT TO` (the recipient) and `DATA` (the message), each answered with a three-digit code.

A **mailbox** is where a user's mail is kept. Gmail, Outlook and your company's mail are all mailboxes plus an SMTP front door.

Without a service like this, you would run your own mail server: keep it online all day, defend it against spam, store every message on its own disk, and write your own search. Providers do this once for a billion people.

## What the service must do

The first problem is **delivery between providers**. Asha is on `ourmail.example`; Ben is on `acme.example`. Ben's company is a different organisation, with its own servers that we do not control. Our service must find them, talk to them, and cope with their problems.

The second is **keeping and finding mail**. A user may have 15 GB of mail from 20 years. They want the inbox to open in under a second and search to answer in under a second.

The third is **trust**. Email was designed in the 1980s with no proof of who sent a message. Today, most mail sent on the internet is spam, so receiving servers need ways to check.

## The numbers

| Quantity | Working | Result | What it means |
|---|---|---|---|
| Messages a day | 1 billion users × 40 received each | 40 billion | The load every day |
| Average rate | 40,000,000,000 ÷ 86,400 seconds in a day | 462,963 a second | The steady load |
| Peak rate | 462,963 × 3 (an assumption: a busy hour is 3 times the average) | 1,388,889, about 1.4 million a second | What the system must survive |
| New data a day | 40 billion × 75 KB (an assumed average, with attachments) | 3 PB (petabytes: 1,000 TB) | Why attachments go to cheap object storage |
| New data a year | 3 PB × 365 | 1,095 PB, about 1.1 EB (exabytes: 1,000 PB) | Why you save each file once |
| Quota if everyone filled it | 1 billion × 15 GB | 15 EB | Providers sell more quota than they have disks, because few users fill it |
| Search index | about 10% of the text size (an assumption) | grows with mail | It can be rebuilt, so it can be lost safely |

## How it works underneath

**1. Sending: accept first.** Asha presses Send. The app calls the **Mail API** over HTTPS (older programs use SMTP "submission" on port 587). The API checks that Asha is signed in, then does three quick things: it stores each attachment in **object storage** (a store for big files, such as Amazon S3 (Simple Storage Service)), saves the message and Asha's **Sent** copy in the **Mailbox Store**, and puts delivery jobs on the **Outbound Queue**. Then it answers "sent". Asha does not wait for the other servers. This is the **store and forward** idea: accept the message, keep it safe, deliver later.

**2. Group by company.** A **worker** takes the message and splits the recipient list by domain. If five of the 50 recipients work at `acme.example`, the worker opens **one** SMTP session to Acme's server and sends the message once, with five `RCPT TO` lines. Without grouping, the same 26.69 MB message would cross the network five times for Acme alone.

**3. Find the server: MX records.** The worker asks DNS for the domain's **MX record**: `dig MX acme.example` returns `10 mx1.acme.example.` and `20 mx2.acme.example.`. The number is a **priority**: try 10 first, and 20 if 10 does not answer. DNS answers are cached for their **TTL** (time to live: how long a copy may be reused, here 3600 seconds).

**4. The SMTP conversation.** The worker connects to port 25 on the chosen server. The commands look like this: the server says `220 ready`, the worker says `EHLO` and then `MAIL FROM:<asha@ourmail.example>`, then one `RCPT TO:<ben@acme.example>` for each recipient, then `DATA` and the message, and the server answers `250 OK` once it has taken responsibility for the message. Connections are protected with **TLS** (Transport Layer Security, the encryption used by HTTPS) when both sides support it.

**5. The code decides the next step.** Replies that start with **2** mean success. Replies that start with **4** are temporary ("try again later", for example `421 service not available`). Replies that start with **5** are permanent: `550 no such user` will not change if you ask again. A temporary error puts the job back on the queue with a new time. A permanent error creates a **bounce**: a message to the sender (a DSN (delivery status notification)) that says what failed.

**6. Retries.** The queue tries again at growing gaps: 5, 10, 20 and 40 minutes, then every 60 minutes. Mail servers such as Postfix give up after 5 days by default and then bounce the message. Growing gaps are **exponential backoff**: see [Retries: Backoff and Jitter](/?topic=retry-backoff&read).

**7. Receiving.** Another company's server connects to our **Inbound SMTP Gateway** on port 25. The gateway limits how many connections one address may open, then hands the message to the **spam and virus filter**.

**8. The filter.** Three kinds of check. First, who sent it? **SPF** (Sender Policy Framework) is a DNS record that lists the servers allowed to send for a domain. **DKIM** (DomainKeys Identified Mail) is a signature added to the message, which the receiver checks with a public key published in DNS. **DMARC** (Domain-based Message Authentication, Reporting and Conformance) says what to do when SPF and DKIM both fail: nothing, quarantine, or reject. Second, what does it say? Content rules and machine-learning scores look for spam words, bad links and known viruses in attachments. Third, how good is the sender's **reputation**: how much spam has come from that address before? The result is a score; below the limit the message goes to the Inbox, above it to Spam, and far above it is rejected with a 5xx.

**9. Storing.** The Mailbox Store saves the message once in a `messages` table, and for each recipient a small `user_messages` row: user, message, folder, read or not, time. A message to 50 people at the same provider is therefore 1 big row and 50 small ones. The data is **sharded by user**: one user's rows live on one machine, so opening the inbox reads one shard. Attachments are stored by the hash of their contents (SHA-256, a 64-character fingerprint), so the same PDF forwarded 1,000 times is stored once, with a reference count.

**10. Search and push.** The Mailbox Store sends each new message to the **Search Index**, an **inverted index** (a map from each word to the messages that contain it) kept per user. This is done asynchronously, so a slow index never delays delivery. The **Sync and Push Service** sends a "new mail" event to the user's open app, so the inbox updates in about a second without the app asking every few seconds.

## One email, followed all the way

Asha sends a 20 MB PDF to 50 people at 10 companies (5 at each). One company's server is down for 2 hours. The simulator in Structura uses these numbers.

| Step | What happens | Number |
|---|---|---|
| Encode | Email carries only text, so the 20 MB file becomes **base64**: 4 characters for every 3 bytes | 20 MB × 4 ÷ 3 = 26.67 MB |
| Message size | 20 KB of text and headers plus the encoded file | 26.69 MB |
| Accept | Mail API stores the PDF once, saves the Sent copy, queues jobs, replies | 10 jobs (one per company) |
| Grouped delivery | 10 sessions × 26.69 MB | 266.87 MB sent |
| Ungrouped delivery | 50 sessions × 26.69 MB | 1.33 GB sent: 5 times more |
| DNS | One MX lookup for each company | 10 lookups, cached |
| First try | 9 companies answer `250 OK` | 45 recipients have the email |
| The down company | The connection fails (a temporary error). Tries at 0, 5, 15, 35 min, then 1 h 15 min | 5 fail |
| Retry 6 | At 2 h 15 min the server is back and answers `250 OK` | 5 recipients, 2 h 15 min late |
| Total | 45 + 5 | 50 of 50 delivered |

The delays add up: 5, then 5 + 10 = 15, then 15 + 20 = 35, then 35 + 40 = 75, then 75 + 60 = 135 minutes. The server returns at 120 minutes, so the first try after that, at 135, succeeds.

Change one thing: make one address wrong. That company's server answers `550 5.1.1 No such user` at `RCPT TO`. No retry, because the answer will not change. The other four people at that company are accepted in the same session. Asha gets one bounce for one address, and 49 of 50 are delivered.

## What it costs, and where it stops

- **Delay.** Email is not instant by design. A message to a down server can take hours. Show Asha "sent" and let her see the status if she asks.
- **Size.** Base64 makes a file a third bigger, and receiving servers set their own limit per message, often about 25 MB (Gmail's limit when you send is 25 MB, as of 2026; check its help page). For bigger files, put a link to a file store in the message.
- **Queue memory.** A mailing list of 5,000 people is 500 jobs and 13.34 GB sent, grouped. Rate-limit each sender, or one account can flood the queue.
- **Reputation.** If your servers send spam, other providers block your IP addresses and all your users suffer. Limits and abuse detection are part of the design, not an extra.
- **Search lag.** The index follows the mailbox by a few seconds, so a brand new message may not be searchable yet.
- **Not private by default.** TLS protects the hop between servers, but each server can read the message. End-to-end encryption needs extra work in the client.

## What goes wrong

- The service says "sent" before the job is on a durable queue, and a crash loses the message.
- Every temporary error is treated as permanent: a 2-minute outage bounces thousands of messages.
- Every error is retried: a mistyped address is retried for 5 days.
- One slow company blocks the queue because all domains share one worker pool.
- SPF, DKIM and DMARC are not set up for your own domain, so your mail goes to spam.
- The attachment is copied into every user's row instead of stored once by hash.
- Spam scoring is skipped when it is overloaded, instead of deferring mail with a 4xx.
- The search index is updated in the delivery request, so one slow index slows all mail.

## How to choose

| Situation | Choose |
|---|---|
| A product that only sends a few receipts and password resets | Use a hosted email provider (an API that sends mail for you). Do not run SMTP yourself |
| You need to receive mail from anyone, with mailboxes and search | The full design: gateway, filter, mailbox store, index, push |
| Users in your company only, a few thousand | A hosted mail suite, or one Postfix and Dovecot server with backups |
| Large mailing lists | A queue partitioned by domain, grouped sessions, a rate limit per sender, one unsubscribe link in every message |
| Mailbox data per user is large and read by user | Shard by user id, with the newest messages first in the index `(user_id, folder, received_at DESC)` |
| Large attachments are common | Object storage by hash, a reference count, and a link instead of a copy for very big files |

## Code

First, grouping. It splits the recipient list by the part after the `@` and creates one job for each company, so the message is sent once per company, not once per person.

```javascript
const domainOf = (address) => address.split('@')[1].toLowerCase()

export function groupByDomain(recipients) {
  const groups = new Map()
  for (const address of recipients) {
    const domain = domainOf(address)
    if (!groups.has(domain)) groups.set(domain, [])
    groups.get(domain).push(address)
  }
  return groups
}
```

`new Map()` keeps each domain with its list of addresses. Fifty addresses at ten companies give ten entries.

Next, the retry rule. `code` is the three-digit SMTP reply, or 0 if the connection failed. The delays are in minutes: `DELAYS_MIN[attempts]` is 5, 10, 20, 40, and then 60 for every later attempt.

```javascript
const DELAYS_MIN = [5, 10, 20, 40, 60]
const GIVE_UP_AFTER_MS = 5 * 24 * 60 * 60 * 1000 // 5 days = 432,000,000 ms

export function nextStep(job, code, now = Date.now()) {
  if (code >= 200 && code < 300) return { status: 'delivered' }
  if (code >= 500) return { status: 'bounced' }
  if (now - job.createdAt > GIVE_UP_AFTER_MS) return { status: 'bounced' }
  const delay = DELAYS_MIN[Math.min(job.attempts, DELAYS_MIN.length - 1)]
  return { status: 'retry', nextAttemptAt: now + delay * 60_000 }
}
```

`delay * 60_000` turns minutes into milliseconds.

Last, the DNS records, with `dig`, a command that asks DNS a question. The first line asks for the MX record. The next two show an SPF record and a DKIM key; `-all` in SPF means "reject mail from any server not listed".

```bash
dig +short MX acme.example
dig +short TXT ourmail.example
dig +short TXT s1._domainkey.ourmail.example
```

## ⚠️ Critical Mistakes

- **Acknowledging before the job is saved.** Reply "sent" only after the job is on a durable queue, or a crash loses mail.
- **Treating 4xx and 5xx the same.** A 4xx is "try later", a 5xx is "never". Mixing them either bounces good mail or retries bad addresses for days.
- **One session per recipient.** It sends the same large message again and again. Group by domain.
- **No sender proofs on your own domain.** Without SPF, DKIM and DMARC, your mail looks like spam and anyone can pretend to be you.
- **Copying the message for every recipient.** Store the body once and point to it. Store attachments by hash.
- **Indexing in the delivery path.** Do it afterwards, so a slow index cannot hold up mail.
- **Sending mail from a shared queue without limits.** One user's list can ruin your IP reputation for everyone.

## Interview Q&As

**Q: Design a temporary email service** ([Confluent, PracHub](https://prachub.com/interview-questions/design-a-temporary-email-service), a close variant)

A: A temporary service is the receiving half of this design with an expiry. Run an Inbound SMTP Gateway on port 25 and publish an MX record for the service's domain. When a user asks for an address, create a random name such as `x7k2qd@tmp.example` with an expiry time, say 10 minutes. The gateway accepts mail only for names that exist (a 550 for the rest). It stores accepted messages in a table keyed by address with a TTL, and the web page reads them. A cleanup job, or the database's TTL feature, deletes the rows when the time is up. Reject large attachments, rate-limit by IP, and say in the interview that you skip the search index because the data lives 10 minutes.

**Q: A recipient's server is down. What happens to the message?**

A: The Mail API has already said "sent", because the job is on the durable queue. The worker gets a connection error, which is a temporary failure, so it puts the job back with a later time: 5, 10, 20 and 40 minutes, then hourly. After about 5 days with no success it bounces the message to the sender. A 550 is different: it bounces at once.

**Q: A message goes to 50 people. How many copies do you store?**

A: On our side, one `messages` row and 50 small `user_messages` rows, so the body is stored once. Attachments are stored once by their SHA-256 hash with a reference count. The message crosses the network once for each company, not once for each person.

**Q: How do you stop someone sending mail as your user?**

A: Publish SPF (which servers may send for the domain), sign every outgoing message with DKIM, and publish a DMARC policy such as reject. Other providers check these, so a forged message from a stranger's server fails SPF and DKIM and is rejected or sent to Spam. On the receiving side, do the same checks for mail that arrives.

**Q: How do you make search fast over years of mail?**

A: Keep one inverted index per user, so a query reads only that user's data. Update it asynchronously from the mailbox. If it is lost, rebuild it from the stored messages. Filters like "from:Ben after:2024" use the `user_messages` indexes, not the text index.

**Q: What breaks at 10 times the load?**

A: The queue partitions for big domains, the spam filter pool, and hot shards (a user who receives 1 million newsletters). Add partitions by recipient domain, scale the filter pool on its own, and split very large mailboxes by time. Under overload, defer with a 4xx. Do not skip the spam check.

**Q: How would you test it?**

A: Run a fake SMTP server that answers 250, 421 and 550 on command. Check that a 421 is retried at the expected times and a 550 bounces at once. Send the same message to 50 people at 10 domains and check there are exactly 10 sessions.

## Related topics

- [Notification System](/?topic=notification-system&read): email is one of its channels, and it uses the same queue and retry ideas.
- [Retries: Backoff and Jitter](/?topic=retry-backoff&read): why the gaps between retries grow.
- [Distributed Message Queue](/?topic=message-queue&read): the durable Outbound Queue.
- [Chat System (WhatsApp-style)](/?topic=chat-system&read): the other "deliver a message to a person" design, with push instead of store and forward.
- [Object Storage](/?topic=object-storage&read): where attachments live.
- [Search Autocomplete](/?topic=search-autocomplete&read): another system built on a text index.
- [Database Sharding](/?topic=database-sharding&read): splitting mailboxes by user.

## Sources

- IETF: [RFC 5321, Simple Mail Transfer Protocol](https://www.rfc-editor.org/rfc/rfc5321) (commands, reply codes, MX use)
- IETF: [RFC 7208, SPF](https://www.rfc-editor.org/rfc/rfc7208), [RFC 6376, DKIM](https://www.rfc-editor.org/rfc/rfc6376) and [RFC 7489, DMARC](https://www.rfc-editor.org/rfc/rfc7489)
- Postfix: [Queue management and retry settings](https://www.postfix.org/QSHAPE_README.html) (backoff and queue lifetime defaults)
- Google: [Gmail size limits](https://support.google.com/mail/answer/6584) (attachment limits)
- PracHub: [Design a temporary email service](https://prachub.com/interview-questions/design-a-temporary-email-service) (a reported question)

## Why This Matters

"Design an email system" is a classic because it mixes a protocol you must follow (SMTP), a service you do not control (other companies' servers), huge storage, search and security in one design. If you can explain store and forward, MX records, the 4xx and 5xx difference, SPF, DKIM and DMARC, grouping by domain, and a message stored once with a row for each user, you can handle most questions about delivery between independent systems.
