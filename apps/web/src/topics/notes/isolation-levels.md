# Transaction Isolation Levels

> 💡 **TL;DR**: A **transaction** is a group of database changes that succeed or fail together. Databases run many transactions at the same time, and the **isolation level** decides how much one transaction sees of the others' work. The SQL standard names four levels, from loosest to strictest: **Read Uncommitted**, **Read Committed**, **Repeatable Read** and **Serializable**. Each one stops more **anomalies** (wrong results caused only by timing): a **dirty read** (reading a change that is later rolled back), a **non-repeatable read** (a row changes between two reads), and a **phantom read** (new rows appear when a query runs again). Real systems meet two more: the **lost update** and **write skew**. Stricter levels are safer but make transactions wait or fail and retry more. Defaults differ: PostgreSQL, Oracle and SQL Server use Read Committed; MySQL's InnoDB engine uses Repeatable Read. And the same name behaves differently in each database, which is the part interviews probe.

## At a glance

| Level | Dirty read | Non-repeatable read | Phantom read | Lost update | Write skew |
|---|---|---|---|---|---|
| Read Uncommitted (standard) | Possible | Possible | Possible | Possible | Possible |
| Read Committed | Prevented | Possible | Possible | Possible | Possible |
| Repeatable Read (standard) | Prevented | Prevented | Possible | Possible | Possible |
| Repeatable Read in PostgreSQL | Prevented | Prevented | Prevented | Prevented: the second writer gets an error and retries | Possible |
| Repeatable Read in MySQL InnoDB | Prevented | Prevented | Prevented for plain reads | Possible | Possible |
| Serializable | Prevented | Prevented | Prevented | Prevented | Prevented |

PostgreSQL accepts Read Uncommitted but runs it exactly like Read Committed, so it never shows uncommitted data.

## What a transaction and isolation are

A **transaction** groups statements between `BEGIN` and `COMMIT`. Moving ₹500 from account 7 to account 9 is two updates; the transaction makes sure both happen or neither does.

**ACID** (atomicity, consistency, isolation, durability) names the four promises a transaction makes: **atomicity** (all or nothing), **consistency** (rules such as `CHECK (balance >= 0)` still hold afterwards), **isolation** (transactions running at the same time don't trip over each other) and **durability** (once committed, it survives a crash).

Perfect isolation would mean every transaction behaves as if it ran alone, one after another. That is what **Serializable** promises: the result equals *some* order of running the transactions one at a time. It is expensive, because it means making transactions wait for each other or cancelling some of them. So databases offer weaker levels that allow some anomalies in exchange for more **concurrency** (more transactions making progress at the same time).

Without isolation at all, a report could add up balances while a transfer is halfway done and show ₹500 missing from the bank.

## How databases isolate: MVCC and locks

Two tools do the work.

**Locks.** Before changing a row, a transaction takes a **row lock** on it. A second transaction that wants to change the same row waits until the first commits or rolls back. Locks stop two writers clashing, but if readers had to take locks too, a long report would block every sale.

**MVCC** (multi-version concurrency control). Instead of changing a row in place, an `UPDATE` writes a **new version** of the row and keeps the old one. Each reader gets a **snapshot**: a note of which transactions had committed when it started. When it reads a row, it picks the newest version that its snapshot can see. Readers never wait for writers, and writers never wait for readers. PostgreSQL keeps old versions in the table itself (and `VACUUM` removes them later); MySQL InnoDB keeps them in its **undo log** (the record of how to undo each change).

The isolation level mostly decides **when the snapshot is taken**:

- **Read Committed**: a new snapshot for **every statement**. Each statement sees everything committed before it started.
- **Repeatable Read**: one snapshot for the **whole transaction**, taken at its first statement. Later commits by others are invisible to it.
- **Serializable**: one snapshot per transaction plus extra checks (PostgreSQL) or extra locks (MySQL) to catch the anomalies snapshots can't.

## The five anomalies, one example each

Every example is two transactions running at the same time: T1 (transaction 1) and T2 (transaction 2).

### Dirty read

Account 7 holds ₹500.

| Step | T1 (withdrawal) | T2 (balance check) |
|---|---|---|
| 1 | `UPDATE accounts SET balance = 0 WHERE id = 7` (not committed) | |
| 2 | | Reads account 7 |
| 3 | `ROLLBACK`: the withdrawal failed | |

At Read Uncommitted (in MySQL), T2 reads ₹0, a value that never really existed, and may refuse a payment the account could cover. At Read Committed and above, T2 reads ₹500: only committed versions are visible.

### Non-repeatable read

T2 reads account 7 (₹500). T1 sets it to ₹200 and commits. T2 reads it again in the same transaction: ₹200. A report that reads one account twice shows two numbers. Read Committed allows it (each statement has a new snapshot); Repeatable Read prevents it (one snapshot for the whole transaction).

### Phantom read

T2 counts user 31's orders: `SELECT count(*) FROM orders WHERE user_id = 31` returns 2. T1 inserts a third order for user 31 and commits. T2 runs the same count: 3. The new row is a **phantom**: it didn't exist for the first query, but matches the condition now.

The difference from a non-repeatable read: a non-repeatable read is **one row changing**; a phantom is **the set of rows matching a condition changing**. The SQL standard allows phantoms at Repeatable Read, but PostgreSQL's Repeatable Read prevents them (one snapshot sees no new rows), and so does InnoDB's for plain reads. For locking reads (`SELECT … FOR UPDATE`), InnoDB stops phantoms by locking the gaps in the index with **next-key locks**, so another transaction can't insert into the range.

### Lost update

Product 3 has 10 in stock.

| Step | T1 | T2 | Stock |
|---|---|---|---|
| 1 | Reads 10 | Reads 10 | 10 |
| 2 | Writes 10 − 1 = 9, commits | | 9 |
| 3 | | Writes 10 − 1 = 9 from its old read, commits | 9 |

Two units sold, but the stock says 9: T1's update is lost, and one unit is oversold. This happens whenever code reads a value, computes in the application, and writes the result back.

- Read Committed (both databases): it happens.
- PostgreSQL Repeatable Read: T2's write fails with `could not serialize access due to concurrent update`, because the row changed after T2's snapshot. T2 is retried, reads 9, writes 8.
- MySQL Repeatable Read: **it still happens.** InnoDB reads from the snapshot, but an `UPDATE` always works on the latest committed row, with no check that it changed since you read it.

### Write skew

The rule: at least one doctor must be on call. Alice and Bob both are.

| Step | T1 (Alice) | T2 (Bob) |
|---|---|---|
| 1 | Counts doctors on call: 2 | Counts doctors on call: 2 |
| 2 | Sets Alice off call, commits | |
| 3 | | Sets Bob off call, commits |

Each check was true when it ran, but together they broke the rule: nobody is on call. The two transactions wrote **different rows**, so row locks and the "row changed since my snapshot" check see no conflict. This is **write skew**, and both Repeatable Read implementations allow it. Only Serializable, a constraint the database checks, or locking every row the rule reads (`SELECT … FOR UPDATE`) stops it. The same shape causes double-booked meeting rooms and usernames taken twice.

## How Serializable works in each database

**PostgreSQL** uses **Serializable Snapshot Isolation** (SSI): transactions still read from snapshots and don't wait, but PostgreSQL tracks what each one read and wrote. When it sees a dangerous pattern (T1 read something T2 then wrote, and T2 read something T1 then wrote), it cancels one with `ERROR: could not serialize access due to read/write dependencies among transactions`. The application must retry the whole transaction. In the doctors example, the retry sees one doctor on call and refuses.

**MySQL InnoDB** uses locking. At Serializable (with autocommit off) every plain `SELECT` becomes `SELECT … FOR SHARE`, which takes a shared lock: others can read the row, but nobody can change it until you commit. Readers now block writers. In the doctors and stock examples, both transactions hold shared locks and then both want an exclusive lock: a **deadlock**. InnoDB rolls one back with error 1213, and that one retries.

Both report a retryable failure with `SQLSTATE` (the standard error code) `40001`. Code that uses Serializable must catch it and run the transaction again, from the start.

## Code: retry, and the three fixes for lost updates

This helper runs a function in a transaction at a chosen level and retries on serialization failures (`40001`) and deadlocks (`40P01` in PostgreSQL):

```javascript
const RETRY = new Set(['40001', '40P01'])

export async function inTransaction(pool, level, work, attempts = 5) {
  for (let i = 1; ; i++) {
    const client = await pool.connect()
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${level}`)
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      if (!RETRY.has(err.code) || i === attempts) throw err
      await new Promise((r) => setTimeout(r, 10 * 2 ** i * Math.random()))
    } finally {
      client.release()
    }
  }
}
```

The wait before each retry grows (20 ms, 40 ms, 80 ms … at most) and is random, so two retrying transactions don't collide again at the same instant. `work` must be safe to run twice: never send an email or charge a card inside it.

A lost update doesn't need a stricter level. Three fixes work at any level:

```sql
-- 1. One atomic statement: the read and the write can't be separated
UPDATE stock SET stock = stock - 1 WHERE product_id = 3 AND stock > 0 RETURNING stock;

-- 2. Pessimistic locking: lock the row as you read it; the second buyer waits
SELECT stock FROM stock WHERE product_id = 3 FOR UPDATE;

-- 3. Optimistic locking: write only if the version is still the one you read
UPDATE stock SET stock = 9, version = version + 1 WHERE product_id = 3 AND version = 41;
```

In the first, `stock > 0` also stops selling below zero, and no returned row means "sold out". In the third, 0 rows updated means someone else changed it first: read again and retry.

## How to choose

- **Most web applications:** keep the default (Read Committed in PostgreSQL, Repeatable Read in MySQL) and fix the specific races that matter.
- **Counters, stock, balances (lost update):** an atomic `UPDATE … SET x = x - 1`, `SELECT … FOR UPDATE`, or a version column. Not a stricter level.
- **Reports and exports that must add up:** Repeatable Read, so every query in the transaction sees the same snapshot.
- **Rules that span rows (write skew):** Serializable with a retry loop, or lock the rows the rule reads, or let the database enforce it (a unique index for "one booking per room per hour", an exclusion constraint in PostgreSQL).
- **Never Read Uncommitted** for anything that makes a decision. It exists for rough counts on huge tables where an approximate answer is fine.
- **Moving between PostgreSQL and MySQL:** check your Repeatable Read assumptions; the lost update behaves differently.

## ⚠️ Critical Mistakes

- **Read, compute in code, write back** (`stock = 9`) under Read Committed or MySQL Repeatable Read. Lost updates, oversold stock.
- **Assuming Repeatable Read means the same thing everywhere.** PostgreSQL's fails the second writer; MySQL's silently loses the update.
- **Turning on Serializable without a retry loop.** Under load, some transactions fail with `40001` and users see errors.
- **Side effects inside a retried transaction.** A retry sends the email or calls the payment provider twice.
- **Long transactions at Repeatable Read or Serializable.** They hold an old snapshot: more retries, and PostgreSQL can't clean up old row versions (table bloat) while it runs.
- **Checking a rule with a plain `SELECT` and then writing** (the doctors, a username check). That is write skew waiting to happen; use a constraint or lock what you read.
- **Mixing up isolation and replication lag.** Reading stale data from a read replica is a different problem from isolation.

## Interview Q&As

**Q: Explain ACID and isolation levels.** ([Meta, PracHub](https://prachub.com/interview-questions/explain-acid-and-isolation-levels))

A: ACID is atomicity (all or nothing), consistency (rules still hold), isolation (concurrent transactions don't see each other's half-done work) and durability (committed means it survives a crash). Isolation comes in four standard levels, each stopping more anomalies: Read Uncommitted allows dirty reads; Read Committed stops them; Repeatable Read also stops non-repeatable reads; Serializable makes the result equal to some one-at-a-time order. I'd give the bank example for atomicity and the two-doctors example for Serializable. Say this in the interview: "Atomicity is about one transaction failing; isolation is about two transactions at the same time."

**Q: Explain database transactions and ACID. Compare common isolation levels (read uncommitted, read committed, repeatable read, serializable) and the anomalies they prevent (dirty reads, non-repeatable reads, phantom reads).** ([LinkedIn, PracHub](https://prachub.com/interview-questions/explain-database-transactions-and-acid))

A: Walk the table: Read Uncommitted allows all three; Read Committed stops dirty reads; Repeatable Read also stops non-repeatable reads; Serializable stops phantoms too. Then add what the standard leaves out: PostgreSQL's Repeatable Read already stops phantoms, MySQL's stops them for plain reads and uses next-key locks for locking reads, and two more anomalies, the lost update and write skew, decide what you actually need. Mention the defaults: Read Committed in PostgreSQL, Repeatable Read in MySQL.

**Q: What is the difference between a non-repeatable read and a phantom read?**

A: A non-repeatable read is one row whose values change between two reads in your transaction (balance ₹500, then ₹200). A phantom is the set of rows matching a condition changing (2 orders, then 3), usually by an insert or delete. You fix the first by keeping a snapshot or locking the row; the second needs a snapshot, range (next-key) locks, or predicate tracking, because there is no row to lock yet.

**Q: Two users buy the last item at the same time. How do you stop overselling without changing the isolation level?**

A: Make the check and the write one statement: `UPDATE stock SET stock = stock - 1 WHERE product_id = 3 AND stock > 0`. The database runs it atomically on the latest row, so the second buyer's update matches no row and you tell them it is sold out. Alternatives: `SELECT … FOR UPDATE` so the second buyer waits, or a version column so the second write fails and retries.

**Q: What is write skew, and which isolation level prevents it?**

A: Two transactions read overlapping data, each checks a rule, and each writes a different row, so together they break the rule (two doctors going off call, two bookings for one room). Snapshot-based Repeatable Read allows it because no row was written twice. Serializable prevents it: PostgreSQL by detecting the read/write dependency and cancelling one, MySQL by share locks that deadlock and roll one back. Without Serializable, lock the rows the rule reads with `FOR UPDATE`, or enforce the rule with a constraint.

**Q: How does MVCC let readers and writers avoid blocking each other?**

A: Writers create new row versions instead of overwriting, and each reader uses a snapshot to pick the newest version committed before it started. So a long report reads old versions while sales keep writing new ones. The costs: old versions must be cleaned up (`VACUUM` in PostgreSQL, purging the undo log in MySQL), and a long-running transaction holds that cleanup back.

**Q: Your service runs at Serializable. What must the code do?**

A: Catch serialization failures (`SQLSTATE 40001`) and deadlocks, roll back, and rerun the whole transaction from the start with a short random backoff and a retry limit. Keep transactions short so conflicts are rare, and keep side effects (emails, payments, messages) outside the transaction or behind an outbox.

## Related topics

- [Locking: database, Redis and fencing](/topic/locking/?read): `FOR UPDATE`, `SKIP LOCKED`, optimistic locking and distributed locks.
- [Distributed transactions](/topic/distributed-transactions/?read): when one transaction spans several databases.
- [Storage engines](/topic/storage-engines/?read): B-trees, LSM-trees and the write-ahead log under the transactions.
- [Saga and transactional outbox](/topic/saga-outbox/?read): keeping side effects out of retried transactions.

## Sources

- [PostgreSQL documentation: Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- [MySQL 8.4 Reference Manual: Transaction Isolation Levels](https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html)
- [MySQL 8.4 Reference Manual: InnoDB Locking (next-key locks)](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking.html)
- [Berenson et al.: A Critique of ANSI SQL Isolation Levels (1995)](https://www.microsoft.com/en-us/research/publication/a-critique-of-ansi-sql-isolation-levels/)
- [Ports and Grittner: Serializable Snapshot Isolation in PostgreSQL (2012)](https://drkp.net/papers/ssi-vldb12.pdf)
- [PracHub: Database Transactions and Isolation Levels interview questions](https://prachub.com/resources/database-transactions-and-isolation-levels-interview-questions-with-real-anomalies)

## Why This Matters

Most "it worked in testing, broke in production" database bugs are two transactions meeting: stock that goes negative on a sale day, a report that doesn't add up, two people booking the same seat. Tests rarely catch them because they need precise timing. Knowing which anomalies your database's default level allows, and the small targeted fixes (an atomic update, `FOR UPDATE`, a constraint, Serializable with retries), is what lets you prevent them, and it is one of the most common backend interview questions.
