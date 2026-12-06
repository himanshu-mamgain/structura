# Saga Pattern and Transactional Outbox

> 💡 **TL;DR**: In a **microservices** system (an app split into small services, each with its own database), one order touches several databases, so it can't be one database transaction. A **saga** runs the order as a chain of small **local transactions**, one per service, and gives each a **compensation**: a new action that undoes it, such as a refund. If a step fails, the compensations run in reverse. The **transactional outbox** saves each event in the same transaction as the data, so a crash can't lose it. And because a **message broker** (the system that carries events between services, such as Kafka) may deliver a message twice, every consumer keeps an **inbox** of message ids it has handled, so a repeat does nothing.

## At a glance

| | One database transaction | Two-phase commit (2PC) | Saga |
|---|---|---|---|
| Works across services with their own databases | No | Yes | Yes |
| All-or-nothing at every moment | Yes | Yes | No: consistent in the end |
| Holds locks while waiting for other services | Within one database | Yes, across all of them | No |
| If one service is down | n/a | Everyone waits | The saga waits or compensates |
| How a failure is undone | Rollback | Rollback | Compensations (new writes) |
| Used for | One service's own data | Rare: databases that support it, inside one company network | Orders, bookings, payments across services |

## What a saga is

**The problem.** A shop splits into an Order Service, an Inventory Service, a Payment Service and a Shipping Service, each with its own database (the **database-per-service** rule: no service reads another's tables). Order 5001 must reserve 2 copies of a ₹1,499 book, charge ₹2,998 (2 × ₹1,499) and book a courier. In one database you would write `BEGIN … COMMIT` around all three. Here there is no single transaction that covers three databases.

**Without a saga**, people try one of two things. They call the three services one after another and hope nothing fails; when Payment fails after Inventory succeeded, 2 copies stay reserved for ever. Or they use two-phase commit (see below), which locks rows in every database while waiting for the slowest service.

**A saga** is a sequence of local transactions. A **local transaction** is an ordinary transaction inside one service's own database. Each step commits on its own, then the next step starts. Every step that can fail later has a **compensating transaction** (a compensation): a new transaction that undoes the business effect of an earlier one.

| Step | Service | Local transaction | Compensation |
|---|---|---|---|
| 1 | Order | create order 5001, status `PENDING` | set status `CANCELLED` |
| 2 | Inventory | reserve 2 copies: stock 7 → 5 | release them: stock 5 → 7 |
| 3 | Payment | charge ₹2,998 | refund ₹2,998 |
| 4 | Shipping | book a courier | none: it's the last step |

If step 3 fails, the saga runs the compensations of the steps that already finished, newest first: release the 2 copies, then cancel the order. A compensation isn't a rollback: step 2 already committed, so it can only be undone by a new write. That's why a refund appears on a card statement as a separate line.

### Order the steps by how hard they are to undo

Put the easy-to-undo steps first and the hard ones last:
- Releasing stock is instant and invisible to the customer.
- A refund is possible, but takes days to reach the card and shows on the statement.
- A parcel that has left the warehouse can't be un-sent.

So the order is reserve, then charge, then ship. The last step, which can't be undone, needs no compensation: once it succeeds, the saga is done. A step after which the saga can no longer be cancelled is called the **pivot**.

### Why not two-phase commit?

**Two-phase commit (2PC)** is a protocol where a coordinator first asks every database "can you commit?" (phase 1, prepare). Each one locks its rows and answers yes. Then the coordinator says "commit" (phase 2). It gives true all-or-nothing, but:
- every database holds its locks until the slowest one answers, so one slow service slows all of them;
- if the coordinator dies between the phases, the databases wait with rows locked;
- Kafka, most NoSQL stores and outside services (a bank's card API, a courier's API) can't join one.

A saga gives up "all-or-nothing at every moment" for "consistent in the end", and in return no service ever waits on another's locks.

## Follow one order through it

Order 5001, with payment declined. The simulator runs this, and the other failures.

| # | What happens | Inventory (stock) | Money taken | Order status |
|---|---|---|---|---|
| 1 | Order Service saves the order and an outbox row in one transaction | 7 | ₹0 | `PENDING` |
| 2 | Outbox relay publishes `OrderCreated` | 7 | ₹0 | `PENDING` |
| 3 | Inventory reserves 2 copies | 5 | ₹0 | `PENDING` |
| 4 | Payment: card declined | 5 | ₹0 | `PENDING` |
| 5 | Compensation: Inventory releases 2 copies | 7 | ₹0 | `PENDING` |
| 6 | Order Service cancels the order | 7 | ₹0 | `CANCELLED` |

Between steps 3 and 5, 2 copies were held for an order that failed. For that moment the system was "inconsistent": another shopper saw 5 in stock instead of 7. A saga accepts that short window, so the user interface must be honest: show "Processing your order", not "Confirmed", while the order is `PENDING`.

If instead Shipping is down, the saga retries with backoff (waits of 1 s, 2 s and 4 s, 7 s in all). A declined card isn't retried: it's a permanent answer. After the last try it compensates two steps: refund ₹2,998, then release the stock.

## Orchestration or choreography

There are two ways to drive the steps.

**Orchestration**: one **saga orchestrator** (a coordinator service, or a workflow engine such as Temporal) knows the steps. It sends a command to each service, waits for the reply, saves its progress, and runs the compensations on failure.

**Choreography**: no coordinator. Each service listens for events and reacts. Inventory hears `OrderCreated` and publishes `StockReserved`. Payment hears that and publishes `PaymentCharged`. On `PaymentFailed`, Inventory releases its stock and Order cancels.

| | Orchestration | Choreography |
|---|---|---|
| Where the flow lives | One place: the orchestrator | Spread across every service's listeners |
| Adding a step | Change the orchestrator | Change several services' listeners |
| Seeing where order 5001 is stuck | Read one row in `saga_instances` | Follow events across services' logs |
| Extra parts | The orchestrator (and its database) | None |
| Risk | The orchestrator becomes a "god service" holding business rules | Cycles and "who reacts to what" no one can see |
| Good for | 4 or more steps, or steps that change often | 2 or 3 simple steps |

**Say this in the interview:** "For checkout I'd orchestrate: four steps with compensations are much easier to read, test and debug in one place, and I store each saga's step so a restarted orchestrator resumes."

The orchestrator saves its progress before each step:

```sql
-- Before acting, the orchestrator records where order 5001 is. After a crash it reads this and carries on.
INSERT INTO saga_instances (order_id, step, status, updated_at)
VALUES (5001, 'charge', 'STARTED', now())
ON CONFLICT (order_id) DO UPDATE SET step = EXCLUDED.step, status = EXCLUDED.status, updated_at = now();
```

`ON CONFLICT … DO UPDATE` writes one row per order and moves it along, so `SELECT * FROM saga_instances WHERE status = 'STARTED' AND updated_at < now() - interval '5 minutes'` finds sagas that are stuck.

## The transactional outbox

**The dual-write problem.** After the Order Service saves order 5001, it must tell the next service. That's two writes to two systems: the database and the broker. No transaction covers both:
- **Commit first, then publish.** If the service crashes in between, the order is saved but the event is lost. Nothing starts the saga, and the order sits in `PENDING` for ever.
- **Publish first, then commit.** If the commit fails, the other services act on an order that doesn't exist.

**The outbox** turns the publish into a database write. The service writes the event as a row in an `outbox` table, in the same transaction as the order. Either both are saved or neither is:

```sql
BEGIN;
INSERT INTO orders (id, customer_id, total, status) VALUES (5001, 77, 2998.00, 'PENDING');
INSERT INTO outbox (id, topic, payload)
VALUES ('evt-81', 'orders', '{"type":"OrderCreated","orderId":5001,"total":2998}');
COMMIT;
```

A separate **outbox relay** then publishes the rows to the broker. It's a small loop that runs every 500 ms:

```sql
BEGIN;
SELECT id, topic, payload FROM outbox
WHERE sent_at IS NULL ORDER BY created_at LIMIT 100
FOR UPDATE SKIP LOCKED;          -- several relays can run: each takes rows the others haven't locked
-- publish each row to Kafka and wait for the broker's acknowledgement…
UPDATE outbox SET sent_at = now() WHERE id = ANY($1);
COMMIT;
```

`FOR UPDATE SKIP LOCKED` locks the rows this relay took, and makes other relays skip them instead of waiting (see [Locking](/?topic=locking&read)). `sent_at IS NULL` marks the rows still to send. An index on `(created_at) WHERE sent_at IS NULL` keeps that query fast however big the table gets.

If the relay crashes after publishing but before marking the row sent, it publishes that row again on its next run. So the outbox gives **at-least-once delivery**: every event arrives, sometimes twice. The next section handles the "twice".

**Polling or change data capture.** Instead of polling, a tool like Debezium can read the database's own change log (the write-ahead log in Postgres) and publish new outbox rows as they're written. This is called **change data capture (CDC)**. It has a lower delay (milliseconds instead of up to one poll interval) and puts no polling load on the table, but it's another system to run.

**The numbers.** At 10k orders a minute (about 167 a second), with about 4 events per order, that's about 667 outbox rows a second. A poll every 500 ms reads about 334 rows, well inside `LIMIT 500`. Each event waits on average about 250 ms, half the poll interval. Seven days of rows would be 667 × 86,400 s × 7 ≈ 403 million, so a nightly job deletes sent rows older than a day.

## Duplicates: the inbox table

Brokers deliver **at least once**: a consumer that crashes after doing the work, but before telling the broker it's done, gets the same message again. Without protection, Payment charges ₹2,998 twice: ₹5,996 for a ₹2,998 order.

An **idempotent consumer** is one that gives the same result however many times it gets the same message. The usual way is an **inbox table**: before doing the work, the consumer records the message id, in the same transaction as the work:

```sql
BEGIN;
INSERT INTO processed_messages (message_id) VALUES ('msg-202') ON CONFLICT DO NOTHING;
-- 1 row inserted: first time → charge, and write PaymentCharged to the outbox
-- 0 rows inserted: a repeat → do nothing
COMMIT;
```

`message_id` is the primary key, so a second insert of `msg-202` inserts nothing. Because the id and the charge commit together, a crash can't leave one without the other. The same idea, used by an API rather than a consumer, is the idempotency key in [Payment Idempotency](/?topic=payment-idempotency&read).

## What it costs and where it stops

- **Eventual consistency.** Between steps, other users can see half-done states: stock held for an order that will fail. Design the states and the screens for it.
- **No isolation.** Two sagas can interleave. Saga A reserves the last copy, saga B sees 0 and fails, then A compensates and the copy is free again. B failed for nothing. Fixes: a "pending" flag that other sagas respect (a **semantic lock**), or re-reading values before acting.
- **Compensations must succeed.** A refund that fails can't be "compensated". Retry it, alert a person after a few tries, and make it idempotent.
- **More moving parts.** An orchestrator, outbox tables, relays, inbox tables, and dashboards to find stuck sagas.
- **Not for everything.** If the steps can live in one service and one database, use one transaction. A saga is the price of splitting data across services, not a goal.

## How to choose

- **All the data in one database?** One transaction. No saga.
- **Several services with their own databases, 2 or 3 simple steps?** A choreographed saga.
- **4 or more steps, or steps that change often?** An orchestrated saga, or a workflow engine (Temporal, AWS Step Functions) that stores the progress for you.
- **A service writes data and must tell others?** A transactional outbox, always. Poll it to start; move to change data capture when the delay or the polling load matters.
- **Consuming any message?** Make it idempotent: an inbox table, or a natural key with `ON CONFLICT DO NOTHING`.
- **Need true all-or-nothing across stores you control, and can accept the locks?** Two-phase commit. That's rare in microservices.

## ⚠️ Critical Mistakes

- **Publishing after the commit, with no outbox.** A crash between the two loses the event, and the order is stuck in `PENDING` for ever.
- **Compensations that aren't idempotent.** A refund retried after a timeout refunds twice.
- **Retrying permanent failures.** A declined card won't succeed on the third try. Compensate at once.
- **Charging before reserving.** If stock then runs out, you must refund, which is slow and visible. Reserve first.
- **Calling it "confirmed" while the saga runs.** The order can still be cancelled. Show `PENDING`.
- **Choreography with ten steps.** Nobody can say where order 5001 is. Use an orchestrator.
- **No timeout on a saga.** A step that never answers leaves stock held for ever. Every saga needs a deadline that triggers compensation.

## Interview Q&As

### Asked in real interviews

**Q: The saga pattern and two-phase commit (2PC), in a distributed systems discussion.** ([NetApp, software engineer level 1 (SDE-1), round 2, LeetCode Discuss](https://leetcode.com/discuss/post/8448835/netapp-sde-1-onsite-interview-by-anonymo-i7yv/))

A: Two-phase commit makes several databases commit together. Phase 1 asks each to prepare and hold its locks; phase 2 tells them all to commit. It's truly all-or-nothing, but everyone waits on the slowest participant, a coordinator crash leaves rows locked, and brokers and outside APIs can't take part. A saga runs one local transaction per service and undoes finished steps with compensations if a later one fails. It never locks across services, and the price is a short window where other users can see a half-done order. Say: "2PC buys atomicity with locks and availability; a saga buys availability with compensations and eventual consistency."

**Q: Distributed transactions and failure handling, with a little on the saga pattern (high-level design round).** ([Salesforce, lead member of technical staff, LeetCode Discuss](https://leetcode.com/discuss/post/7333207/salesforce-lmts-india-interview-experien-bb2k/))

A: Walk through one order with three services. Each step is a local transaction with a compensation, and the steps are ordered so the hardest to undo comes last. The orchestrator stores its progress, so a restart resumes. Transient failures are retried with backoff (1 s, 2 s, 4 s); permanent ones compensate at once. Every event goes through an outbox so a crash can't lose it, and every consumer dedupes with an inbox table. A saga that passes its deadline compensates and alerts.

### Follow-ups interviewers push with

**Q: Payment succeeded, but shipping failed. Walk me through it.**

A: The orchestrator retries Shipping with backoff (1 s, 2 s, 4 s). After the last try it compensates the finished steps in reverse. First it refunds ₹2,998, using the payment id as the idempotency key so a retried refund can't pay out twice. Then it releases the 2 copies (stock 5 → 7), and finally it marks the order `CANCELLED`. The customer sees "We couldn't ship your order; your money is on its way back", not an error page.

**Q: How do you publish an event reliably when a service updates its database?**

A: With a transactional outbox. The event goes into an `outbox` table in the same transaction as the data, so both are saved or neither is. A relay polls unsent rows with `FOR UPDATE SKIP LOCKED`, publishes them and marks them sent, or change data capture streams them from the write-ahead log. Delivery is at least once, so consumers must be idempotent.

**Q: The broker delivers a message twice. What stops a double charge?**

A: An inbox table. The consumer inserts the message id into `processed_messages` in the same transaction as the charge. A second delivery's insert hits the primary key and inserts nothing, so the consumer skips the work.

**Q: Orchestration or choreography for checkout?**

A: Orchestration. Checkout has four steps with compensations, the order of steps matters, and support needs to see where an order is stuck. One orchestrator with a `saga_instances` row per order gives all of that. Choreography suits two or three loosely related reactions, such as sending an email when an order ships.

**Q: What does the user see while the saga runs?**

A: An honest state: `PENDING` ("Processing your order"). The screen updates when the saga ends in `APPROVED` or `CANCELLED`, by polling or a push. Never show "Confirmed" before the pivot step (the last one that can still fail) has succeeded.

## Related topics

- [Payment Idempotency](/?topic=payment-idempotency&read): idempotency keys, the same idea as the inbox for API calls.
- [Message Queue](/?topic=message-queue&read) and [Kafka](/?topic=kafka&read): at-least-once delivery, and why duplicates happen.
- [Retry with Backoff](/?topic=retry-backoff&read): the waits between tries, and which failures to retry.
- [Locking](/?topic=locking&read): `FOR UPDATE SKIP LOCKED`, which lets several relays share the outbox.

## Sources

- Chris Richardson, microservices.io: [Pattern: Saga](https://microservices.io/patterns/data/saga.html) and [Pattern: Transactional outbox](https://microservices.io/patterns/data/transactional-outbox)
- Microsoft Azure Architecture Center: [Saga distributed transactions pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/saga)
- AWS Prescriptive Guidance: [Transactional outbox pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)
- Hector Garcia-Molina and Kenneth Salem, "Sagas" (1987), the paper that named the pattern
- Debezium: [Outbox event router](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html)
- PostgreSQL: [SELECT … FOR UPDATE SKIP LOCKED](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)

## Why This Matters

Every company that splits a monolith into services hits this on day one: the order lives in one database, the money in another, the stock in a third. "How do you keep it consistent?" is one of the most common senior system design questions. A good answer shows the whole chain: a saga with ordered steps and compensations, an outbox so no event is lost, an inbox so no event counts twice, and honest states for the user. It's also what you'd actually build. Get it wrong in production and customers are charged for orders that never ship.
