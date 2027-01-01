# Change Data Capture (CDC)

> 💡 **TL;DR**: **Change data capture (CDC)** means reading every change a database makes (each insert, update and delete) and sending it, in order, to other systems. A shop keeps its orders in **Postgres** (a popular open-source database), but its search page, its cache and its reports each keep their own copy. Without CDC, the app must update all of them, and one failed write leaves them disagreeing for ever. With CDC, the app writes only to Postgres. A **connector** (a small program, here **Debezium**) reads Postgres's own change log and publishes each change to **Kafka** (a durable log of messages), and every other system reads from there. It adds almost no load, never misses a delete, and delivers each change **at least once**, so every consumer must cope with a repeat.

## At a glance

| | Log-based CDC | Polling (`updated_at`) | Triggers |
|---|---|---|---|
| How it sees changes | Reads the database's write-ahead log | Runs `SELECT … WHERE updated_at > last` every few seconds | A database trigger copies each change into a change table |
| Sees deletes | Yes | No: the row is gone | Yes |
| Sees every in-between version | Yes | No: only the latest state | Yes |
| Extra work on the database | Almost none: the log is written anyway | A query every few seconds | One extra insert on every write |
| Delay | Milliseconds to a second | Up to the poll interval (5 s here) | Up to the poll interval of the reader |
| Needs | Database setting `wal_level = logical`, a replication slot | An indexed `updated_at` column the app keeps right | A trigger per table, and a change table |
| Main risk | A slot nobody reads keeps log and fills the disk | Silent misses | Slower writes, trigger code to maintain |

## What change data capture is

**The problem.** The shop's source of truth is the `orders` table in Postgres. But other systems need a copy: Elasticsearch (a search engine) for the "my orders" page, Redis (an in-memory cache) for fast reads, and a data warehouse (a database built for reports) for finance. When order 5001 goes from `PENDING` to `SHIPPED`, all three must hear about it.

**Without CDC**, the app updates the database and then the other three, one after another. That is the **dual-write problem**: no transaction covers four systems. If the app crashes after the database write, the search index shows `PENDING` for ever. And every new consumer means new code in the app. The [saga and outbox topic](/?topic=saga-outbox&read) shows one fix for this: write the event into an outbox table in the same transaction. CDC is the other way: let the database tell you what it did.

**With CDC**, the app writes one place. The database already keeps a record of every change, for its own crash recovery. A connector reads that record and turns each change into an **event**: a small message that says what happened. Consumers read the events at their own speed.

### What an event looks like

Here is the event for order 5001 going to `SHIPPED`, in the format Debezium uses:

```json
{
  "before": { "id": 5001, "customer_id": 77, "total": "2998.00", "status": "PENDING" },
  "after":  { "id": 5001, "customer_id": 77, "total": "2998.00", "status": "SHIPPED" },
  "source": { "connector": "postgresql", "db": "shop", "table": "orders", "lsn": 23804488, "txId": 8841 },
  "op": "u",
  "ts_ms": 1767225601000
}
```

- `before` and `after` are the row before and after the change. An insert has no `before`; a delete has no `after`.
- `op` is the operation: `c` for create, `u` for update, `d` for delete, `r` for a row read during a snapshot.
- `source.lsn` is the **log sequence number (LSN)**: the position of this change in the database's log. It only ever goes up, so it orders changes. 23804488 is `0/16B3A48` in hex, the way Postgres prints it.
- `ts_ms` is the time of the change in milliseconds since 1 January 1970 (1767225601000 is 00:00:01 UTC on 1 January 2026).

## Replication slots and the LSN

**The write-ahead log (WAL)** is a file that Postgres appends to before it changes any table page. If the server crashes, Postgres replays the log to repair itself. It records every change, so it is also a perfect feed for CDC, at no extra cost. [Database replication](/?topic=database-replication&read) uses the same log to feed followers.

To read it as rows, not bytes, Postgres needs `wal_level = logical` (a restart is needed). Then the connector asks for **logical decoding**: Postgres turns each log record into "table `orders`, row 5001, status changed".

A **replication slot** is a bookmark the database keeps for one reader. It records the last LSN that the reader confirmed. Postgres will not delete any log after that point, however old, because the reader may still need it. This is what makes CDC safe: if the connector is down, nothing is lost. It is also its biggest danger (see "What it costs").

```sql
-- What this does: turn on logical decoding, make updates and deletes carry the old row,
-- say which tables to publish, and create the connector's bookmark.
ALTER SYSTEM SET wal_level = 'logical';
ALTER TABLE orders REPLICA IDENTITY FULL;
CREATE PUBLICATION shop_pub FOR TABLE orders;
SELECT pg_create_logical_replication_slot('shop_slot', 'pgoutput');
```

`REPLICA IDENTITY FULL` makes Postgres write the whole old row into each update and delete record. Without it, `before` holds only the primary key (or nothing). It costs more log per change. `pgoutput` is Postgres's built-in decoding format. A **publication** is the list of tables whose changes may be sent.

## Follow one change all the way

Order 5001 is shipped. The simulator runs this, and the failures below. The numbers are real: LSN `0/16B3A48`, key 5001.

| # | What happens | Where the order's change is |
|---|---|---|
| 1 | The app runs `UPDATE orders SET status = 'SHIPPED' WHERE id = 5001` and commits | Postgres table |
| 2 | Postgres appended the change to the WAL at LSN `0/16B3A48` before touching the table | WAL |
| 3 | The connector reads it through the slot and builds the event above | Connector memory |
| 4 | It checks the event's shape with the Schema Registry, publishes to topic `shop.public.orders` with key `5001`, and waits for Kafka's acknowledgement (`acks=all`: every in-sync copy has it) | Kafka |
| 5 | Only now does it tell Postgres "confirmed up to `0/16B3A48`", so Postgres may delete the older log | Slot |
| 6 | The Search Indexer writes the document with version 23804488; the Cache Invalidator deletes `order:5001`; the Warehouse Loader merges a row for `(5001, 23804488)` | Search, cache, warehouse |

**Key = row id.** Kafka splits a topic into **partitions**, and keeps order only inside a partition. Using the order id as the message key sends every change to order 5001 to the same partition, so consumers see `PENDING → SHIPPED → DELIVERED` in that order. Changes to different orders can arrive in any relative order.

**Why confirm after the acknowledgement (step 5).** If the connector confirmed first and crashed before publishing, the change would be lost. If it publishes first and crashes before confirming, it restarts at the old position and publishes again: a duplicate, not a loss. CDC picks the duplicate. That is **at-least-once delivery**.

## Log, polling or triggers

**Polling** needs no special database setting: every 5 seconds, `SELECT * FROM orders WHERE updated_at > :last`. It is the easy first try, and it fails in three ways:
- **Deletes are invisible.** A deleted row is not in the result. The search index still lists order 5001 and the cache still serves it.
- **In-between versions are lost.** If the order is `SHIPPED` at 00:00:01 and `DELIVERED` at 00:00:03, one poll at 00:00:05 sees only `DELIVERED`. `SHIPPED` never reaches anyone.
- **It needs a trustworthy `updated_at`.** A bulk `UPDATE` run by hand that forgets to set it is never seen.

**Triggers** put a small function in the database that, on every insert, update and delete, writes a row to an `order_changes` table in the same transaction. It sees everything, in order. The price is paid on every write: two inserts instead of one. At 2k changes a second that is 2k extra rows a second, or 172.8 million rows a day (2,000 × 86,400) to read and then delete.

**Log-based** CDC reads what Postgres writes anyway. It sees deletes and every version, adds no extra write, and the delay is milliseconds. It needs a connector, Kafka and the setup above.

## Starting with data that already exists: the snapshot

The log only holds recent changes, and old log is deleted. So a new connector can't learn the 12 million orders that already exist from the log. It first takes a **snapshot**: it records the current LSN, then reads every row of the table and sends each as an event with `op = r`. At 50k rows a second, 12 million rows take 240 s (4 minutes). When the snapshot ends, it streams from the LSN it recorded at the start. Changes made during the copy are in the log after that LSN, so none are missed.

A snapshot is also the recovery if the slot is lost or the saved position is older than the oldest log. Consumers must then rebuild their copy, because changes made while no slot existed are gone as events. A deleted order, for example, would stay in the search index.

## Duplicates: make every consumer idempotent

Events are delivered at least once, and can arrive late. An **idempotent** consumer gives the same result however many times it sees the same event. Each of our three consumers does it differently:

| Consumer | How it copes with a repeat |
|---|---|
| Search Indexer | Writes with `version = LSN` (`version_type=external`). Elasticsearch refuses a write whose version is not higher than the stored one, so a repeat or an old event is ignored |
| Cache Invalidator | Deletes the key. Deleting an absent key does nothing, so a repeat is harmless |
| Warehouse Loader | `MERGE` on `(order_id, lsn)`: a second event with the same pair matches the first and changes nothing |

If the warehouse just appended rows, one repeat of an order of ₹2,998 would make revenue ₹5,996 (2 × ₹2,998). Try it in the simulator: pick "Connector crashes after publishing" and "Plain append". The same idea guards payments in [Payment idempotency](/?topic=payment-idempotency&read).

## What it costs and where it stops

- **A slot nobody reads fills the disk.** The slot keeps all log after its position. At 2k changes a second × 750 bytes of log a change = 1.5 MB a second, a 2-hour outage (7,200 s) keeps 10.8 GB. A forgotten slot keeps log for ever, and when the disk fills Postgres stops accepting writes. Set `max_slot_wal_keep_size` (the most log a slot may hold; past it, the slot is dropped) and alert on slot lag.
- **At-least-once, not exactly-once.** Plan for repeats. Kafka's own "exactly once" covers Kafka to Kafka, not your search index.
- **Order only per key.** Changes to one row stay in order; changes across rows do not. A consumer that joins two tables must tolerate either arriving first.
- **Schema changes.** Adding a column changes every later event. A **Schema Registry** stores each version of the event shape and rejects incompatible changes (for example, removing a field old consumers need).
- **Big transactions.** Events appear at commit, so a transaction that changes 1 million rows makes one large burst.
- **Failover.** A slot lives on the primary. After promoting a follower, the connector may need a new slot and a snapshot.
- **Kafka storage.** 2k events a second × 500 bytes = 1 MB a second = 86.4 GB a day; 7 days is 604.8 GB, and about 1.8 TB with 3 copies.
- **Not a business event.** A CDC event says "the row changed", not "the order was shipped because the courier scanned it". If consumers need intent, publish domain events (see the [outbox pattern](/?topic=saga-outbox&read)). Debezium can also read an outbox table, giving both.

## How to choose

- **Need search, cache and warehouse in sync with one database?** Log-based CDC. It is the standard answer.
- **A small, low-stakes feed, and deletes don't matter?** Polling can do, with a trusted `updated_at` and a note that deletes need soft deletes (`deleted_at`).
- **Can't change database settings (a managed database that blocks logical replication)?** Triggers, if the write load allows doubling.
- **Only need to tell one other service "an order was created"?** An outbox table, read by CDC or a poller.
- **Need exact history for audits?** Keep events in Kafka or the warehouse with the LSN, and see [Event sourcing and CQRS](/?topic=event-sourcing-cqrs&read) if the events should be the source of truth.
- **Only need a copy of the database for reads?** [Database replication](/?topic=database-replication&read), not CDC.

## ⚠️ Critical Mistakes

- **Forgetting about the slot.** A connector that was switched off weeks ago still has a slot, and its log fills the disk. Drop unused slots; alert on `retained` size.
- **Polling and calling it CDC.** It silently drops deletes and in-between versions. Say so, or use the log.
- **Saving the position before publishing.** A crash then loses events. Confirm after the broker's acknowledgement.
- **Appending in the warehouse.** One repeat double-counts revenue. Merge by `(id, LSN)`.
- **Keying events by something other than the row id.** One order's changes land in different partitions and arrive out of order.
- **No `REPLICA IDENTITY FULL` when consumers need `before`.** The old row is missing, so "status changed from X" can't be computed.
- **Rebuilding nothing after a lost slot.** The search index keeps deleted orders. After a new snapshot, rebuild every consumer.
- **Letting a schema change break consumers.** Use the registry with a compatibility rule.

## Interview Q&As

I searched PracHub, LeetCode Discuss and Glassdoor-based guides for CDC questions with a named company. The only candidate report I found, a PracHub page about a relational-to-NoSQL migration pipeline built from a snapshot plus CDC, could not be opened from here to check it, so no company is attached to any question below.

### Follow-ups interviewers push with

**Q: Why not have the app write to the database and to Kafka?**

A: Two writes to two systems can't be one transaction. If the app crashes between them, or Kafka is down, the two disagree for ever. With CDC the database commit is the single source of truth, and the event stream is derived from its log, so it can't disagree. It also means a new consumer needs no change to the app.

**Q: Log-based CDC or polling: what does each miss?**

A: Polling misses deletes (the row is gone), misses in-between versions (two updates inside one 5 s window become one) and trusts an `updated_at` that bulk updates can skip. It also adds a query every few seconds and a delay of up to the interval (2.5 s on average). Log-based sees every committed change in order, adds no extra write and has a delay of milliseconds. It costs a connector, Kafka and a database setting.

**Q: A consumer gets the same event twice. What happens?**

A: Nothing bad, if it is idempotent. The search indexer writes with `version = LSN`, so the second write is refused. The cache invalidator deletes a key that is already gone. The warehouse merges on `(order_id, lsn)`. A plain append would double-count: ₹2,998 becomes ₹5,996. Say: "I assume at-least-once delivery and make each sink idempotent."

**Q: How do you start CDC on a table that already holds 12 million rows?**

A: Take a snapshot. Record the current LSN, copy every row as a read event, then stream from the recorded LSN. At 50k rows a second, 12 million rows take 240 s. Changes during the copy are in the log after the recorded LSN, so none are lost, and the sinks apply them with their version checks, so a row seen in both the snapshot and the log is harmless.

**Q: The connector is down for 2 hours. What happens to the database?**

A: Nothing is lost, because the slot keeps the log. But the log piles up: 1.5 MB a second × 7,200 s = 10.8 GB. If the outage lasts long enough to fill the disk, Postgres stops. So set `max_slot_wal_keep_size`, alert on slot lag, and have a runbook that drops the slot and re-snapshots if it is cheaper than keeping the log.

**Q: How do you keep the cache from serving a deleted order?**

A: The delete is a CDC event (`op = d`). The cache invalidator deletes `order:5001` when it arrives. It is idempotent, and it is fixed in about a second instead of waiting for a TTL (time to live: the seconds after which a cached value expires). Keep a short TTL as well, as a safety net if an event is ever lost.

**Q: How would you test a CDC pipeline?**

A: Insert, update and delete a row and check each sink. Kill the connector after it publishes and before it saves its position, and check no sink double-counts. Stop it for an hour and check it catches up. Drop the slot on a test database and check the snapshot-and-rebuild path. Compare row counts and a checksum between the source and each sink on a schedule.

**Q: What breaks at 10× the load?**

A: At 20k changes a second the log is 15 MB a second and the topic is 10 MB a second, so a single connector task, which is single-threaded per database, becomes the limit. Options: shard the database, split tables across connectors with separate slots, and use more partitions so consumers scale. Watch slot lag, connector lag and consumer lag.

## Related topics

- [Saga and outbox](/?topic=saga-outbox&read): the outbox table, which CDC can read instead of polling.
- [Kafka](/?topic=kafka&read): partitions, keys and acknowledgements.
- [Database replication](/?topic=database-replication&read): the same log, feeding followers.
- [Distributed cache](/?topic=distributed-cache&read): why invalidating on change beats waiting for a timer.
- [Event sourcing and CQRS](/?topic=event-sourcing-cqrs&read): when events, not rows, are the truth.

## Sources

- Debezium documentation: [PostgreSQL connector](https://debezium.io/documentation/reference/stable/connectors/postgresql.html)
- PostgreSQL documentation: [Logical decoding](https://www.postgresql.org/docs/current/logicaldecoding.html) and [Replication slots](https://www.postgresql.org/docs/current/warm-standby.html#STREAMING-REPLICATION-SLOTS)
- PostgreSQL documentation: [max_slot_wal_keep_size](https://www.postgresql.org/docs/current/runtime-config-replication.html#GUC-MAX-SLOT-WAL-KEEP-SIZE)
- Martin Kleppmann, [Designing Data-Intensive Applications](https://dataintensive.net/), chapter 11: "Databases and streams"
- Elasticsearch documentation: [Versioning with external version types](https://www.elastic.co/guide/en/elasticsearch/reference/current/docs-index_.html#index-versioning)

## Why This Matters

Almost every company that grows past one database ends up with a search index, a cache and a warehouse that must follow it. Teams that update each by hand get quiet drift: a deleted product still in search, a report that doesn't match the database. "How do you keep these in sync?" is a common senior question, and the strong answer is CDC from the log, with a clear view of what can go wrong: a slot that fills the disk, a lost position, repeats and out-of-order events. Knowing that polling can't see a delete, and that every consumer must be idempotent, shows you have run one of these in production.
