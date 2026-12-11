# Event Sourcing and CQRS

> 💡 **TL;DR**: **Event sourcing** means you save every change as an **event** (a fact that already happened, such as "withdrew ₹3,000") instead of overwriting one row with the latest value. The current state is the sum of the events. **CQRS** (command query responsibility segregation) means you use one model to change data and a different model to read it. Together: writes are checked and appended to an event stream, a **projector** (a small program that turns events into table rows) builds read tables from them, and you can rebuild any read table, or the state at any past moment, by replaying the events. You pay with eventual consistency (reads can be a moment late) and more moving parts, so use it where history matters, such as money, orders and audits.

## At a glance

| | Normal table, CRUD (create, read, update, delete) | CQRS with normal tables | Event sourcing + CQRS |
|---|---|---|---|
| What is stored | The latest state only | Latest state, in a write table and a read table | Every change as an event; read tables are derived |
| History and audit | Lost, unless you add an audit table | Lost, unless you add one | Built in: the events are the history |
| "What was the balance on 3 March?" | Cannot answer | Cannot answer | Replay events up to that date |
| Read speed | Same table for both | Read table shaped for the screen | Read tables shaped for the screen |
| Reads right after a write | Always current | A moment late | A moment late |
| Fix a wrong read table | Edit rows by hand | Rebuild from the write table | Replay events |
| Complexity | Low | Medium | High |
| Fits | Most apps | Read-heavy apps with different read shapes | Money, orders, audits, undo, "why did this change" |

## What event sourcing is

**The problem.** A bank keeps a table `accounts(id, balance)`. Account 1001 has balance 12,400. A customer withdraws ₹3,000, and the code runs `UPDATE accounts SET balance = 9400`. Now the table says 9,400. It no longer says what the balance was before, when it changed, who did it, or why. If a customer disputes a charge, or a bug writes a wrong number, you have nothing to check against. The usual fix is an audit table, but then you keep two records that can disagree.

**Event sourcing** flips this. The source of truth is an **event stream**: an ordered list of events for one thing (here, one account). An **event** is a record of something that already happened, named in the past tense, with its data. It is never edited or deleted. The balance is not stored as truth. You work it out by starting at 0 and applying each event in order. That step of adding events up is a **fold** (also called a reduce).

Account 1001's stream, in short form:

| Version | Event | Data | Balance after |
|---|---|---|---|
| 1 | AccountOpened | owner "Asha" | 0 |
| 2 | MoneyDeposited | ₹10,000 | 10,000 |
| 3 | MoneyWithdrawn | ₹2,500 | 7,500 |
| 4 | MoneyDeposited | ₹4,900 | 12,400 |
| 5 | MoneyWithdrawn | ₹3,000 | 9,400 |

The **version** is the position in the stream (1, 2, 3…). It matters later for concurrency. The "balance after" column is not stored; it is the running sum.

**What you would do without it.** You would keep the latest state and add logs or audit tables on the side. That works for many apps. Event sourcing earns its cost only when the history itself is a feature: you must prove how a number came about, undo or replay changes, or build several different views of the same facts later.

An **aggregate** is the unit that one command changes and that must stay consistent: here, one account. Each aggregate has its own stream. A command touches one aggregate at a time, so you never need a lock across accounts.

## What CQRS is

**CQRS** stands for command query responsibility segregation: use separate models for changing data and for reading it.

- A **command** is a request to change something ("withdraw ₹3,000"). It can be refused. It goes to the **write model**, which holds the business rules (no negative balance).
- A **query** is a request to read ("what is my balance? show my last 20 payments"). It goes to a **read model**: a table or index built for exactly that question. It holds no rules.

**Why split them.** The shape that is best for checking rules (small, strict, one account) is rarely the best for reading (wide screens that join data from many places, search, reports). Splitting lets you scale and store each side as it needs: a Postgres table for writes, a search index for text queries, a cache for the home screen.

**CQRS and event sourcing are separate ideas.** You can use CQRS with ordinary tables: write to a table, copy the data to a read table. You can use event sourcing without CQRS, but then every read must fold events, which is slow for lists. In practice they are used together: the events are a clean feed that keeps every read model up to date.

## How a command flows, step by step

One example: account 1001 is at version 230 with balance ₹12,400. The client sends "Withdraw ₹3,000".

1. **Load the state.** The Command Service reads the account's events and folds them. With a snapshot (below) it loads one snapshot plus a few events.
2. **Decide.** It checks the rule: 12,400 ≥ 3,000, so the command is allowed. It creates one new event, `MoneyWithdrawn { amount: 3000 }`. If the rule had failed (say, a ₹20,000 withdrawal), it would write nothing and return an error. A refused command is not an event, because nothing happened.
3. **Append.** It inserts the event as version 231, saying "I expect the stream to be at version 230". If the stream is still at 230, the insert works.
4. **Publish.** The new event is sent on the event bus (Kafka, a log other programs can read in order).
5. **Project.** The projector reads the event and updates the read table: balance 9,400, version 231.
6. **Query.** The next `GET /balance` reads that one row. It never touches the events.

The write is done at step 3. Steps 4 and 5 happen a few milliseconds later. That gap is the heart of "eventual consistency".

## Why events are never edited

An event is a fact. "On 3 March at 10:02, ₹3,000 left account 1001" is true forever, even if later you learn it was a mistake. You fix a mistake with a new event, as a bank does: `WithdrawalReversed { of: 231, reason: "duplicate" }`. Then the history shows both the mistake and the fix.

This gives you:
- **An audit trail for free.** Who, what, when, in order.
- **Time travel.** To see the state on 3 March, fold only the events up to that time.
- **Safe debugging.** Copy production events to a test machine and replay them through new code.
- **New views later.** A report nobody thought of in year 1 can be built in year 3 from the same events.

## Optimistic concurrency: the expected version

Two phones open account 1001 at the same moment. Both read version 230 (balance 12,400). Phone A withdraws ₹3,000. Phone B withdraws ₹10,000. Each sees enough money, because each looked at the state before the other wrote.

Without a check, both appends work and the balance becomes 12,400 - 3,000 - 10,000 = **-600**. That is a **lost update** (two writers decided from the same old state).

The fix is an **expected version**. Each append says "add this as version N+1, and I expect the stream to be at N". The events table has a unique key on `(stream_id, version)`, so the database accepts only one insert for version 231:

| Step | Phone A | Phone B |
|---|---|---|
| Read | version 230, ₹12,400 | version 230, ₹12,400 |
| Decide | Withdraw 3,000: ok | Withdraw 10,000: ok |
| Append at 231 | ✓ wins, balance 9,400 | ✗ duplicate key: conflict |
| Retry | none | reload: version 231, ₹9,400. Withdraw 10,000: **refused** (insufficient funds) |

This is **optimistic concurrency**: nobody takes a lock, you just check at the end and retry on a clash. It works well because clashes on the same account are rare. For a hot stream with many writers, retries pile up, and you may route all commands for one account to one worker (see Scaling).

## Snapshots

A **snapshot** is a saved copy of an aggregate's state at some version, kept so you don't replay the whole history.

Account 1001 has 230 events. Every command would read all 230 and fold them. If you save a snapshot at version 200 (balance ₹9,150), a command reads 1 snapshot plus the 30 events after it: 31 reads instead of 230.

- **When to snapshot.** Every N events (say 100), in a background job, or when a stream is loaded and is longer than N.
- **A snapshot is a cache.** The events stay the truth. If a snapshot is wrong or its code changed, delete it and rebuild it.
- **Do you need them?** An account with 240 events a year does not. A shop wallet with 100k events does: without snapshots every command reads 100k rows. Measure before adding them.

## Projections and read models

A **projection** is a function that turns events into rows of a read model. The **projector** runs it.

```js
// For each event, update one row of the balances table.
on MoneyDeposited  → balances[account].balance += amount
on MoneyWithdrawn  → balances[account].balance -= amount
```

Read models can be anything: a SQL table of balances, a search index of payment descriptions, a cache of "last 5 payments", a monthly report table. One event stream can feed many.

Rules for a projector:
- **Safe to repeat.** The bus delivers at least once, so an event can arrive twice. Store the version in the row and apply an event only if it is the next one (`WHERE version = new_version - 1`).
- **Remember its place.** Save the last handled offset (position in the bus) so a restart carries on, not from zero.
- **No business rules.** A projector copies facts. If it refused an event, the read side would disagree with the truth.

### Eventual consistency, and how to live with it

The read table is updated after the write. If the projector is 2 s behind, a user who withdraws and refreshes sees the **old** balance. This is **eventual consistency**: the views will agree with the events, but not at the same instant.

Ways to handle it:
- Return the new state in the command's reply, and show that.
- Return the new version (231); the client asks the query side for "balance at version ≥ 231" and waits briefly.
- Read your own writes from the write side for the one screen that needs it.
- Alert when the **lag** (newest event version minus the projector's version) grows.

## Replay: rebuilding a view

Because the events are the truth, any read model can be deleted and rebuilt: start a new projector at event 1, and let it run to the end.

Replay time, with real numbers: a bank has 5 million accounts and 20 events per account per month, so 100 million events a month and 1.2 billion a year (100 million × 12).

| Reader setup | Speed | Time for 1.2 billion events |
|---|---|---|
| 1 reader | 50k events a second | 1.2 billion ÷ 50k = 24k s ≈ **6.7 hours** |
| 8 readers (split by account) | 400k events a second | 1.2 billion ÷ 400k = 3k s ≈ **50 minutes** |

The 50k per second is an assumption for a simple projector writing in batches; measure your own. While replaying, the old view keeps serving, and you switch to the new one when it has caught up (a **blue-green** switch: build the new view beside the old, then swap).

## Changing events over time

Events are never edited, but your code changes. A `MoneyWithdrawn` event written in 2024 has no `channel` field; the 2026 code expects one.

- **Upcasting.** When reading an old event, convert it in code to the new shape (add `channel: "unknown"`). The stored event stays as it was.
- **New event types.** Prefer adding `MoneyWithdrawnV2` over changing the meaning of an old one.
- **Never reuse a name** for a different meaning.

## Privacy and deletion

Laws such as the GDPR (the European Union's data protection law) give people the right to have their personal data erased. Events can't be deleted. The usual answers:
- Keep personal data **out** of events; store a customer id in the event and the name in a normal table you can delete from.
- Or encrypt each person's data with their own key, and **delete the key** to make the events unreadable ("crypto-shredding").

## Code

### Appending with an expected version

This SQL makes the events table. The primary key on `(stream_id, version)` is what makes two writers for the same version impossible. `request_id` is unique so a retried command isn't appended twice.

```sql
CREATE TABLE events (
  stream_id  text        NOT NULL,
  version    int         NOT NULL,
  type       text        NOT NULL,
  data       jsonb       NOT NULL,
  request_id text        UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stream_id, version)
);

INSERT INTO events (stream_id, version, type, data, request_id)
VALUES ('acct-1001', 231, 'MoneyWithdrawn', '{"amount":3000}', 'req-7f3a');
```

If another writer already inserted version 231, the database raises a duplicate-key error. The service treats it as "reload and decide again".

### Decide, apply, retry

`apply` adds one event to the state. `decide` checks the rules and returns new events. `handle` loads, decides and appends, retrying up to 3 times when the version check fails.

```js
const apply = (s, e) =>
  e.type === 'MoneyDeposited' ? { balance: s.balance + e.amount, version: s.version + 1 }
  : e.type === 'MoneyWithdrawn' ? { balance: s.balance - e.amount, version: s.version + 1 }
  : s

function decide(state, cmd) {
  if (cmd.type === 'Withdraw' && state.balance < cmd.amount) throw new Error('insufficient_funds')
  return [{ type: cmd.type === 'Withdraw' ? 'MoneyWithdrawn' : 'MoneyDeposited', amount: cmd.amount }]
}

async function handle(streamId, cmd) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const snap = (await snapshots.latest(streamId)) ?? { balance: 0, version: 0 }
    const state = (await store.read(streamId, snap.version)).reduce(apply, snap)
    const fresh = decide(state, cmd)
    try {
      await store.append(streamId, state.version, fresh)
      return fresh.reduce(apply, state)
    } catch (e) {
      if (e.code !== 'VERSION_CONFLICT') throw e
    }
  }
  throw new Error('too_many_conflicts')
}
```

## How to choose

| Your situation | Use |
|---|---|
| A normal app: forms, lists, simple rules | Plain tables (CRUD). Don't add this. |
| Reads are slow or need very different shapes (search, reports) | CQRS with ordinary tables and a read copy |
| You must prove history, support undo, or answer "state at time T" (money, orders, compliance) | Event sourcing, usually with CQRS |
| Strong consistency on every read is required | Avoid CQRS read models for that screen, or read from the write side |
| Small team, tight deadline, no one has done it before | Start with an outbox and a history table; move to event sourcing later if needed |

Ask three questions before using event sourcing: Do we need the history as a feature? Can our users live with a view that is a moment late? Can the team operate projectors, replays and event versioning?

## ⚠️ Critical Mistakes

- **Using events as a message bus only.** Publishing "changed" messages from a normal table is not event sourcing. The events must be the source of truth.
- **Vague events.** `AccountUpdated { ...all fields }` hides the meaning. Use `MoneyWithdrawn`, `AddressChanged`: they say what the business did.
- **Editing or deleting events.** It breaks every replay and every audit. Add a correcting event.
- **No version check.** Two writers decide from the same old state and you lose an update (balance -600 in the example).
- **Business rules in the projector.** Rules belong in the write side. A projector that refuses events makes the view disagree with the truth.
- **Non-idempotent projectors.** The bus can deliver twice. Without the version guard, a deposit is counted twice.
- **Using Kafka alone as the event store.** Kafka has no "append only if the stream is at version N" check, and reading one account's history means scanning a partition. Use a database with a unique key, and Kafka to deliver.
- **Event sourcing everywhere.** Use it for the few aggregates that need it, not for a settings page.
- **Ignoring lag.** Nobody notices a projector that stopped until users complain. Alert on lag.
- **Putting personal data in events** with no plan to delete it.

## Interview Q&As

I searched for reports of candidates being asked about event sourcing and CQRS (PracHub, LeetCode Discuss, IGotAnOffer). I found only general study guides and aggregator pages, not first-hand reports with a company and a link I could verify, so no question below is attributed to a company. These are the questions interviewers commonly push with.

**Q: Why not just update the row and keep an audit table?**
A: An audit table is a second copy that can disagree with the row, and it is written by the same code that can forget it. With event sourcing there is one record, the events, and the state is derived from it, so history can't drift. Say this in the interview: "If history is a feature, make it the source of truth. If it isn't, an audit table is enough."

**Q: Two phones withdraw from the same account at the same moment. What happens?**
A: Both read version 230 (₹12,400). Each appends with "expected version 230". The unique key on (stream_id, version) lets only one insert become version 231. The other gets a conflict, reloads, and decides again against the new state. With 3,000 and 10,000 the second is refused: 9,400 < 10,000. Without the check the balance would be -600.

**Q: A stream has 500k events. How do you load it?**
A: Snapshots. Save the state every 100 events, in the background. A command loads the latest snapshot plus at most 100 events: about 101 reads, not 500k. The snapshot is only a cache; if it is wrong, delete it and rebuild from the events.

**Q: The read model is wrong. How do you fix it?**
A: Fix the projector's code, start a new projector at event 1, let it catch up, then switch reads to it. For 1.2 billion events at 50k a second that is about 6.7 hours with one reader, about 50 minutes with eight. You never edit the events.

**Q: A user withdraws and refreshes, and sees the old balance. Why, and what do you do?**
A: The projector is a moment behind (eventual consistency). Return the new balance and version in the command's reply, or have the query wait until the read model reaches that version. Alert when lag grows beyond a few seconds.

**Q: How do you change an event's shape after a year?**
A: Never edit stored events. Upcast on read: old `MoneyWithdrawn` events get a default `channel` in code. For a change in meaning, add a new event type.

**Q: Is event sourcing the same as CQRS?**
A: No. CQRS is separate read and write models; it works with ordinary tables. Event sourcing stores events as the truth. They pair well, because events are the natural feed for the read models.

**Q: How does this relate to the saga and outbox patterns?**
A: Event sourcing makes the event the stored fact, so there is no dual write: appending the event is the single write, and publishing follows from it. A saga can then react to those events across services.

**Q: What breaks at 10× the load?**
A: 390 events a second is easy for one database. At 10× more, shard the event store by stream id (a command only touches one stream), add parallel projectors partitioned by account, and give hot accounts one writer each to stop retry storms.

**Q: How would you test it?**
A: Given-when-then tests: given these past events, when this command arrives, then expect these new events (or this error). No database needed. Replay a copy of production events through new projector code and compare the result to the old view.

## Related topics

- [Saga Pattern and Transactional Outbox](/?topic=saga-outbox&read): reacting to events across services, and publishing events safely.
- [Kafka](/?topic=kafka&read): the log that delivers events to projectors in order.
- [Distributed Transactions](/?topic=distributed-transactions&read): why one command touches one stream.
- [Message queue](/?topic=message-queue&read): at-least-once delivery.
- [Payment System](/?topic=payment-system&read): a money system where an event trail matters.

## Sources

- Martin Fowler, [Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html) and [CQRS](https://martinfowler.com/bliki/CQRS.html).
- Microsoft Azure Architecture Center, [Event Sourcing pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/event-sourcing) and [CQRS pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/cqrs).
- Greg Young, [CQRS Documents](https://cqrs.files.wordpress.com/2010/11/cqrs_documents.pdf).
- Capacity numbers on this page are worked examples (5 million accounts, 20 events a month, 300 bytes an event, 50k events a second per reader), not measurements of a real product.

## Why This Matters

Many designs quietly depend on history: payments, orders, inventories, anything audited. Knowing event sourcing and CQRS lets you say when "save the latest value" is not enough, show how to keep two writers from clashing, and explain honestly what you give up (instant reads, simplicity). Interviewers like that you also say when **not** to use it.
