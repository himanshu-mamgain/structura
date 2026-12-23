# Database Replication: Primary, Followers and Lag

> 💡 **TL;DR**: **Database replication** means keeping the same data on more than one machine. One machine, the **primary**, takes every write. It records each change in a log, and the other machines, the **followers** (also called replicas or secondaries), replay that log. Without replication, one machine failing ends your service, and that one machine also answers every read. With it, reads spread over many copies and a follower can take over when the primary dies. The price is time: a follower is always a little behind (**replication lag**), and when the primary dies you may lose the changes that had not been copied yet. This note shows both, with one write followed millisecond by millisecond.

## At a glance

| | Asynchronous | Semi-synchronous | Synchronous |
|---|---|---|---|
| The user is told "saved" when | The primary has saved it | One follower also has the log | Every follower also has the log |
| Write time in the example (1 ms to save, followers 1 ms and 35 ms away) | 1 ms | 4 ms | 72 ms |
| Acknowledged writes lost if the primary dies right away | Possible (the last few milliseconds) | None, if only one machine fails | None, if only one machine fails |
| If one follower is down | Writes carry on | Writes carry on if another follower can answer | Writes stop |
| Followers can still show old data | Yes | Yes | Yes (the log is stored, not always replayed yet) |
| Good for | Read-heavy apps that can lose a second of data | Orders, accounts, anything that must not vanish | Rarely, and only with followers close by |

## What replication is, and why you need it

A database is a program that stores data on a disk and answers questions about it. If it runs on one machine, three things go wrong sooner or later:

- **The machine dies.** The disk fails or the power goes. Until you restore a backup, the service is down, and everything written since the backup is gone.
- **The machine is too busy.** Most apps read far more than they write. Say an app does 9,500 reads and 500 writes a second, and one machine can do 6,000 operations a second. It cannot keep up, and a faster machine only delays the problem.
- **The machine is far away.** A user in Mumbai who reads from a database in Virginia waits for a 200 ms round trip every time.

Replication fixes all three with the same idea: keep copies. There is one rule that keeps the copies from drifting apart: **only one machine, the primary, accepts writes.** It decides the order of changes. The followers copy that order, so they can only differ from the primary by being a little behind, never by holding different data.

What you would do without it: take a backup every night and restore it after a crash (you lose up to a day), and buy a bigger machine each time reads grow. Replication is the step before splitting the data across machines (see [database sharding](/?topic=database-sharding&read)), which is the answer to too many writes, not too many reads.

## How the log is shipped

Every database that does replication writes each change into an ordered list before (or as) it changes the data. In PostgreSQL this list is the **write-ahead log (WAL)**: "write-ahead" means a change is written to the log first, so a crash can be repaired by replaying it. MySQL calls its log the binary log. Each entry has a position in the log. PostgreSQL's position is the **log sequence number (LSN)**, a number that only grows, such as `0/3A4F1C8`. A larger LSN means a later change.

A follower connects to the primary and says "send me everything after LSN X". The primary streams the log. The follower does two separate things with each entry:

1. **Receive and store** it in its own copy of the log, then tell the primary (the **acknowledgement**).
2. **Replay** it: apply the change to its own tables, so that a read on the follower shows it.

These two steps are not the same moment, and the gap between them matters later.

Here is one write, followed all the way through. Asha changes her display name on a profile page. The example comes from the simulator on this topic: the primary needs 1 ms to save to its disk, its log sender batches for 1 ms, Follower 1 is in the same region (1 ms one way) and Follower 2 is in another region (35 ms one way).

| Time | What happens |
|---|---|
| 0 ms | `UPDATE users SET display_name = 'Asha K.' WHERE id = 4217;` reaches the primary |
| 1 ms | The primary has saved it and written WAL record `0/3A4F1C8` |
| 2 ms | The sender wakes up (it batches for 1 ms) and sends the record |
| 3 ms | Follower 1 receives it: 2 ms + 1 ms. Its acknowledgement is back at the primary at 4 ms |
| 5 ms | Follower 1 has replayed it (2 ms to apply), so a read on Follower 1 shows "Asha K." |
| 37 ms | Follower 2 receives it: 2 ms + 35 ms. Its acknowledgement is back at 72 ms |
| 339 ms | Follower 2 has replayed it. It was busy replaying a big batch, so it had a backlog of 300 ms: 37 ms + 2 ms + 300 ms |

PostgreSQL ships the physical log (the bytes of the changed disk pages). Some systems ship the SQL statement instead. That is risky, because `now()` or `random()` gives a different answer on each machine, so most systems ship the row changes or the physical log.

## Synchronous, semi-synchronous and asynchronous

The question is: when does the primary tell the user "saved"?

- **Asynchronous.** The primary tells the user as soon as it has saved the change itself. It does not wait for any follower. In the table above, that is at 1 ms. This is the default in MySQL and PostgreSQL.
- **Semi-synchronous.** The primary waits until at least one follower has received and stored the log. In the example, Follower 1 answers first, so the user is told at 4 ms. Every change that was acknowledged now exists on two machines.
- **Synchronous.** The primary waits for every follower. The far follower answers at 72 ms, so every write takes 72 ms, 72 times longer than asynchronous. If Follower 2 goes down, writes stop completely.

Semi-synchronous is the usual choice when data matters. In PostgreSQL you write it as a quorum (a number of followers out of a list that must agree):

```
synchronous_commit = on
synchronous_standby_names = 'ANY 1 (follower1, follower2)'
```

The first line says "wait for the followers named below before saying committed". The second says any 1 of the 2 listed followers is enough, so it is semi-synchronous. `synchronous_commit` has other values: `off` (do not even wait for the primary's own disk), `local` (own disk only), `remote_write` (the follower has the data in memory), `on` (the follower has it on its disk) and `remote_apply` (the follower has also replayed it). Only `remote_apply` promises that a read on that follower will show the change. With `on`, which many people call "synchronous replication", the log is stored but may not be replayed yet. In the simulator, Follower 2 still shows the old name until 339 ms, whatever the mode.

The cost of waiting is the **round trip** to the follower: one trip for the data and one for the answer. In the example that is 2 × 1 ms for Follower 1 and 2 × 35 ms for Follower 2. This is why synchronous replication across regions is rare.

What each mode loses when the primary dies is in the failover section below. The data-loss number has a name: the **recovery point objective (RPO)**, how much recent data you accept losing. Asynchronous means an RPO above zero. Semi-synchronous can mean zero.

## Replication lag and stale reads

**Replication lag** is how far a follower is behind the primary, measured in time or in log. A read on a lagging follower returns old data, called a **stale read**.

Where lag comes from:

- **Distance.** 35 ms to the other region, every time.
- **A busy follower.** It has to replay every write and serve reads. In PostgreSQL, a long read query on a follower can make it pause replay (`max_standby_streaming_delay`, 30 seconds by default) so the query is not cancelled.
- **A burst of writes.** A bulk update on the primary is replayed one change after another on the follower.
- **A single replay thread.** Many systems replay on one thread, while the primary wrote with many connections at once.

Lag grows when the primary writes faster than the follower can replay. Example: the primary writes 20 MB of log a second, and the follower replays 15 MB a second. The backlog grows by 20 − 15 = 5 MB a second. After 60 seconds it is 5 × 60 = 300 MB. At 15 MB a second, that takes 300 ÷ 15 = 20 seconds to replay, so reads on this follower are about 20 seconds old, and still getting older.

### The three bugs users see

| What the user sees | Name | Why |
|---|---|---|
| Asha saves her name, reloads, and sees the old name | **Read-your-writes** broken (also called read-after-write) | Her write went to the primary, her read went to a follower that has not replayed it yet |
| Asha reloads twice: the new name, then the old name | **Monotonic reads** broken | The two reads went to two followers, one ahead and one behind |
| A reply appears before the comment it answers | **Consistent prefix** broken | The two changes were replayed on different followers in a different order |

The simulator shows the first one. With asynchronous commit and reads spread over both followers, Asha reloads four times: at 51 ms (Follower 1, new name), 151 ms (Follower 2, **old name**, because Follower 2 shows the change only from 339 ms), 251 ms (Follower 1, new) and 351 ms (Follower 2, new). One reload in four is stale. She was told "saved" and then saw the old name, so she presses save again, or thinks the site is broken.

### How to fix it

1. **Read from the primary for a short time after a write** (the simplest). The router remembers when each user last wrote, and for the next 10 seconds sends that user's reads to the primary. In the simulator's third read option this gives 0 stale reads. The primary only serves reads for people who just wrote.
2. **Read from the primary for data the user owns.** Your own profile and your own orders go to the primary, other people's go to followers.
3. **Wait for the position.** The write returns its LSN. The read says "only answer if you have replayed up to this LSN", and the follower waits or refuses. This is exact, and costs a bit of code.
4. **Pin a user to one follower** (a hash of the user id). This fixes monotonic reads, not read-your-writes.
5. **Take lagging followers out of rotation.** If lag is above 1 second, send reads to another one, or to the primary.
6. **Say which reads can be old.** A feed can be 5 seconds old. A bank balance after a payment cannot. Decide per query.

## Failover and split brain

**Failover** means replacing a dead primary with a follower. It has three jobs: notice, choose, and switch.

1. **Notice.** A manager sends a heartbeat (a small "are you alive?" message) every second. After 3 missed heartbeats, 3 × 1000 ms = 3 seconds, it decides the primary is dead. A shorter timeout is faster, but a primary that is only slow gets replaced for no reason.
2. **Choose.** Promote the follower with the highest LSN, because it has lost the fewest changes. In PostgreSQL, `pg_promote()` does it.
3. **Switch.** Point the router (and the other followers) at the new primary. The simulator uses 2 seconds. Writes fail for about 3 + 2 = 5 seconds. Reads on the followers carry on.

What a crash can lose depends on the commit mode. The simulator kills the primary at two moments:

| Primary dies at | Asynchronous | Semi-synchronous | Synchronous |
|---|---|---|---|
| 1.5 ms (the log has not left the primary: it is sent at 2 ms) | The user was told "saved" at 1 ms, no follower has the change, so **one acknowledged write is lost** | Not acknowledged until 4 ms, so the user got an error, and nothing acknowledged is lost | Same: acknowledged at 72 ms, never reached, nothing acknowledged is lost |
| 10 ms (the log reached Follower 1 at 3 ms, Follower 2 not yet) | Acknowledged at 1 ms, Follower 1 has it, nothing lost this time (luck) | Acknowledged at 4 ms, Follower 1 has it, nothing lost | Not acknowledged (72 ms), but Follower 1 has it: the outcome is **unknown** to the user |

The last cell is a real trap. The user sees an error, but the change may exist. The app must retry in a way that is safe to repeat, which is an idempotent write (the same request twice gives the same result as once; see [idempotent payments](/?topic=payment-idempotency&read)).

### Split brain

**Split brain** is two machines both believing they are the primary. It happens when the old primary was only slow, or cut off by the network, and the manager promoted a follower anyway. Now two machines accept writes and the copies diverge. This is the worst failure replication has.

The fix is **fencing**: the new primary gets a higher number, called a term or an epoch (term 7 becomes term 8), and every write and every follower checks it. A machine that still says term 7 is refused. Cloud setups also cut the old machine off from its disk or its network. When the old primary comes back, it may hold writes nobody else has, so it must be rewound to the new primary's history (PostgreSQL has `pg_rewind` for this) or rebuilt as a follower. See [leader election](/?topic=leader-election&read) for how a group of machines agrees on one primary by majority vote.

## What replication costs, and where it stops

- **It does not scale writes.** Every follower replays every write. If the primary takes 500 writes a second, so does every follower. For more writes, split the data (sharding).
- **It scales reads, with room for failure.** In the earlier example, 9,500 reads and 500 writes a second, with a machine limit of 6,000 operations a second: the primary takes only the 500 writes. Two followers each take 4,750 reads and also replay 500 writes, 5,250 operations a second, under 6,000. But if one follower dies, the other must take 9,500 + 500 = 10,000 and is overloaded. Plan one follower more than you need.
- **Storage and money.** Each copy is a full copy: three copies cost three times the disk.
- **Lag is never zero.** You choose how stale a read may be, and you measure it.
- **Multi-primary** (several machines accepting writes) exists, but two people changing the same row on two machines at once create a conflict that must be resolved. It is a different, harder topic.

Measure lag in PostgreSQL on the primary with `pg_stat_replication` (it has `write_lag`, `flush_lag` and `replay_lag` per follower), and on a follower with `now() - pg_last_xact_replay_timestamp()`. Alert when replay lag passes your limit, such as 1 second.

## Code

The first block is the router: a write goes to the primary, and a read goes to a follower, unless this user wrote in the last 10 seconds or the follower is more than 1,000 ms behind. `lastWrite` maps a user id to the time of their last write, and `lagMs` returns a follower's lag.

```javascript
const FRESH_MS = 10_000
const MAX_LAG_MS = 1_000

function pickNode(op, userId, { primary, followers, lastWrite, lagMs }) {
  if (op === 'write') return primary
  const wroteRecently = Date.now() - (lastWrite.get(userId) ?? 0) < FRESH_MS
  if (wroteRecently) return primary
  const ok = followers.filter((f) => lagMs(f) < MAX_LAG_MS)
  if (ok.length === 0) return primary // every follower is too old
  return ok[Math.floor(Math.random() * ok.length)]
}
```

`10_000` is 10,000 ms, which is 10 seconds. If the user's last write was 4 seconds ago, `Date.now() − last` is 4,000, below 10,000, so the read goes to the primary. At 12 seconds it goes to a follower again.

The second block picks the follower to promote: the one with the highest received log position, because it has lost the fewest changes. It also raises the term, which is the fencing number.

```javascript
function chooseNewPrimary(followers) {
  const alive = followers.filter((f) => f.alive)
  if (alive.length === 0) throw new Error('no follower to promote')
  return alive.reduce((best, f) => (f.receivedLsn > best.receivedLsn ? f : best))
}
function promote(node, term) {
  return { ...node, role: 'primary', term: term + 1 }
}
```

## How to choose

| Question | If yes | If no |
|---|---|---|
| Would losing the last second of acknowledged writes cost money or trust? | Semi-synchronous, with at least 2 followers | Asynchronous is fine |
| Are there far more reads than writes? | Add followers and route reads to them | You may not need followers for speed, only for survival |
| Must a user see their own change at once? | Read your own recent writes from the primary | Followers for everything |
| Are writes the bottleneck? | Shard the data; replicas will not help | Replicas are enough |
| Is the follower in another region? | Keep it asynchronous: 72 ms per write is too slow | Same region, semi-synchronous is cheap (4 ms) |
| Do you need to survive a whole region? | One follower in another region, and accept its lag as your data loss | Same-region followers only |

## ⚠️ Critical Mistakes

1. **Reading your own write from a follower.** The user is told "saved" and sees the old value. Send recent writers to the primary, or wait for the log position.
2. **Thinking replicas add write capacity.** They do not. Every follower replays every write.
3. **Asynchronous replication for data that must not vanish.** In the simulator, a crash at 1.5 ms loses a write the user was told was saved. Use semi-synchronous for money and orders.
4. **Synchronous replication across regions.** 72 ms on every write, and one unreachable follower stops all writes. Use asynchronous or a nearby follower.
5. **Promoting without fencing.** A slow old primary wakes up and accepts writes: split brain. Raise the term and cut the old machine off.
6. **Not watching the lag.** A follower that is 20 seconds behind serves 20-second-old answers, and a failover to it loses 20 seconds. Alert on it, and take it out of rotation.
7. **Sizing for exactly the load.** With two followers at 5,250 operations a second each, losing one overloads the other. Keep a spare.
8. **Taking a failed write as a failed change.** After an error the change may exist. Make retries safe to repeat.

## Interview Q&As

I searched for questions candidates reported being asked about replication, and found interview guides (PracHub, techinterview.org and others) but no candidate reports that name a company, so none is attributed to one here. These are the questions those guides and interviewers' follow-ups come back to.

**Q: You added a read replica. What breaks?**

A: Stale reads. A user writes to the primary, then reads from a replica that has not replayed the change, and sees the old value. In the example the follower in the other region shows the old name until 339 ms, so one reload in four is stale. Fix: send a user's reads to the primary for about 10 seconds after they write, remembered by a small tracker, or make the read wait for the write's log position. Say this in the interview: "replicas add read capacity, and the price is read-your-writes, which I fix per user, not globally".

**Q: Synchronous or asynchronous replication? What does each cost?**

A: Asynchronous: the write answers at 1 ms, but a crash can lose acknowledged writes, because the log may not have left the primary. Synchronous with a far follower: 72 ms a write, and one dead follower stops writes. In between, semi-synchronous waits for one nearby follower: 4 ms, and no acknowledged write is lost if one machine fails. For money, choose semi-synchronous. For a social feed, asynchronous.

**Q: The primary dies. Walk me through failover.**

A: Notice (3 missed heartbeats at 1 second is 3 seconds), choose (the follower with the highest log position), switch (promote it, point the router and the other followers at it, about 2 seconds), and fence (raise the term so the old primary cannot accept writes if it wakes up). Writes are down about 5 seconds, reads keep working on the followers. Then say what can be lost: with asynchronous commit, the last unreplicated writes. Then rebuild the old primary as a follower.

**Q: How do you avoid two primaries?**

A: Fencing. Each promotion raises a term number; machines and clients refuse anything from a lower term. Also cut the old primary off (its network or storage) before the new one accepts writes. A majority vote among the nodes (as in Raft, see leader election) makes sure only one candidate wins a term.

**Q: Does replication help when writes are the bottleneck?**

A: No. Every follower replays every write, so each does the same write work as the primary. To scale writes, split the data across several primaries (sharding), each with its own followers.

**Q: How would you measure and alert on lag?**

A: Measure replay lag per follower, as time and as bytes of log behind (`replay_lag` and `pg_wal_lsn_diff` in PostgreSQL). Alert when it passes your limit, for example 1 second, and take that follower out of rotation. Lag as time hides a stuck follower that has received nothing, so check the position too.

**Q: What breaks at 10× the writes?**

A: Followers fall behind first. At 20 MB of log a second against a replay speed of 15 MB a second, the backlog grows 5 MB a second: 300 MB, or 20 seconds of lag, after a minute. Fixes: parallel replay if the database supports it, bigger followers, fewer indexes on followers' hot tables, and sharding so each primary writes less.

## Related topics

- [Redis replication](/?topic=redis-replication&read): the same idea in Redis, with Sentinel for failover.
- [Leader election](/?topic=leader-election&read): how a group agrees on one primary, and terms as fencing.
- [Database sharding](/?topic=database-sharding&read): the answer when writes, not reads, are the problem.
- [Isolation levels](/?topic=isolation-levels&read): what one transaction can see of another on one machine.
- [Distributed transactions](/?topic=distributed-transactions&read): keeping several databases in step.
- [Key-value store](/?topic=key-value-store&read): replication without a single primary, with quorums.

## Sources

- PostgreSQL documentation, "High Availability, Load Balancing, and Replication" (streaming replication, standbys, failover): https://www.postgresql.org/docs/current/high-availability.html
- PostgreSQL documentation, "Write Ahead Log: Settings" (`synchronous_commit` values, `synchronous_standby_names` with `ANY`): https://www.postgresql.org/docs/current/runtime-config-wal.html
- PostgreSQL documentation, "The Cumulative Statistics System" (`pg_stat_replication` and its lag columns): https://www.postgresql.org/docs/current/monitoring-stats.html
- PostgreSQL documentation, "pg_rewind": https://www.postgresql.org/docs/current/app-pgrewind.html
- MySQL documentation, "Replication" (asynchronous by default, semi-synchronous plugin): https://dev.mysql.com/doc/refman/8.0/en/replication.html
- Shopify Engineering, "Read Consistency with Database Replicas": https://shopify.engineering/read-consistency-database-replicas
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 5, "Replication" (read-your-writes, monotonic reads, consistent prefix).
- Interview guide, PracHub, "Database Replication Interview Questions: Leaders, Quorums, Lag, and Failover" (what such interviews cover; not a company report): https://prachub.com/resources/database-replication-interview-questions-leaders-quorums-lag-and-failover
- The simulator in this topic: one write, one primary and two followers, with the constants in `database-replication.ts`.

## Why This Matters

Almost every database that matters runs with copies, and almost every outage story has a replica in it: a failover that lost the last writes, a follower an hour behind that nobody watched, two primaries after a network blip. Knowing how long a write takes in each mode, how stale a read can be and what a failover really loses lets you answer "what happens when this machine dies?" with numbers. It is also the step that comes before sharding, caching and multi-region designs, because each of them is a way of living with copies that are not exactly the same at the same moment.
