# Locking: Mutex, Database & Redis

> 💡 **TL;DR**: When two requests read "seat 14A is free" and both then write "booked", the seat is sold twice. This is a **race condition**, and a **lock** stops it by letting only one of them through at a time. Where the lock lives decides what it protects. A **mutex** is a lock in memory inside one program: fast, but it only protects that one process, so with two servers it protects nothing. A **database lock** lives next to the data, so every server must respect it, and it's released if a server dies. A **Redis lock** is a shared lock for work the database can't see, but it can expire while its holder is paused, so writes need a **fencing token**. The rule: if the data is in memory, use a mutex; if it's in the database, let the database lock it.

## At a glance

| Lock | Where it lives | Protects | Survives a server crash? | Typical cost |
|---|---|---|---|---|
| Mutex | Memory of one process | Data shared inside that one process | It vanishes with the process | Tens of nanoseconds when free |
| Row lock (`SELECT … FOR UPDATE`) | The database | One row, for every server | Released when the transaction ends | A database round trip; others wait |
| Version check (optimistic) | A column in the row | One row; nobody waits | Nothing to release | The loser retries |
| Atomic update (`UPDATE … WHERE status = 'free'`) | One SQL statement | The rule in the `WHERE` clause | Nothing to release | One statement |
| Redis lock (`SET NX PX`) | Redis, shared by all servers | Any work, even outside the database | Released when its time limit runs out | A Redis round trip |
| Fencing token | A number checked by the database | Stops a stale lock holder writing | Yes | One extra condition |

## What a race condition is

A **race condition** is a bug where the result depends on which of two things happens first. The classic shape is **check-then-act**: read something, decide, then write.

```javascript
const seat = await db.query('SELECT status FROM seats WHERE id = $1', [9041])
if (seat.rows[0].status === 'free') {
  await db.query("UPDATE seats SET status = 'booked', user_id = $1 WHERE id = $2", [userId, 9041])
}
```

Asha and Ben tap Book on seat 14A within 3 ms. Both `SELECT`s run before either `UPDATE`, so both see `free`, both write `booked`, and the second write silently replaces the first. Each of them gets a confirmation for the same seat. That's a **lost update**.

The gap between the check and the write is where the race lives. A **lock** closes it: only one request may be inside that gap at a time.

## Mutex: a lock inside one program

A **mutex** (short for **mutual exclusion**) is a lock in a program's memory. Code calls `lock()` before the critical part and `unlock()` after. A second caller that arrives while it's locked waits until it's unlocked. The part between them is the **critical section**: code only one caller may run at a time.

Every language has one: `synchronized` and `ReentrantLock` in Java, `sync.Mutex` in Go, `threading.Lock` in Python.

### Does Node.js need one?

Node.js runs your JavaScript on **one thread** (one line of execution), so two pieces of your code never run at exactly the same instant. But every `await` hands control back to the **event loop** (Node's scheduler, which runs whatever is ready next). So on one Node server, two requests can still interleave:

| Time | Request A (Asha) | Request B (Ben) |
|---|---|---|
| 1 ms | `SELECT` → `free`, then waits at `await` | |
| 2 ms | | `SELECT` → `free`, then waits at `await` |
| 4 ms | `UPDATE` → booked for Asha | |
| 5 ms | | `UPDATE` → booked for Ben, replacing Asha |

So even one Node server can double-book. A mutex fixes it on that one server. This code uses the `async-mutex` package, whose `runExclusive` runs a function only when no one else holds the lock:

```javascript
import { Mutex } from 'async-mutex'

const seatLock = new Mutex() // lives in this process's memory

export async function book(seatId, userId) {
  return seatLock.runExclusive(async () => {
    const seat = await db.query('SELECT status FROM seats WHERE id = $1', [seatId])
    if (seat.rows[0].status !== 'free') return { ok: false }
    await db.query("UPDATE seats SET status = 'booked', user_id = $1 WHERE id = $2", [userId, seatId])
    return { ok: true }
  })
}
```

Request B now waits until A's whole check-and-write has finished, then reads `booked` and gets "sold out".

### Where a mutex stops working: two servers

Put two copies of that server behind a load balancer. Asha's request goes to API Server 1 and Ben's to API Server 2. Each server has **its own** `seatLock` in its own memory, and neither knows about the other's:

| Time | API Server 1 (its own mutex) | API Server 2 (its own mutex) |
|---|---|---|
| 1 ms | Locks *its* mutex: granted, nobody else on this server | |
| 3 ms | | Locks *its* mutex: also granted |
| 4 ms | `SELECT` → `free` | |
| 5 ms | | `SELECT` → `free` |
| 6 ms | `UPDATE` → booked for Asha | |
| 8 ms | | `UPDATE` → booked for Ben |

Both mutexes worked perfectly, and the seat was still sold twice. A mutex protects memory inside one process. The seat lives in a database that every server shares, so the lock has to be one that every server shares too.

It also fails silently: on your laptop, with one server, every test passes. The bug appears only in production, with two or more servers and real traffic.

### When a mutex is the right tool

Use a mutex for data that lives **only in that process's memory**:

- An in-memory cache: stop 50 requests that miss the cache at once from all loading the same thing (load once, the rest wait and reuse it).
- A counter or a buffer that batches writes before flushing them.
- A pool of connections, or a file only this process writes.
- In Java or Go, any object shared between threads.

If the data is in a database, or anything another server can also change, a mutex is the wrong tool.

## Database locks: let the data guard itself

The database sits in the middle of every server, so a lock there is respected by all of them. It's also released automatically if a server crashes, because the database ends that server's transaction (a **transaction** is a group of statements that succeed or fail together).

### Row lock: `SELECT … FOR UPDATE` (pessimistic)

**Pessimistic** locking means: assume a conflict will happen, so lock first. `FOR UPDATE` takes an **exclusive row lock**: until this transaction ends, no one else can lock or change that row, and they wait.

```sql
BEGIN;
SELECT status FROM seats WHERE id = 9041 FOR UPDATE;  -- Ben's server waits here
UPDATE seats SET status = 'booked', user_id = 1201 WHERE id = 9041;
COMMIT;                                               -- now Ben's SELECT runs, and sees 'booked'
```

Use it when the logic has several steps between the check and the write. Keep the lock short: lock late, commit early, and never call another service (payments, email) while holding it.

`NOWAIT` makes the second caller fail at once instead of waiting; `SKIP LOCKED` makes it skip locked rows, which lets job workers each take a different job.

### Version check (optimistic)

**Optimistic** locking means: assume conflicts are rare, so don't lock; just check nothing changed before writing. Each row has a `version` number:

```sql
UPDATE seats SET status = 'booked', user_id = 1201, version = 8
WHERE id = 9041 AND version = 7;   -- 1 row: you won; 0 rows: someone changed it, retry
```

Nobody waits, but the loser must read again and retry. Good for profile or document edits, poor for a seat that 40 people want at once.

### Atomic update: no gap at all

Best of all, put the check inside the write, so there's no gap to race in:

```sql
UPDATE seats SET status = 'booked', user_id = 1201
WHERE id = 9041 AND status = 'free';   -- 1 row: booked; 0 rows: already gone
```

The database runs this one statement as a unit. Use it whenever the rule fits in one `WHERE` clause. A **unique index** (`UNIQUE`: no two rows may have the same value) on `bookings (show_id, seat_no)` is the same idea as a last safety net: a second booking of the same seat fails to insert.

### Lock modes, briefly

A **shared** lock (`FOR SHARE`) lets many lockers in but no writer. An **exclusive** lock (`FOR UPDATE`) allows one holder only. Databases also put **intent** marks on the table ("I hold row locks inside"), so a request to lock the whole table can check one mark instead of every row.

### The four row-lock levels in Postgres

Postgres splits "shared" and "exclusive" more finely, into four levels. The split is about the row's **key**: the columns in a unique index that a **foreign key** (a column in another table that must point at an existing row here, like `bookings.user_id` pointing at `users.id`) can refer to. Usually that is just `id`.

| Lock level | What it promises | Who takes it, usually |
|---|---|---|
| `FOR KEY SHARE` (weakest) | "Don't delete this row or change its key while I use it" | Postgres itself, when a foreign key is checked |
| `FOR SHARE` | "Nobody may change this row at all" | You, when you write `FOR SHARE` |
| `FOR NO KEY UPDATE` | "I'm changing this row, but not its key" | Every plain `UPDATE` that leaves key columns alone |
| `FOR UPDATE` (strongest) | "I'm changing or deleting this row, key included" | `DELETE`, an `UPDATE` of a key column, or you writing `FOR UPDATE` |

Which levels make each other wait. Read it as: one transaction holds the row (the row label), and a second one asks for a lock (the column label). ✓ means both run at once; ✗ means the second one waits.

| Held ↓ / Asked for → | `KEY SHARE` | `SHARE` | `NO KEY UPDATE` | `UPDATE` |
|---|---|---|---|---|
| `KEY SHARE` | ✓ | ✓ | ✓ | ✗ |
| `SHARE` | ✓ | ✓ | ✗ | ✗ |
| `NO KEY UPDATE` | ✓ | ✗ | ✗ | ✗ |
| `UPDATE` | ✗ | ✗ | ✗ | ✗ |

**Why two kinds of update lock?** Follow user 1201 (Asha). Her booking is inserted while, at the same moment, she changes her phone number in another tab:

```sql
-- Transaction A: book a seat. The foreign key on bookings.user_id makes
-- Postgres check that user 1201 exists, taking FOR KEY SHARE on that users row.
INSERT INTO bookings (show_id, seat_no, user_id) VALUES (311, '14A', 1201);

-- Transaction B, same moment: a plain UPDATE that doesn't touch users.id
-- takes FOR NO KEY UPDATE on the same users row.
UPDATE users SET phone = '+91 98450 12345' WHERE id = 1201;
```

`KEY SHARE` and `NO KEY UPDATE` don't conflict (row 1, column 3 of the table), so neither waits. The insert only needs user 1201 to keep existing, and a phone change doesn't threaten that. If instead someone ran `DELETE FROM users WHERE id = 1201`, the delete takes `FOR UPDATE`, which conflicts with `KEY SHARE`, so it waits until the booking commits (and then fails, or cascades, because a booking now points at the user).

Before Postgres 9.3 (2013), the foreign-key check took `FOR SHARE` and every update took `FOR UPDATE`. Then every new booking waited for any edit to its user's row. On a busy parent row (one popular show, one big customer), that turned into a queue, and was a common source of deadlocks.

Three things to remember:

- **A plain `SELECT` takes no row lock** in Postgres. It reads a snapshot (Postgres keeps old row versions for readers), so even `FOR UPDATE` never blocks ordinary reads. It blocks only other locks and writes.
- **In your own code you'll write `FOR UPDATE`** (read, then change) **and sometimes `FOR SHARE`** (make sure a row doesn't change while you use it). `FOR NO KEY UPDATE` is worth writing when you read-then-update a parent row that busy child inserts point at; `FOR KEY SHARE` you'll rarely write yourself.
- **MySQL's InnoDB has only two row levels**, shared and exclusive, so there a foreign-key check (shared) and an update (exclusive) on the same parent row do wait for each other.

## Table locks in Postgres: locking the whole table

A **table lock** guards a whole table, not one row. You rarely ask for one yourself, but **every statement takes one**: even a plain `SELECT` locks the table it reads, in a mild mode. These locks are why a schema change can freeze an app that never wrote `LOCK` anywhere.

### What a table lock is for

Row locks protect the *data*. Table locks protect the table's *shape* and its life: nobody may drop `orders` while you read it, and nobody may add a column while 50 updates are halfway through. Each statement asks for the mildest mode that keeps it safe. Like row locks, a table lock is held **until the transaction ends** (commit or rollback). There is no "unlock" statement.

### The eight modes

From mildest to strongest. The names are old and confusing (`ROW EXCLUSIVE` is a *table* lock), so learn them by the command that takes them, not by the name.

| Mode | Taken automatically by | Means |
|---|---|---|
| `ACCESS SHARE` | `SELECT` | "I'm reading; don't drop or rebuild the table" |
| `ROW SHARE` | `SELECT … FOR UPDATE / FOR NO KEY UPDATE / FOR SHARE / FOR KEY SHARE` | "I'm locking some rows inside" |
| `ROW EXCLUSIVE` | `INSERT`, `UPDATE`, `DELETE`, `MERGE` | "I'm changing some rows inside" |
| `SHARE UPDATE EXCLUSIVE` | `VACUUM` (not `FULL`), `ANALYZE`, `CREATE INDEX CONCURRENTLY`, `REINDEX CONCURRENTLY`, `CREATE STATISTICS`, `COMMENT ON`, some `ALTER TABLE` forms (such as `VALIDATE CONSTRAINT`) | "I'm doing maintenance; writes may go on, but no second maintenance job" |
| `SHARE` | `CREATE INDEX` (without `CONCURRENTLY`) | "The data must not change while I read all of it" |
| `SHARE ROW EXCLUSIVE` | `CREATE TRIGGER`, some `ALTER TABLE` forms (such as adding a foreign key) | Like `SHARE`, but only one holder at a time |
| `EXCLUSIVE` | `REFRESH MATERIALIZED VIEW CONCURRENTLY` | "Only plain reads may continue" |
| `ACCESS EXCLUSIVE` | `DROP TABLE`, `TRUNCATE`, `REINDEX`, `CLUSTER`, `VACUUM FULL`, `REFRESH MATERIALIZED VIEW`, most `ALTER TABLE` forms, and `LOCK TABLE` with no mode | "Nobody else touches this table at all, not even `SELECT`" |

`ROW SHARE` and `ROW EXCLUSIVE` are the **intent** marks from "Lock modes, briefly": they say "I hold or change rows inside", so a statement that needs the whole table can see that with one check.

### Which modes wait for which

Read a row as "one transaction holds this", and a column as "another asks for this". ✗ means the second one waits.

| Held ↓ / Asked for → | `ACCESS SHARE` | `ROW SHARE` | `ROW EXCL.` | `SHARE UPD. EXCL.` | `SHARE` | `SHARE ROW EXCL.` | `EXCL.` | `ACCESS EXCL.` |
|---|---|---|---|---|---|---|---|---|
| `ACCESS SHARE` (`SELECT`) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ |
| `ROW SHARE` (`FOR UPDATE`) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ |
| `ROW EXCL.` (`UPDATE`) | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| `SHARE UPD. EXCL.` (`VACUUM`) | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| `SHARE` (`CREATE INDEX`) | ✓ | ✓ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| `SHARE ROW EXCL.` (`CREATE TRIGGER`) | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| `EXCL.` (`REFRESH … CONCURRENTLY`) | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| `ACCESS EXCL.` (`ALTER TABLE`) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |

(`EXCL.` is short for `EXCLUSIVE`, `UPD.` for `UPDATE`.) Three lines are worth remembering:

- **Reads and writes never block each other at the table level.** `SELECT`, `INSERT`, `UPDATE` and `DELETE` all run together; only their *rows* can clash.
- **A plain `CREATE INDEX` blocks every write** for as long as it builds (`SHARE` against `ROW EXCLUSIVE`). On a big table that can be minutes. `CREATE INDEX CONCURRENTLY` lets writes go on.
- **`ACCESS EXCLUSIVE` blocks everything, even a plain `SELECT`.** Most `ALTER TABLE` statements take it.

### The migration trap: one waiting `ALTER` freezes the table

Follow one deploy on a booking app. `orders` gets 500 queries a second, and the app's **connection pool** (the fixed set of database connections the app shares) holds 100.

| Time | What happens | Table lock |
|---|---|---|
| 0 s | A slow report starts: `SELECT … FROM orders`, which takes 120 s | Report holds `ACCESS SHARE` |
| 5 s | The deploy runs `ALTER TABLE orders ADD COLUMN coupon text` | Asks for `ACCESS EXCLUSIVE`: **waits** for the report |
| 5 s + | Every new query on `orders`, even a `SELECT`, asks for its mild lock | **Waits behind the `ALTER`**: Postgres serves lock requests in order, so new ones can't jump ahead of it |
| 5.2 s | 100 connections ÷ 500 queries a second = 0.2 s: the pool is full | The app stops answering |
| 120 s | The report ends; the `ALTER` runs (milliseconds), then the queue drains | The app wakes up after about 115 s down |

The `ALTER` itself takes milliseconds. Adding a column with no default, or with a constant default, doesn't rewrite the table (since Postgres 11). The outage came from *waiting* for the lock, not from holding it.

The fix is to give up quickly and try again, so the queue never builds:

```sql
SET lock_timeout = '3s';       -- wait at most 3 s for any lock, then fail
ALTER TABLE orders ADD COLUMN coupon text;
-- fails with "canceling statement due to lock timeout"? Wait a little, run it again.
```

`lock_timeout` limits how long a statement *waits* for a lock. With 3 s, the worst case is a 3 s slow patch instead of a 115 s outage. Migration tools retry for you. `statement_timeout` is a different setting: it limits how long a statement *runs*.

### Safe ways to change a busy table

| Change | Risky way, and its lock | Safer way |
|---|---|---|
| Add an index | `CREATE INDEX` (`SHARE`: blocks writes until built) | `CREATE INDEX CONCURRENTLY` (`SHARE UPDATE EXCLUSIVE`: writes go on). Slower; can't run inside a transaction; if it fails it leaves an invalid index to drop |
| Add a column | With a volatile default such as `random()`, the table is rewritten under `ACCESS EXCLUSIVE` | No default or a constant default: a quick change; still use `lock_timeout` |
| Add a `NOT NULL` or `CHECK` rule | `ADD CONSTRAINT` checks every row while holding `ACCESS EXCLUSIVE` | `ADD CONSTRAINT … NOT VALID` (quick, applies to new rows), then `VALIDATE CONSTRAINT` later (checks old rows under `SHARE UPDATE EXCLUSIVE`, so writes go on) |
| Add a foreign key | Checks every row while holding `SHARE ROW EXCLUSIVE` on both tables (blocks their writes) | `ADD FOREIGN KEY … NOT VALID`, then `VALIDATE CONSTRAINT` |
| Change a column's type | `ALTER COLUMN TYPE` usually rewrites the table under `ACCESS EXCLUSIVE` | Add a new column, fill it in small batches, switch the code, drop the old one |
| Rebuild a bloated table | `VACUUM FULL` (`ACCESS EXCLUSIVE` the whole time) | Plain `VACUUM`, or an online tool such as pg_repack |

### Taking a table lock yourself: `LOCK TABLE`

You can ask for any mode by hand, inside a transaction:

```sql
BEGIN;
LOCK TABLE seat_prices IN SHARE ROW EXCLUSIVE MODE;  -- only one repricing job; no writes meanwhile
UPDATE seat_prices SET price = price * 1.1 WHERE show_id = 311;
COMMIT;                                               -- the lock is released here
```

`LOCK TABLE seat_prices` with no mode takes `ACCESS EXCLUSIVE`, which blocks even reads, so always name the mode. `NOWAIT` fails at once instead of waiting. You'll rarely need this: row locks, an atomic update or an advisory lock are almost always better.

### Advisory locks: a lock on any number you choose

An **advisory lock** is a lock on a number your app picks, not on a row or a table. Postgres only keeps track of who holds which number. Your code decides what it means. It is "advisory" because nothing forces anyone to take it. It's the database's answer to the Redis lock below, with no extra system to run.

```sql
-- Only one server runs tonight's payout job. 42 is the number the app chose for it.
SELECT pg_try_advisory_xact_lock(42);   -- true: you have it; false: someone else does, skip
```

- `pg_advisory_xact_lock(n)` waits for the lock and frees it when the transaction ends. `pg_try_advisory_xact_lock(n)` doesn't wait: it returns true or false.
- `pg_advisory_lock(n)` is a **session** lock: it lasts until you call `pg_advisory_unlock(n)` or the connection closes, even across transactions. Through a connection pooler such as PgBouncer in transaction mode, the next request may get a different connection, so use the `_xact` versions there.
- If the server holding it crashes, its connection closes and the lock is freed: no TTL (time to live: an expiry time) to guess, and no paused-holder window like Redis has. The work must still use the same database for that to protect it.

### Seeing who blocks whom

When something hangs, ask Postgres:

```sql
SELECT pid, pg_blocking_pids(pid) AS blocked_by, wait_event_type, state, left(query, 60) AS query
FROM pg_stat_activity
WHERE cardinality(pg_blocking_pids(pid)) > 0;
```

`pid` is the process id: one per connection. `pg_blocking_pids(pid)` lists the processes it waits for. `pg_stat_activity` shows every connection's current query, and `pg_locks` lists every lock held or wanted. Find the first process in the chain (often an idle transaction someone left open) and end it with `SELECT pg_terminate_backend(<pid>)`.

### Other databases

- **Postgres never turns row locks into a table lock.** Row locks live in the rows themselves, so locking 1 million rows doesn't grow into a table lock.
- **SQL Server does escalate.** When one statement holds about 5k locks on one table, it may swap them for one table lock, which suddenly blocks everyone else.
- **MySQL** has `LOCK TABLES t READ / WRITE`, and a **metadata lock** on every table a transaction touches. An `ALTER TABLE` waiting for a metadata lock causes the same queue as the Postgres migration trap. MySQL's `lock_wait_timeout` is the fix there.

## Redis locks: for work the database can't see

Sometimes the thing to protect isn't one row: sending a batch of emails, calling a payment provider, running a nightly job on only one of 10 servers. Then you need a lock all servers share that isn't tied to a database row. A common choice is Redis:

```text
SET lock:seat:311:14A srv1-7f3a NX PX 10000
```

- `NX`: set it only if it doesn't exist. The first server gets `OK`; the others get nothing and must retry or give up.
- `PX 10000`: the key deletes itself after 10k milliseconds (10 seconds). This is its **TTL (time to live)**, so a crashed holder can't keep the lock for ever.
- `srv1-7f3a`: a random value only this holder knows. To release, delete the key only if it still holds *your* value (in one Lua script, which Redis runs as a single step), so you never delete someone else's lock.

## The paused holder, and fencing tokens

A TTL creates a new danger. Follow the topic's worst case, with a 10 s TTL:

| Time | What happens | Result |
|---|---|---|
| 0 s | API Server 1 gets the Redis lock for Asha | Lock until 10 s |
| 0.001 s | It reads seat 14A: free | |
| 0.002 s | It freezes in a 12 s **garbage-collection (GC) pause**: the runtime stops the program to clean up memory | Still believes it holds the lock |
| 10 s | The lock's TTL runs out; Redis deletes it | No one holds it |
| 10.5 s | Ben taps again; API Server 2 gets the lock and books 14A | Ben has the seat |
| 12 s | API Server 1 wakes up and writes "booked for Asha" | **Double booking** |

The lock did exactly what it promised; it just expired while its holder wasn't looking. No TTL is "long enough" to rule this out, because pauses, slow networks and clock jumps have no upper limit.

The fix is a **fencing token**: a number that goes up every time the lock is granted. The holder sends it with the write, and the database refuses writes from an older token:

```sql
UPDATE seats SET status = 'booked', user_id = 1201, fence = 41
WHERE id = 9041 AND fence < 41;
```

API Server 1 got token 41; API Server 2 later got 42 and wrote `fence = 42`. When Server 1 wakes up with 41, `fence < 41` matches nothing, so its stale write changes 0 rows and Asha is told the seat is gone. The lock made conflicts rare; the token made the stale write harmless.

## Deadlocks

A **deadlock** is two transactions each waiting for a lock the other holds, so neither can ever continue. A locks seat 1 then wants seat 2; B locks seat 2 then wants seat 1. Databases detect this and cancel one: InnoDB (MySQL's storage engine) at once, Postgres after `deadlock_timeout`, 1 s by default. Prevent it by always locking rows in the same order (by id), and retry the cancelled one.

## The numbers, worked out

From the topic's example, a big ticket release:

- **Load**: 200k buyers in the first 60 seconds → 200k ÷ 60 ≈ **3,333 attempts a second**.
- **Per seat**: 5k seats → 200k ÷ 5k = **40 attempts per seat** on average.
- **One row lock**: if `FOR UPDATE` is held for 5 ms, one row serves 1,000 ms ÷ 5 ms = **200 attempts a second**; the 40th buyer on a hot seat waits about 40 × 5 ms = **200 ms**.
- **Connections**: each waiting request holds a database connection. **Little's law** says the number of things in a system = arrivals a second × time each spends there: 3,333 × 0.1 s ≈ **333 busy connections**, more than a typical pool of 100. That's why hot paths use the atomic update (no waiting) or a Redis gate in front.
- **Redis**: one node handles around 100k simple commands a second, so 3,333 `SET NX` a second is about **3%** of one node.

## What it costs and where it stops

- **Mutex**: almost free, but only inside one process. Useless across servers, and it disappears on restart.
- **Row lock**: correct and automatic, but waiters hold connections, and a hot row becomes a queue.
- **Optimistic**: no waiting, but wasted retries under heavy contention.
- **Atomic update**: the best, but only when the rule fits in one statement.
- **Redis lock**: works for anything, but it can expire under a paused holder, and a Redis failover can grant it twice (replication is asynchronous). Always pair it with a fencing token or a database check.

## How to choose

- **Data only in this process's memory** (a cache, a buffer)? A **mutex**.
- **Data in the database, rule fits in one `WHERE`?** An **atomic update**, plus a `UNIQUE` index as a safety net.
- **Several steps between check and write, conflicts common?** `SELECT … FOR UPDATE`, held briefly.
- **Conflicts rare** (editing a profile)? A **version check**.
- **Work outside the database** (one job runner, calling an outside API)? A **Redis lock with a fencing token**, and make the work safe to repeat.
- **One job at a time across servers, and the work is in the same database?** A Postgres **advisory lock** (`pg_try_advisory_xact_lock`): freed automatically if the server dies.
- **Changing a busy table's shape?** Set `lock_timeout`, use `CREATE INDEX CONCURRENTLY` and `NOT VALID` then `VALIDATE CONSTRAINT`, and retry. Avoid `LOCK TABLE` unless no row-level tool fits.
- **Unsure?** Let the database have the final word. Every other lock is a way to make conflicts rarer, not a guarantee.

## ⚠️ Critical Mistakes

- **A mutex around a database check-then-write.** It works on one server and double-books on two.
- **Assuming Node.js doesn't need locking because it's single-threaded.** Every `await` lets another request in between your check and your write.
- **Read, then write, with no lock.** The classic lost update.
- **Calling a payment API while holding a row lock.** Every other request waits for the slowest outside call.
- **A Redis lock with no TTL.** A crashed holder blocks everyone for ever.
- **A Redis lock without a fencing token or database check.** A paused holder writes after its lock expired.
- **Deleting a Redis lock without checking its value.** You may delete the next holder's lock.
- **Running a migration with no `lock_timeout`.** One `ALTER TABLE` waiting behind a slow query makes every other query on that table wait too.
- **A plain `CREATE INDEX` on a busy table.** It blocks every write until the index is built; use `CONCURRENTLY`.
- **Leaving a transaction open** ("idle in transaction"). It keeps all its locks, so the next `ALTER` or `VACUUM FULL` waits for ever.
- **`LOCK TABLE t` with no mode.** It takes `ACCESS EXCLUSIVE` and blocks even plain reads.

## Interview Q&As

**Q: Mutex or database lock: when would you use each?**

A: A mutex protects data in one process's memory, such as an in-memory cache; it's fast but invisible to other servers. A database lock protects data in the database for every server, and is released if a server dies. For anything stored in the database, let the database decide: an atomic update, a row lock or a version check.

**Q: Your booking code has a mutex and works in testing, but production double-books. Why?**

A: Production runs several servers, and each has its own mutex in its own memory, so two servers both enter the critical section. Replace it with `UPDATE … WHERE status = 'free'` or `SELECT … FOR UPDATE`, and add a `UNIQUE` index on the booking.

**Q: Node.js is single-threaded. Can it still have race conditions?**

A: Yes. Your code never runs at the same instant, but every `await` lets another request run. Two requests can both read "free" before either writes. One server needs a mutex or, better, an atomic database update.

**Q: In Postgres, does inserting an order block an update to its customer's row?**

A: Not for an ordinary update. The foreign-key check takes `FOR KEY SHARE` on the customer row, and an `UPDATE` that doesn't change the key takes `FOR NO KEY UPDATE`; those two don't conflict. Only a `DELETE` or a change to the customer's `id` (`FOR UPDATE`) waits. Postgres added these two weaker levels in 9.3 so busy parent rows don't become queues.

**Q: An `ALTER TABLE ADD COLUMN` takes milliseconds, yet the deploy took the site down for 2 minutes. Why?**

A: `ALTER TABLE` needs `ACCESS EXCLUSIVE`, so it waited behind a long-running `SELECT`. Postgres queues lock requests in order, so every new query on the table waited behind the `ALTER`, and the connection pool filled up. Set `lock_timeout` (say 3 s) and retry, and end long or idle transactions before migrating.

**Q: Do `SELECT` and `UPDATE` block each other at the table level?**

A: No. `SELECT` takes `ACCESS SHARE` and `UPDATE` takes `ROW EXCLUSIVE`, which don't conflict. Only `ACCESS EXCLUSIVE` (most `ALTER TABLE`, `DROP`, `TRUNCATE`, `VACUUM FULL`) blocks a plain `SELECT`; `SHARE` (`CREATE INDEX`) blocks writes.

**Q: How do you make sure only one of 10 servers runs a nightly job, without Redis?**

A: Take a Postgres advisory lock: `SELECT pg_try_advisory_xact_lock(42)`. The server that gets true runs the job; the others skip. If that server dies, its connection closes and the lock is freed, so there is no expiry to tune.

**Q: What is a fencing token, and why does a Redis lock need one?**

A: A number that increases each time the lock is granted, checked by the database on every write. A lock holder can pause past its lock's expiry; when it wakes, its old token is lower than the new holder's, so its write is rejected.

## Related topics

- [Ticket Booking System](/?topic=ticket-booking&read): holds in Redis and a guarded update in Postgres.
- [Redis Basics](/?topic=redis-basics&read): `SET NX`, expiry and Lua scripts.
- [Idempotent Payments](/?topic=payment-idempotency&read): a unique constraint as the duplicate check.
- [Leader Election](/?topic=leader-election&read): one server in charge, with the same expiry problem.

## Sources

- PostgreSQL: [Explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html) (table and row lock modes, advisory locks, deadlocks), [LOCK](https://www.postgresql.org/docs/current/sql-lock.html), [Advisory lock functions](https://www.postgresql.org/docs/current/functions-admin.html#FUNCTIONS-ADVISORY-LOCKS), [ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html), [CREATE INDEX CONCURRENTLY](https://www.postgresql.org/docs/current/sql-createindex.html#SQL-CREATEINDEX-CONCURRENTLY) and [deadlock_timeout](https://www.postgresql.org/docs/current/runtime-config-locks.html)
- Redis: [SET command](https://redis.io/docs/latest/commands/set/) and [Distributed locks with Redis](https://redis.io/docs/latest/develop/use/patterns/distributed-locks/)
- Martin Kleppmann: [How to do distributed locking](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) (2016, fencing tokens)
- Node.js: [The Node.js event loop](https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick)
- npm: [async-mutex](https://www.npmjs.com/package/async-mutex)

## Why This Matters

"Two users book the last seat at once: what happens?" comes up in almost every booking, payment and inventory design. Saying "add a mutex" is the most common wrong answer, because it only works on one server. Knowing where each lock lives, letting the database have the final word, and fencing a Redis lock show you understand concurrency across real, many-server systems.
