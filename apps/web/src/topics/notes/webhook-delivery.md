# Webhook Delivery System: Telling Customers What Happened, Reliably

> 💡 **TL;DR**: A **webhook** is an HTTP call that your system makes to a URL a customer registered, to tell them that something happened ("invoice paid"). Without webhooks, the customer has to **poll**: ask your API again and again, "anything new?". A **webhook delivery system** is the machinery that sends these calls without losing any, even though the customer's server is outside your control and often slow or down. It saves each event with the change that caused it, puts one **delivery task** per customer URL on a queue, **signs** each call, **retries** failures with growing waits, parks what still fails in a **dead-letter queue** (a holding area for tasks that ran out of attempts), and uses a per-customer **circuit breaker** so one broken server cannot use up all the workers. The promise is **at-least-once**: every event arrives, sometimes twice, so the receiver must skip repeats.

## What a webhook is, and the problem it solves

A shop uses a payment service. When a customer pays an invoice, the shop's own system must know, to ship the goods.

**Option 1: polling.** The shop's server calls the payment API every 5 seconds: "Did invoice in_0042 get paid?" The shop has 1,000 open invoices, so that is 1,000 ÷ 5 s = 200 calls a second, and nearly all answer "no". The news also arrives up to 5 seconds late.

**Option 2: a webhook.** The shop gives the payment service a URL once, for example `https://api.acme.example/hooks`. When the invoice is paid, the payment service sends one HTTP POST to that URL with the event. No wasted calls, and the news arrives in about a second. This is the idea of "don't call us, we'll call you".

The catch: now **you** are the caller, and the receiver is somebody else's server. It may be down for a deploy, answer in 30 seconds, return an error, or have a wrong certificate. Your promise to customers is "we will keep trying, and we will not lose the event". Everything in this note exists to keep that promise cheaply.

## At a glance

| Question | Short answer |
|---|---|
| What is sent? | One HTTP POST with a JSON (a text data format) body, such as `{"id":"evt_1QxK9aLm","type":"invoice.paid",...}` |
| What counts as success? | Any 2xx status (200 to 299) within the timeout, about 10 seconds |
| What if it fails? | Retry later with growing waits (exponential backoff), for hours or days |
| What if it keeps failing? | Move the task to the dead-letter queue; the customer can replay it later |
| Delivery guarantee | **At-least-once**: never lost, sometimes duplicated |
| How does the receiver trust the call? | A signature: HMAC (hash-based message authentication code) of the timestamp and body |
| How is one bad customer contained? | A circuit breaker and an in-flight limit per endpoint |
| Is order kept? | Not guaranteed: retries reorder events, so the payload carries a timestamp or sequence number |

## The pieces

| Piece | What it is | What it does |
|---|---|---|
| Event Source | The service where the change happens (billing) | Writes the event in the same database transaction as the change |
| Event Store | A table or log of events | The durable truth: events can be read again and replayed |
| Dispatcher | A small worker | Turns one event into one delivery task per subscribed URL |
| Subscription DB | A table of customers' URLs, secrets and event types | Tells the dispatcher who listens to what |
| Delivery Queue | A message queue (see [Distributed Message Queue](/?topic=message-queue&read)) | Holds tasks until a worker is free, and absorbs bursts |
| Delivery Workers | A pool of stateless processes | Sign the body, POST it, and record the result |
| Circuit State | A fast key-value store such as Redis | Keeps each endpoint's recent failures and whether its circuit is open |
| Retry Scheduler | A delayed queue or a table with a "due at" time | Holds a failed task until its next attempt time |
| Dead Letter Queue | A queue or table | Keeps tasks that used all their attempts, for replay |
| Delivery Log | A table, one row per attempt | Shows the customer every attempt, with status and time |

A **stateless** worker keeps nothing between tasks, so any worker can take any task and you add more when the queue grows.

## How it works underneath

### 1. Save the event with the change

The wrong way to send a webhook is to call the customer's URL inside the code that handles the payment. If the server crashes after the payment is saved but before the call, the event is gone. If it calls first and the payment then fails, you told the customer about something that never happened.

The fix is the **outbox idea**: in one database transaction (a group of changes that all succeed or all fail), update the invoice **and** insert a row into the `events` table. A separate process delivers from that table. Now the event exists if and only if the change exists. The [Saga and Outbox](/?topic=saga-outbox&read) note explains this idea in more depth.

### 2. Fan out: one event, one task per endpoint

The dispatcher reads each new event and runs `SELECT url, secret FROM subscriptions WHERE event_type = 'invoice.paid'`. If three customers listen, it writes three delivery tasks. A unique key on `(event_id, subscription_id)` means that if the dispatcher crashes and runs again, it cannot make a task twice.

Fan-out matters because each endpoint has its own fate. Acme being down must not stop Zenith from getting its call.

### 3. Sign the call

Anyone can send a POST to a public URL. How does Acme know the call is really from you? You give each endpoint a **secret** when it registers. Each call carries a signature:

`signature = HMAC-SHA256(secret, timestamp + "." + body)`

HMAC (hash-based message authentication code) mixes a secret key into a hash (a fixed-size fingerprint of data); SHA-256 (a hash function that makes a 256-bit fingerprint) is the usual choice. Only someone who knows the secret can make a matching value. Acme recomputes it from the body it received and compares. It also checks that the timestamp is recent, say within 5 minutes, which stops an attacker from replaying a captured call later. Stripe does the same, with a default tolerance of 5 minutes, and signs every retry again with a new timestamp.

Use a constant-time comparison for the check. A normal `==` stops at the first different character, and the time it takes can leak how many characters matched.

### 4. Send, with a short timeout

A worker takes a task, checks the circuit, signs the body and POSTs it. It waits at most about 10 seconds. A worker is a scarce thing: while it waits for a slow server, it does no other work. Customers are asked to answer `200 OK` quickly, and process the event afterwards.

Success is any 2xx. Everything else is a failure: 3xx redirects (do not follow them: see the security section below), 4xx, 5xx, a timeout, a refused connection and a bad certificate.

### 5. Retry with growing waits

On failure the worker writes the attempt to the Delivery Log and asks the Retry Scheduler to try again later. The waits should grow, because a server that is down needs time, and hitting it every second only makes things worse. **Exponential backoff** doubles the wait each time. **Jitter** adds a small random part (say up to 20%), so that thousands of tasks that failed together do not all retry in the same second. The [Retries and Backoff](/?topic=retry-backoff&read) note covers jitter and retry storms in depth.

Here is the schedule used in the simulator, with a first wait of 30 s:

| Attempt | Wait before it | Time since the event |
|---|---|---|
| 1 | none | 0 s |
| 2 | 30 s | 30 s |
| 3 | 60 s | 90 s |
| 4 | 120 s | 210 s |
| 5 | 240 s | 450 s |
| 6 | 480 s | 930 s (15.5 min) |
| 7 | 960 s | 1,890 s (31.5 min) |
| 8 | 1,920 s | 3,810 s (63.5 min) |

The last time comes from 30 × (1 + 2 + 4 + 8 + 16 + 32 + 64) = 30 × 127 = 3,810 s. Compare a **fixed** policy of one retry every 60 s: 5 attempts reach only 240 s, and 8 reach 420 s. Real providers retry for much longer. Stripe, for example, retries failed live-mode calls for up to 3 days, with growing waits.

### 6. Give up, and let the customer replay

After the last attempt, the task moves to the **dead-letter queue (DLQ)**: a holding area for tasks that could not be delivered. It keeps the event and every attempt's result. The customer sees "failed" in a dashboard, fixes their server, and presses **Replay**, which makes a fresh task. If an endpoint fails for days, you disable the subscription and email the customer, so you stop spending effort on a dead URL.

## One example, end to end: Acme is down for 10 minutes

Event `evt_1QxK9aLm` (`invoice.paid`) is saved at t = 0 s. Acme's server is down until t = 600 s. The policy is exponential with 8 attempts.

| Attempt | Time | What happens |
|---|---|---|
| 1 | 0 s | Connection refused. Failure 1. Next try at +30 s. |
| 2 | 30 s | Refused. Failure 2. |
| 3 | 90 s | Refused. Failure 3. |
| 4 | 210 s | Refused. Failure 4. |
| 5 | 450 s | Refused. Failure 5, the circuit for Acme opens for 60 s. |
| 6 | 930 s | Acme has been back since 600 s. A new signature and timestamp are made. **200 OK.** Delivered. |

Delivered after 930 s with 5 failed attempts, and nothing lost. Now change one setting. With **5 attempts** instead of 8, the last try is at 450 s, still before Acme is back, so the task goes to the DLQ. With a **fixed 60 s** policy and 8 attempts, the attempts run at 0, 60, … 420 s, all before 600 s, so that also ends in the DLQ. This is why long retry windows matter: outages last longer than people expect.

## The noisy neighbour: one bad endpoint, a shared pool

Suppose the pool has 500 workers shared by all customers, and Acme starts timing out (10 s per call). Acme gets 1k events a second.

- Workers wanted: 1k a second × 10 s = **10k** workers, from a pool of 500.
- The whole pool can finish only 500 ÷ 10 s = **50** calls a second, for everyone.
- Every other customer's tasks wait behind Acme's. One broken server has slowed all of them. This is the **noisy neighbour** problem.

Two tools fix it:

1. **An in-flight cap per endpoint.** Allow at most 20 calls at once to Acme. Acme can then hold at most 20 ÷ 500 = 4% of the pool, however slow it is. Its own tasks queue up, which is fair.
2. **A circuit breaker per endpoint.** After 5 failures in a row, **open** the circuit for 60 s: workers stop calling Acme and park its tasks without holding a worker. After 60 s, let one **probe** call through. If it works, close the circuit; if not, stay open. The [Circuit Breaker](/?topic=circuit-breaker&read) note explains the three states. In the simulator, set the endpoint to "Slow" at 1k events a second: with the breaker off the pool is starved, and with it on the pool is held for only about the first 10 s.

Also split the queue by endpoint or by customer, so Acme's backlog of 600k tasks does not sit in front of everyone's tasks in one line.

## Real code

The first block signs a body and verifies a received one. It uses the secret and the timestamp, and compares in constant time. The second block is a worker: it checks the circuit, sends with a 10 s timeout, logs, then either finishes, retries later or gives up. Tasks wait `30 s × 2^(attempt − 1)` plus up to 20% jitter, and `BREAK_AFTER = 5` failures open the circuit for 60 000 milliseconds (60 s). The third block is SQL: the receiver's dedupe table, and the retry scheduler's query. `FOR UPDATE SKIP LOCKED` lets many schedulers take different due rows without waiting for each other.

See the code tabs on the topic page for the three blocks.

## Delivery guarantees and duplicates

You cannot get exactly-once delivery over a network. Picture this: Acme processes the event and sends `200 OK`, but the reply is lost. You see a timeout, so you retry, and Acme processes the event a second time. The only safe choice is **at-least-once** delivery plus an **idempotent receiver**: one that gives the same result when it sees the same event twice.

How: every attempt carries the same `Webhook-Id` (the event id). The receiver does `INSERT INTO handled_events (event_id) ... ON CONFLICT DO NOTHING`. One row inserted means "new, process it". Zero rows means "seen, return 200 and skip". The [Idempotent Payments](/?topic=payment-idempotency&read) note shows the same idea for payments.

**Order.** Event A ("invoice.created") can fail and retry, while event B ("invoice.paid") goes through, so B arrives first. Do not promise order. Put a timestamp or a sequence number in each payload, and tell receivers that when order matters, they should fetch the current state from your API after a webhook ("thin events").

## Security

- **HTTPS only**, and check the certificate.
- **Signatures** with a per-endpoint secret, a timestamp, and a 5 minute tolerance. Allow **two secrets** at once while a customer rotates theirs.
- **SSRF** (server-side request forgery: tricking a server into calling addresses it should not). A customer could register `http://169.254.169.254/` (the cloud's metadata address) or `http://10.0.0.5/admin`, and your workers would call it from inside your network. Defend: resolve the name first and refuse private, loopback and link-local IP ranges; connect to the address you checked; do not follow redirects; send from a locked-down network.
- **Do not put secrets in the payload.** Send ids, and let the receiver fetch details with an authenticated API call.

## What it costs, and where it stops

An example with 100 million deliveries a day:

| Quantity | Working | Result |
|---|---|---|
| Average rate | 100 million ÷ 86,400 s | about 1,157 a second |
| Peak rate | 1,157 × 5 | about 5.8k a second |
| Calls in flight at peak | 5.8k × 0.3 s (average attempt) | about 1.7k, so run about 2k workers |
| Log storage | 1 KB × 100 million | about 100 GB a day, 3 TB for 30 days |
| Network out | 2 KB × 100 million | 200 GB a day, about 2.4 MB a second |

Retries add traffic, usually a few percent in healthy times, and a large spike after an outage. Stage a release of parked tasks: if 10,000 tasks wait on one endpoint and you release them over 60 s, the endpoint sees about 167 calls a second instead of 10,000 at once.

Limits: you can't make the customer's server fast, can't guarantee order, and can't promise exactly-once. Webhooks are also poor for huge payloads or for customers behind a firewall (they cannot expose a URL). For those, offer polling, or an event stream the customer pulls from.

## How to choose

| If the customer… | Use |
|---|---|
| Needs news in seconds and has a public HTTPS server | Webhooks |
| Is behind a firewall or has no server | Polling an events API with a cursor, or a pull queue |
| Needs every event in strict order | A pull stream (like [Kafka](/?topic=kafka&read)) rather than push |
| Needs huge payloads | A webhook with the id only, then a fetch from your API |
| Is a large partner with high volume | A dedicated queue and worker limit for that partner |
| Is a mobile browser or app | Push notifications, not webhooks (see [Web Push](/?topic=web-push&read)) |

Retry policy: pick a window from a few hours (internal tools) to a few days (payments), with the first wait of 30 s to 1 min, doubling, with jitter, capped at a few hours.

## ⚠️ Critical Mistakes

- **Sending from the request handler.** A crash loses the event, or announces a rolled-back change. Save the event in the same transaction, deliver from a queue.
- **Retrying every second, or forever.** It hammers a server that is down, and fills your queue. Use growing waits with jitter and a hard stop, then the DLQ.
- **A long timeout.** A 60 s timeout holds a worker for a minute for each dead call. Use about 10 s.
- **No per-endpoint limit.** One slow customer takes the whole pool. Add a circuit breaker and an in-flight cap.
- **Treating any 3xx as fine or following redirects.** It opens the door to SSRF and lost events. Count only 2xx as success and do not follow redirects.
- **Signing only the body.** Without a timestamp, a captured call can be replayed for ever. Sign `timestamp + "." + body` and check freshness.
- **Comparing signatures with `==`.** It leaks timing information. Use a constant-time compare.
- **Assuming no duplicates.** The receiver must dedupe on the event id. Say so in your docs.
- **Promising order.** Retries break it. Put a sequence number in the payload.
- **Dropping failed events silently.** Keep them in a DLQ, show them in a dashboard, and let customers replay.

## Interview Q&As

**Q: Design webhook, POI (point of interest), chat, CI (continuous integration)/CD (continuous delivery), payments** ([OpenAI, PracHub](https://prachub.com/interview-questions/design-webhook-poi-chat-ci-cd-payments))

A: The webhook part asks for a service where users register callbacks for events. Start with requirements: register a URL and event types, deliver at-least-once, retry, sign, and show attempts. Then draw the flow of this note: the Event Source saves the event with the change, the Dispatcher fans it out into one task per URL, the queue feeds stateless workers, and failures go to the Retry Scheduler and then the DLQ. Say the key sentence: "exactly-once is impossible over a network, so I send at-least-once and the receiver dedupes on the event id". Then spend your remaining time on the two things that separate good answers: retries with jitter, and isolating a bad customer.

**Q: Design high-throughput event subscription system** ([Google, PracHub](https://prachub.com/interview-questions/design-high-throughput-event-subscription-system), a close variant)

A: Same shape, with more weight on volume. Take 100 million events a day: about 1,157 a second on average and about 5.8k at peak. Partition the queue by customer so one backlog cannot block others, add workers as the queue grows, and use back-pressure (slow the producers or shed load when the queue is full) instead of letting memory fill. Isolate tenants with per-endpoint limits and circuit breakers. Say what you measure: queue age (how long the oldest task has waited), delivery success rate per endpoint, and p99 attempt latency.

**Q: How do you make sure an event is never lost?**

A: Write the event in the same transaction as the business change, so the event exists if and only if the change does. A dispatcher reads events from that table, so a crash only delays delivery. Tasks stay in the queue or the `deliveries` table until a worker records success, and a task whose worker died becomes visible again after a visibility timeout. Say this in the interview: "the database row is the source of truth, and the queue is just a way to hand out work".

**Q: Exactly-once or at-least-once? Why?**

A: At-least-once. If the receiver's 200 OK is lost, the sender cannot tell "not processed" from "processed, reply lost", so it must retry. That makes duplicates possible. The receiver makes them harmless by storing each event id (`INSERT … ON CONFLICT DO NOTHING`) and returning 200 for repeats. Together they behave like exactly-once in effect.

**Q: How do you retry, and for how long?**

A: Exponential backoff with jitter: 30 s, 60 s, 120 s and so on, with up to 20% random, and a cap on the wait. Eight attempts reach 3,810 s (63.5 min); providers like Stripe go up to 3 days. Stop at the window, move to the DLQ, alert, and let the customer replay. The "why not retry every second?" answer: a server that is down gets no time to recover, and a recovering one is knocked down again by the pile of retries.

**Q: What breaks at 10× the load, or when one customer is very slow?**

A: The shared worker pool. A 10 s timeout at 1k events a second wants 10k workers from a pool of 500, and the whole pool can do only 50 calls a second. Fix with a per-endpoint circuit breaker (open after 5 failures for 60 s, then probe), an in-flight cap (20 per endpoint = 4% of the pool), a queue per customer, and a shorter timeout. At 10× load in general, add workers and partitions, and check that the log database can take the writes: 1 KB × 100 million a day is 100 GB a day.

**Q: How does the receiver know the call is really from you?**

A: A signature: HMAC-SHA256 of `timestamp + "." + body` with a secret per endpoint, sent in a header. The receiver recomputes it, compares in constant time, and rejects timestamps older than 5 minutes (replay protection). Sign each retry afresh. Support two secrets at once for rotation. Also use HTTPS, so the secret-signed body cannot be read on the way.

**Q: How would you test it?**

A: Write a fake receiver with switches: return 500, hang for 30 s, drop the connection, return 200 but close before the body ends, redirect. Check that attempts follow the schedule (use a fake clock), that the circuit opens after 5 failures, that a replayed old timestamp is rejected, that a duplicate delivery is skipped by the receiver, and that killing a worker mid-task leads to a retry, not a loss. Add a load test with one slow endpoint among 1,000 healthy ones and watch that the healthy ones' latency stays flat.

## Related topics

- [Retries and Backoff](/?topic=retry-backoff&read): the waits, jitter and retry storms used here.
- [Circuit Breaker](/?topic=circuit-breaker&read): the three states behind the per-endpoint breaker.
- [Distributed Message Queue](/?topic=message-queue&read): the Delivery Queue and the dead-letter queue.
- [Saga and Outbox](/?topic=saga-outbox&read): saving the event with the change.
- [Idempotent Payments](/?topic=payment-idempotency&read): the same dedupe idea on the receiving side.
- [Notification System](/?topic=notification-system&read): another fan-out system, to phones and email.
- [Distributed Job Scheduler](/?topic=job-scheduler&read): the retry scheduler works like it.

## Sources

- Stripe documentation: [Receive Stripe events in your webhook endpoint](https://docs.stripe.com/webhooks) (live-mode retries for up to 3 days with exponential backoff) and [Check the webhook signatures](https://docs.stripe.com/webhooks/signatures) (signed timestamp, 5 minute default tolerance)
- Standard Webhooks: [Specification](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) (the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers)
- Hookdeck: [Stripe webhooks in production: duplicates, ordering, retries and timeouts](https://hookdeck.com/webhooks/stripe/guide-duplicates-ordering-retries-timeouts)
- Educative: [Webhook system design](https://www.educative.io/blog/webhook-system-design)
- PracHub candidate reports (linked in the questions above)

## Why This Matters

"Design a webhook system" is a favourite because it hides many ideas in one small box: the outbox, queues, retries with backoff, idempotency, signatures, circuit breakers and multi-tenant isolation. A weak answer is "POST to the URL and retry if it fails". A strong answer saves the event first, fans out per endpoint, says why delivery is at-least-once, shows a retry schedule with real numbers, and explains how one slow customer is kept from using the shared workers. In your own work, anything that calls a URL you do not control, such as a payment callback, a CI trigger or a chat bot, needs the same care.
