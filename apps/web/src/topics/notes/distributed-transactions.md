# Distributed Transactions: 2PC vs Saga

> 💡 **TL;DR**: A **transaction** is a group of changes that either all happen or none does. A database gives you that inside one database. But a checkout changes stock, money and shipping in three services, and each service owns its own database, so no single database can promise "all or none". There are two answers. **Two-phase commit (2PC)** has a coordinator ask every service "can you do it?", lock the rows, and then tell everyone to commit or abort together: clean, but the locks are held across the network, and a crashed coordinator can freeze them for as long as it takes to restart (30 s in our model). A **saga** runs one small local transaction per service, and if a later one fails it runs **undo steps** for the earlier ones. A saga never blocks, but other people can see half-done states, and every step must be safe to repeat. Most modern systems use sagas between services.

## At a glance

| | Two-phase commit (2PC) | Saga (orchestrated) |
|---|---|---|
| Idea | Ask everyone to prepare and lock, then commit together | Commit each step at once, undo earlier steps if a later one fails |
| Steps run | In parallel | One after another |
| Time for our 3-service checkout (model) | 55 ms | 80 ms |
| Longest lock held in a service | 35 ms (30.03 s if the coordinator crashes) | 5 ms |
| Can others see a half-done order? | No | Yes, for a short time |
| If a service fails | Everyone aborts, nothing to undo | Run the undo steps, newest first |
| If the coordinator crashes | Services wait in doubt with locks held | Restart, read the log, carry on |
| Needs from each service | Support for prepare and commit, for example XA (a standard interface for it) | A "do" action and an "undo" action, both safe to repeat |
| Good for | Databases you control, inside one system | Calls between services, long flows |

## What a distributed transaction is, and why it exists

A **transaction** is a group of changes that obeys one rule: all of them happen, or none does. A bank transfer is the classic case. Taking ₹500 from account A and adding ₹500 to account B must not stop halfway.

Inside one database this is built in. You write `BEGIN`, make your changes, write `COMMIT`, and the database makes sure of the rule, even if the power fails. This is the **atomicity** part of ACID (atomicity, consistency, isolation, durability: the four promises of a database transaction).

Now take an online shop that has split its code into **services**: small programs that each own one job and one database. When a customer buys one pair of headphones (a stock keeping unit (SKU) is a product's code; this one is H-204) for ₹2,499, three services must change:

- The **Inventory Service** takes one unit out of stock (50 becomes 49).
- The **Payment Service** charges the card ₹2,499.
- The **Shipping Service** creates a shipment to the customer's pincode (an Indian postal code).

Each of those is a change in a different database. There is no `BEGIN` that covers all three. If the charge works and shipping fails, you have taken money for something you can't send. If stock is reduced and the charge fails, the headphones are stuck in limbo and nobody can buy them.

Without any plan, this is exactly what happens: a crash or an error between two calls leaves the system half-done, and someone has to fix it by hand. A **distributed transaction** is any plan that gives you back "all or none" across several services. This note covers the two main plans.

## Two-phase commit: ask, lock, then decide

**Two-phase commit** (2PC) has one **coordinator** (the service in charge, here the Order Service) and several **participants** (the Inventory, Payment and Shipping services). As the name says, it has two phases.

**Phase 1, prepare.** The coordinator writes "transaction tx-8841 started" to its own log, then sends `PREPARE` to every participant at the same time. Each participant does the work, but doesn't make it visible. It takes locks on the rows it touched, writes a **prepare record** to its own disk, and answers `YES` or `NO`. A `YES` is a promise: "if you tell me to commit, I can, even if I crash and restart first."

**Phase 2, commit or abort.** If every vote is `YES`, the coordinator writes `COMMIT` to its log and sends it to everyone. If any vote is `NO`, it writes `ABORT` and sends that. Each participant then applies or rolls back its change and releases its locks.

The coordinator's write of the decision to its log is the real **commit point**. Once it is on disk, the answer can't change, even if the coordinator crashes a moment later.

Here is our checkout, step by step, with the timing model we use in the simulator: 10 ms for a message between two services in one data centre, 5 ms to write one record safely to disk (a disk **sync**, short for synchronise: forcing the write to the disk, not just to memory).

| Time (ms) | What happens |
|---|---|
| 0 | The coordinator sends `PREPARE` to all three services |
| 10 | It arrives. Each service takes its row locks (for example the stock row of H-204) |
| 15 | Each service has written its prepare record (10 + 5 ms) |
| 25 | The three `YES` votes are back at the coordinator (15 + 10 ms) |
| 30 | The coordinator has written `COMMIT` to its log (25 + 5 ms) |
| 40 | `COMMIT` arrives at each service (30 + 10 ms) |
| 45 | Each service has applied the change and released its locks (40 + 5 ms) |
| 55 | The acknowledgements are back and the client gets its answer (45 + 10 ms) |

The locks were held from 10 ms to 45 ms: **35 ms**. During that time no other order can change the H-204 stock row. All three services run in parallel, so the total is 55 ms, not three times as long.

In Postgres, the participant side is built in. The command `PREPARE TRANSACTION 'tx-8841'` does phase 1 and `COMMIT PREPARED 'tx-8841'` does phase 2. The feature is off by default: the setting `max_prepared_transactions` is 0 until you raise it.

```sql
-- Phase 1, on the Inventory database: do the work, then promise.
BEGIN;
UPDATE stock SET available = available - 1 WHERE sku = 'H-204';
PREPARE TRANSACTION 'tx-8841';   -- the row stays locked, even if Postgres restarts

-- Phase 2, once the coordinator has written COMMIT to its log:
COMMIT PREPARED 'tx-8841';       -- or ROLLBACK PREPARED 'tx-8841' if any vote was NO
```

The first block takes one unit out of stock and promises to commit. The second block finishes it. Between the two, `SELECT * FROM pg_prepared_xacts` lists the "in doubt" transactions.

## The blocking problem

A participant that voted `YES` has made a promise it can't take back. It can't abort alone, because the coordinator might have told the others to commit. It can't commit alone, because the coordinator might have told them to abort. It has to wait for the answer.

Now the coordinator crashes at 25 ms, after the votes arrive and before it writes its decision:

1. All three services are **in doubt**. Their locks stay held.
2. The coordinator takes 30 s to restart (a pod restarting, in our model).
3. It reads its log, finds no decision for tx-8841, and aborts. The `ABORT` arrives and is applied about 15 ms after the restart.
4. The locks were held from 10 ms to about 30,040 ms: **30.03 s**.

What does that cost? Suppose a flash sale sends 40 orders a second for the same headphones. Every one of them needs the same stock row, so 40 × 30.03 s ≈ **1,201 orders** wait behind a lock that no one can release. This is why 2PC is called a **blocking protocol**: one failure in one place stops unrelated work in other places.

More rounds can reduce this. Three-phase commit adds a step so participants can decide on their own after a timeout, and systems like Google Spanner run 2PC between groups of machines that each agree by consensus (see [Leader Election](/?topic=leader-election&read)), so the "coordinator" is never a single machine. Both cost more messages and more complexity.

Also, 2PC is only as fast as its slowest participant, and the hot row's throughput is capped by the lock time: with 35 ms of locking, one stock row handles at most 1,000 ms ÷ 35 ms ≈ 28 orders a second.

## Saga: small steps, with undo

A **saga** gives up the idea of one big transaction. It is a list of **local transactions**, one per service, and each one commits at once in its own database. Every step comes with an **undo step**, called a **compensation**: an action that reverses the effect of the step. If step 3 fails, the saga runs the undo steps for steps 2 and 1, **newest first**.

For our checkout:

| Step | Does | Undo (compensation) |
|---|---|---|
| 1 Reserve stock | Stock 50 → 49, save a reservation | Release the reservation, stock 49 → 50 |
| 2 Charge payment | Charge ₹2,499, insert a ledger row | Refund: insert a new ledger row of +₹2,499 |
| 3 Create shipment | Create shipment for the pincode | None: nothing comes after it that could fail |

Two things to notice. First, a refund isn't an erase. You can't un-charge a card; you add a new row that pays the money back. Second, the order of the steps matters: put the step that is hardest to undo last. Stock is easy to release, a refund takes days to reach a card, and a parcel on a lorry can't be taken back.

The simulator timing: one step is the command out (10 ms) + the local commit (5 ms) + the reply back (10 ms) = **25 ms**. Three steps = 75 ms, plus 5 ms to write `CONFIRMED` in the log = **80 ms**. That is slower than 2PC's 55 ms, because the steps run one after another. But no service held a lock longer than **5 ms**, the length of its own local commit.

If step 3 fails (no courier serves pincode 194101), the saga undoes two steps: 2 × 25 ms = 50 ms more. The order is `CANCELLED` at 75 + 50 + 5 = **130 ms**.

### Orchestration or choreography

There are two ways to run a saga:

- **Orchestration**: one service, here the Order Service, is the **orchestrator**. It sends each command, waits for the reply, and decides the next step. The whole flow is in one place, easy to read and debug. The cost is one service that knows about all the others.
- **Choreography**: there is no boss. Each service reacts to an event from another: "stock reserved" makes Payment charge, "payment done" makes Shipping ship. No central service, but the flow is spread over many services, and it gets hard to see the whole picture as it grows.

Start with orchestration. Choose choreography for short flows with two or three services.

### The log: how a saga survives a crash

The orchestrator writes each step to a **Transaction Log** (a table in its own database) before moving on: `STARTED`, `STOCK_RESERVED`, `PAYMENT_DONE`, and so on. If it crashes after `PAYMENT_DONE` and restarts 30 s later, it reads the log, sees the saga stopped after step 2, and sends the shipping command. In that 30 s, no service held a lock, and the stock row was free for other shoppers: **0 orders blocked**, against 1,201 with 2PC.

The log write must be reliable. The usual trick is the **outbox pattern**: write the saga state and the "message to send" in the same local transaction, and let a separate process send the message afterwards. This stops a crash from landing between "I logged it" and "I sent it".

## Every step must be safe to repeat

Message brokers (see [Message Queue](/?topic=message-queue&read) and [Kafka](/?topic=kafka&read)) usually promise **at-least-once delivery**: a message arrives one or more times, never zero. So the payment command can arrive twice. The orchestrator also retries a command whose reply it never saw.

What happens to the customer?

| Delivery | Cards charged | Result |
|---|---|---|
| Arrives once | ₹2,499 | Correct |
| Arrives twice, no idempotency key | ₹2,499 × 2 = ₹4,998 | The customer is charged twice; the saga records only one charge, so a later refund returns ₹2,499 and ₹2,499 is lost |
| Arrives twice, with an idempotency key | ₹2,499 | The second copy finds the key and returns the saved result |

An **idempotency key** is a unique string sent with a command. Here the key is the order id plus the step name: `ord_8841-pay`. The Payment Service stores the key with a `UNIQUE` constraint, so the second insert fails, and it returns what the first one saved. The full pattern is in [Idempotent Payments](/?topic=payment-idempotency&read).

```js
// The broker may deliver this twice. The UNIQUE key on idempotency_key makes the second run harmless.
async function charge(key, orderId, amountInr, card) {
  return db.transaction(async (tx) => {
    const inserted = await tx.query(
      `INSERT INTO payments (id, order_id, idempotency_key, amount_inr, kind)
       VALUES (gen_id(), $1, $2, $3, 'charge')
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [orderId, key, amountInr],
    )
    if (inserted.rowCount === 0) {
      return (await tx.query('SELECT id FROM payments WHERE idempotency_key = $1', [key])).rows[0]
    }
    await bank.capture(card, amountInr, { idempotencyKey: key })
    return inserted.rows[0]
  })
}
```

This function tries to insert a payment row with the key. `ON CONFLICT … DO NOTHING` means a second attempt inserts nothing, and `rowCount === 0` tells the code it is a repeat, so it returns the saved row instead of calling the bank again. The same key is passed on to the bank, so the bank also ignores a repeat. The **undo steps need keys too**: `ord_8841-refund`.

## What a saga costs you: no isolation

In ACID, **isolation** means other users never see a transaction half-done. A saga has no isolation. After step 1 commits, anyone can see stock at 49, though the order might be cancelled 50 ms later. After step 2, the customer may see a charge before the refund.

You design around this:

- **Reserve, don't sell.** Step 1 makes a reservation with a state like `RESERVED`, not a final decrement. A reservation can have an expiry time.
- **Show honest states.** The order is `PENDING` until the saga ends, then `CONFIRMED` or `CANCELLED`. Never show a half-done order as final.
- **Use versions.** A version number on the row lets a later step notice that something changed between steps.

## How to choose

| Situation | Use |
|---|---|
| Two Postgres databases you control, a short operation, low traffic on the rows | 2PC is fine |
| Calls between services over a network, owned by different teams | Saga |
| One step can take minutes or days (a bank transfer, a delivery) | Saga: you can't hold a lock for a day |
| All data in one database | A plain database transaction, no distributed plan at all |
| A hot row that thousands of orders want | Saga: lock time must stay short |
| Steps you can't undo (an email sent) | Saga, with those steps last, or a "sorry" email as the undo |
| 3 or fewer services, simple flow | Choreography |
| 4 or more services, or a branching flow | Orchestration |

A good first question: *can I avoid the problem?* If stock, payments and shipping could live in one database, a single transaction would do, and that is simpler than any saga. Only split the data when you have a real reason.

## ⚠️ Critical Mistakes

- **Using 2PC across services over the public internet.** One slow or dead participant freezes every lock. Use a saga.
- **A saga step with no undo.** Decide the undo before you write the step. If it can't be undone, make it the last step.
- **Steps that aren't idempotent.** Brokers deliver at least once, and retries are normal. A charge without an idempotency key will charge twice.
- **Undo steps that can fail and are never retried.** Retry an undo until it works, and raise an alert if it keeps failing.
- **Not logging the saga state.** If the orchestrator keeps its progress in memory, a crash leaves charges with no order. Write the state before the next step.
- **Showing a half-done order as final.** Say `PENDING` until the saga ends.
- **Putting the irreversible step first.** Shipping a parcel before the card is charged means you can't take the parcel back.
- **Forgetting that the lost reply and the failed step look the same.** The orchestrator only sees a timeout. Retry with the same key and let the service say whether it already did the work.

## Interview Q&As

**Q: Why can't you wrap calls to three services in one database transaction?**

A: A database transaction only covers changes inside one database. Each service owns its own database and can fail on its own, so there is no single place that can promise "all or none". You need a protocol between the services: 2PC or a saga.

**Q: What is the difference between 2PC and a saga?**

A: Two-phase commit locks the rows in every service, asks them all to prepare, and then commits them together, so nothing is visible until all agree. A saga commits each step at once and reverses earlier steps with undo steps if a later one fails. 2PC gives isolation but blocks. A saga doesn't block but shows half-done states.

**Q: What happens in 2PC if the coordinator crashes after the votes?**

A: Every participant that voted yes is in doubt. It can't commit or abort alone, so it holds its locks until the coordinator comes back and reads its log. In our model a 30 s restart holds the stock row for 30.03 s and blocks about 1,201 orders at 40 orders a second.

**Q: How does a saga handle a failure in the middle?**

A: It runs the undo steps for the finished steps, newest first. For our checkout, a shipping failure makes it refund the payment and then release the stock. Each undo is itself idempotent and is retried until it succeeds.

**Q: Orchestration or choreography?**

A: Orchestration puts the flow in one service, so it is easier to read, test and debug, and I would start there. Choreography has each service react to events, which avoids a central service but scatters the flow. I would use it for short flows with two or three services.

**Q: How does the orchestrator survive a crash?**

A: It writes each step to a log before moving on, ideally in the same transaction as its own state (the outbox pattern). After a restart it reads the log, finds the last finished step, and continues. Because every step is idempotent, repeating the last one is safe.

**Q: How do you stop a customer seeing a half-done order?**

A: A saga can't hide it, so you design for it. Use reservations instead of final decrements, show `PENDING` until the saga ends, and use version numbers so later steps notice changes made in between.

## Related topics

- [Idempotent Payments](/?topic=payment-idempotency&read): the idempotency key pattern that makes every saga step safe to repeat.
- [Message Queue](/?topic=message-queue&read) and [Kafka](/?topic=kafka&read): how commands and events travel between the services, usually at least once.
- [Locking: Redis and Database](/?topic=locking&read): the locks 2PC holds, and how long they can last.
- [Ticket Booking](/?topic=ticket-booking&read): seat holds are a reservation, the same trick as step 1 of the saga.
- [Leader Election](/?topic=leader-election&read): how a group of machines can agree without one single coordinator.

## Sources

- Hector Garcia-Molina and Kenneth Salem, "Sagas" (1987), the paper that named the pattern: https://www.cs.cornell.edu/andru/cs711/2002fa/reading/sagas.pdf
- Pat Helland, "Life beyond Distributed Transactions: an Apostate's Opinion": https://queue.acm.org/detail.cfm?id=3025012
- PostgreSQL documentation, `PREPARE TRANSACTION` and `COMMIT PREPARED`: https://www.postgresql.org/docs/current/sql-prepare-transaction.html
- Chris Richardson, "Pattern: Saga" on microservices.io: https://microservices.io/patterns/data/saga.html
- Pattern: Transactional outbox on microservices.io: https://microservices.io/patterns/data/transactional-outbox.html

## Why This Matters

The moment a system is split into services, "the order is saved" stops being one fact in one place. Every payment, booking and signup flow has to answer what happens if the second call fails or the first one is repeated. Knowing 2PC shows you what all-or-nothing really costs: locks, waiting and a coordinator that must not die. Knowing sagas shows you how real systems cope: small commits, honest states, undo steps and idempotent retries. These are the questions interviewers ask when they say "now the payment service is down".
