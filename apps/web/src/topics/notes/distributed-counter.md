# Distributed Counter: Likes and Views at Scale

> 💡 **TL;DR**: A **distributed counter** keeps a number, such as the likes on a post, correct while thousands of people change it at the same moment. The plain way is one database **row** (one record in a table) and `count = count + 1`. A database lets only one update change a row at a time, and each holds a **lock** (a "wait your turn" sign on the row) for about 2 ms. So a row tops out at about 500 updates a second, and a viral post gets 50,000. The fixes are to **shard** the count (split it into many rows and add them up on read), to **buffer** it in Redis (add in memory, write the total to the database every few seconds), and to keep a table with one row per (post, user) as the truth. Unique viewers use a **HyperLogLog**, a 12 KB structure that estimates "how many different" within about 1%.

## At a glance

| | One row | Sharded rows | Redis buffer + flush |
|---|---|---|---|
| Write limit for one post | about 500 a second (one row) | shards × 500 a second (100 shards = 50,000) | about 100k a second per Redis node |
| Database writes for 50,000 likes a second | 50,000 a second (it cannot keep up) | 50,000 a second, spread over the rows | 1 every 5 seconds (250,000 likes in one update) |
| Cost of reading the count | read 1 row | add up all shard rows (100 rows for 100 shards) | read 1 row plus the pending Redis value |
| What a crash of the buffer or cache loses | nothing | nothing | the likes since the last flush (125,000 in the simulator) |
| Complexity | none | medium: shard choice, summing | medium: a flusher job and a failure plan |
| Good for | normal posts under about 300 likes a second | hot posts that must never lose a like | very hot posts where the database is the limit |

## What the problem is, and why it is hard

Every post shows "1.2M likes" and "8.4M views". A **counter** is a number that goes up (and sometimes down) as things happen. The simplest counter is one column: `UPDATE posts SET like_count = like_count + 1 WHERE id = 42`. It is correct, because the database makes sure two updates never overwrite each other.

That safety is the problem. To be safe, the database **locks** the row: the second update waits until the first has finished. Each update holds the lock for about 2 ms (a thousandth of a second is 1 ms). So one row can finish 1 ÷ 0.002 s = **500 updates a second**. A faster server does not change this; the row is the limit, not the machine.

Look at the whole system first. 1 billion likes a day ÷ 86,400 seconds = about 11,574 likes a second. In the busiest hour, say 5× that: about 57,870 a second. That is easy if the likes are spread over millions of posts. The danger is one post. A famous account posts a photo, and 50,000 people tap in the same second. Everyone needs the same row. 50,000 ÷ 500 = 100× too many. The updates queue, the app gives up after a second, and the post's count stops moving. This is a **hot row** (or **hot key**): one record that gets far more traffic than the rest.

Without any fix you have two bad options: reject most likes, or let the whole database slow down while the queue builds. Nobody wants either. The rest of this note is how to avoid them.

There are really two numbers hiding here:
- The **truth**: who liked what. This must be right, and it never changes after the fact.
- The **display**: the number on the screen. It can be a second old and one in 10,000 off, and no user will notice.

All the designs below keep the truth safe and make the display cheap.

## Step 0: keep the truth in a table

Before any counter, store each like as its own row: the **Likes Table**, with the **primary key** (the column set that must be unique) `(post_id, user_id)`.

| post_id | user_id | created_at |
|---|---|---|
| 9001 | 48213 | 2026-12-15 10:00:01 |
| 9001 | 77120 | 2026-12-15 10:00:01 |

Two things follow:
- A user cannot like twice. `INSERT ... ON CONFLICT DO NOTHING` inserts a new row, or does nothing if it exists, and tells you which one happened (rows inserted: 1 or 0). You count a like only when it says 1. A double tap, a retry after a timeout or a bot loop all become harmless.
- You can always rebuild the count with `SELECT count(*) ...`. That query is far too slow to run on every view of a viral post, which is why we keep a separate counter. But the counter is now only a fast copy, and a copy can be repaired.

Size: each row is about 64 bytes (two 8-byte ids, an 8-byte time, plus index and storage overhead). 1 billion rows a day × 64 bytes = 64 GB a day, or about 23 TB a year. Large, but this is plain append-mostly data that you can **partition** (split into pieces by the post id) like any big table. See [database sharding](/?topic=database-sharding&read).

## Fix 1: sharded counters

A **sharded counter** is one logical count stored in N rows, called **shards**. A write picks one shard at random and adds 1 to it. A read adds all N rows.

| post_id | shard | n |
|---|---|---|
| 9001 | 0 | 512 |
| 9001 | 1 | 497 |
| … | … | … |
| 9001 | 99 | 503 |

The post's count is the **sum** of `n` over its 100 rows. Writes now go to 100 different rows, so 100 locks work in parallel. Capacity is N × 500 a second.

### Following one run (the simulator at 50,000 likes a second)

| Shards | Mean load per shard | Busiest shard | Shards over the 500 limit |
|---|---|---|---|
| 100 | 50,000 ÷ 100 = 500 a second | 576 a second | 41 of 100 |
| 1,000 | 50,000 ÷ 1,000 = 50 a second | 76 a second | 0 of 1,000 |

Here is the catch most people miss. 100 shards give exactly 100 × 500 = 50,000 a second: no spare room. Random picks are never perfectly even (some shards get lucky, some do not), so the busiest one reaches 576, over its limit of 500, and 41 shards are over. With 1,000 shards the mean is 50, the busiest is 76, and every shard has room. **Rule of thumb: size the shards for twice the peak.**

### The cost of shards: reads

To read the count, the database adds N rows. For 1,000 shards, that is 1,000 row reads for one number. You avoid paying it on every view with a **cache**: keep the number in memory for 1 second (a **TTL** (time to live): the time after which a cached value is dropped and fetched again). However many millions look, the database sums the rows at most once a second per post. A count that is 1 second old is invisible at 50,000 likes a second: it moves by about 50,000 between refreshes anyway.

### Do not shard every post

Most posts have 4 likes. Giving each 100 rows wastes space and makes every read 100× more work. Start every post with 1 row. When a post passes about 300 updates a second (60% of the row limit), split its counter into 10 rows, then 100, then 1,000. Reads of old posts stay a single row.

## Fix 2: a Redis buffer

**Redis** is an in-memory data store. `INCR key` adds 1 to a number in memory and returns the result, and one Redis node does about 100k such commands a second. So Redis can take the 50,000 likes a second that a database row cannot.

The design:
1. The API inserts the like into the Likes Table (the truth), then runs `INCR delta:9001` in Redis.
2. Every few seconds, a **flusher** job runs `GETDEL delta:9001` (read the value and delete the key in one step) and adds the whole amount to the database row in a single update.
3. A reader gets the database row, plus the not-yet-flushed value from Redis if it wants an up-to-the-second number.

| Flush every | Likes in one flush at 50,000 a second | Database writes a second | Lost if Redis dies just before the next flush |
|---|---|---|---|
| 1 s | 50,000 × 1 = 50,000 | 1 | up to 50,000 |
| 5 s | 50,000 × 5 = 250,000 | 0.2 (one every 5 s) | up to 250,000 |
| 30 s | 50,000 × 30 = 1.5 million | 0.033 (one every 30 s) | up to 1.5 million |

### What a crash costs, with real numbers

In the simulator, Redis dies at 47.5 s. With a 5 s flush, the last flush ran at 45 s, so the likes from the last 2.5 s were only in memory: (47.5 − 45) × 50,000 = **125,000 likes**. With a 30 s flush the last flush was at 30 s: (47.5 − 30) × 50,000 = **875,000 likes**. The Likes Table still holds all of them, because it was written before Redis. So the damage is a counter that is too low, not lost data. The nightly Reconciler (below) puts it right.

If even a short wrong number is not acceptable, write every like to a **log** first (see [Kafka](/?topic=kafka&read)): a durable, ordered list of events. After a crash you replay the log from the last flush. You pay with more moving parts.

### Shards or buffer?

They solve different halves. Shards make the database take the write rate. The buffer makes the database see fewer writes. Many systems use both: a buffer in front, flushing into a handful of shards.

## The nightly Reconciler

Counters drift: a crash, a bug, a timed-out update that was retried, a shard that fell behind. A **Reconciler** is a job that runs when traffic is low, counts the Likes Table, compares, and overwrites the counter if they differ.

In the simulator at 50,000 likes a second, with a crash and a 5 s flush: the table says 2,375,000 (that is 47.5 s × 50,000), the counter says 2,250,000, so the drift is 125,000 and the Reconciler sets the counter to 2,375,000. With one row at 5,000 a second, 4,500 a second of counter updates fail, so the counter says 23,750 against a truth of 237,500; the nightly job fixes that too, although a real fix is not to run one row there at all.

For huge tables, do not `count(*)` all at once. Recount only posts that changed today, and compare in batches.

## Counting different viewers: HyperLogLog

Likes need one count per user. **Views** often need the number of *different* people who viewed. The same person opening a post five times is one viewer. An exact answer means remembering every viewer id: 1 million viewers × 8 bytes = 8 MB for one post, and you have millions of posts.

A **HyperLogLog** is a structure that estimates "how many different items" in a fixed 12 KB, whatever the real number. How it works, step by step:
1. Hash each viewer id to a number, written in binary. A **hash** turns an input into a number that looks random but is always the same for the same input.
2. Use the first 14 bits to pick one of 2^14 = 16,384 **registers** (small boxes that each hold one number).
3. In the remaining bits, count the **leading zeros** (zeros before the first 1) and add 1. A hash starting with 5 zeros happens about once in 2^5 = 32 hashes. So if a register has seen 5 leading zeros, it has probably seen about 32 different viewers.
4. Each register keeps only the largest such number it has seen. Averaging over 16,384 registers smooths out the luck.

Memory: 16,384 registers × 6 bits = 98,304 bits = 12,288 bytes, which is the "12 KB". The typical error is 1.04 ÷ √16,384 = 1.04 ÷ 128 = **0.81%**.

In the simulator: 1,000,000 viewers gave an estimate of 989,240, an error of −1.08%, using 12,288 bytes instead of 8,000,000. That is 651× smaller. For 4,000 viewers it gave 4,013 (+0.33%); small counts use a different formula (linear counting, based on how many registers are still empty).

Redis has it built in: `PFADD views:9001 user` adds a viewer, `PFCOUNT views:9001` estimates, and `PFMERGE` joins two without counting shared people twice (to get the unique viewers of a whole page's posts, say). It cannot say *who* viewed, and it cannot remove a viewer. If you need either, you need the exact set.

## The code

A sharded counter. A write picks a random shard and creates its row on first use; a read sums the shards.

```javascript
const SHARDS = 100

async function addLike(db, postId) {
  const shard = Math.floor(Math.random() * SHARDS)
  await db.query(
    `INSERT INTO post_counters (post_id, shard, n) VALUES ($1, $2, 1)
     ON CONFLICT (post_id, shard) DO UPDATE SET n = post_counters.n + 1`,
    [postId, shard])
}

async function readCount(db, postId) {
  const { rows } = await db.query(
    'SELECT COALESCE(SUM(n), 0) AS total FROM post_counters WHERE post_id = $1', [postId])
  return Number(rows[0].total)
}
```

`ON CONFLICT ... DO UPDATE` means "if this shard row exists, add 1 to it; if not, create it with 1". `COALESCE(SUM(n), 0)` gives 0 for a post with no rows yet.

The Redis buffer. `like` first inserts the truth row and counts only new likes; `flush` runs every few seconds.

```javascript
async function like(db, redis, postId, userId) {
  const r = await db.query(
    'INSERT INTO likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [postId, userId])
  if (r.rowCount === 1) await redis.incr('delta:' + postId)
}

async function flush(db, redis, hotPostIds) {
  for (const postId of hotPostIds) {
    const delta = Number(await redis.getdel('delta:' + postId))
    if (delta > 0) await db.query('UPDATE posts SET like_count = like_count + $2 WHERE id = $1', [postId, delta])
  }
}
setInterval(() => flush(db, redis, hotPostIds), 5000)
```

`r.rowCount === 1` is the "was this a new like?" check. `5000` is milliseconds, so 5 seconds. If `flush` crashes after `getdel` and before the `UPDATE`, that delta is lost: another reason to keep the Reconciler.

## Where it is used in real systems

- Social apps count likes, reactions and views this way. The details vary, but the pattern (a per-user row as truth, a hot-key buffer or shards, a cached display number) is the common one.
- Google's App Engine datastore documented sharded counters for years as the answer to "one entity can be updated about once a second".
- Netflix describes a "counter abstraction" that offers best-effort and exact counters on top of a log of events.
- Redis HyperLogLog is used for "unique visitors" in many dashboards.

## How to choose

- **Under about 300 updates a second on one counter:** a plain row. Do nothing clever.
- **A few hot posts, and no like may be lost even for a minute:** sharded rows, with a cache in front of reads.
- **Very hot posts, or the database is the bottleneck:** a Redis buffer with a short flush (1 to 5 s), the Likes Table as the truth, and a nightly Reconciler.
- **Unique viewers, millions of posts, 1% error is fine:** HyperLogLog.
- **Unique viewers that must be exact (billing, voting):** store the set of viewer ids, and accept the memory.
- **Money, stock, anything that must never be wrong:** this is not a counter problem; use a transaction on a ledger. See [payment system](/?topic=payment-system&read).

## ⚠️ Critical Mistakes

- **Counting with `count(*)` on every view.** It scans millions of rows for each page view. Keep a counter and cache it.
- **Making the counter the truth.** When a flush fails or Redis restarts, you have nothing to repair it from. Keep one row per like.
- **Adding 1 on every request, not every new like.** A retry then counts twice. Use the unique key and count only when the insert says "new".
- **Sharding exactly to the peak.** 100 shards for 50,000 a second left 41 shards over their limit. Plan for 2×.
- **Sharding every post.** Most posts are quiet and now cost N row reads. Shard only hot ones.
- **A long flush interval without a recovery plan.** A 30 s flush at 50,000 a second can lose 1.5 million likes in a crash.
- **Decrementing without order on unlike.** Delete the like row first, then subtract 1. The other order can leave the count below the table.
- **Using HyperLogLog where you need exactness or removals.** It cannot list or remove viewers.

## Interview Q&As

**Q: Design a scalable like counter** ([Roblox, PracHub](https://prachub.com/interview-questions/design-a-scalable-like-counter))

A: Start with the table: one row per (content, user) with a unique key, so a like counts once. Then say the counter is a fast copy: one row per post is limited to about 500 updates a second by its lock, so shard the hot ones into rows and add them on read, cache the number for 1 second, and recount nightly. Name the trade-off: shown count may be a second old; the truth is never lost.

**Q: Design a like-count system for a large video platform with viral-video bursts** ([Oracle, PracHub](https://prachub.com/interview-questions/design-a-like-count-system-for-a-large-video-platform-with-viral-video-bursts))

A: The burst is the whole question. Say: "Normal videos use one row. A video whose rate passes about 300 a second gets promoted to 10, then 100 shards, or its increments are buffered in Redis and flushed every few seconds. At 50,000 a second that is one database write every 5 seconds instead of 50,000 a second." For the recommendation system, publish like events to a log after the like is stored, so a slow consumer never slows the button.

**Q: Design a distributed multi-user counter** ([Nvidia, PracHub](https://prachub.com/interview-questions/design-a-distributed-multi-user-counter))

A: Pin the requirement first: many clients, each counter is a key, and an increment must not be lost. The single-node answer is an atomic increment. The distributed answer is to split the key's value across shards or nodes, increment locally, and add on read; accept that reads are slightly stale. Say what you give up: a read costs N lookups, so cache it.

**Q: Design a distributed metrics counter** ([Stripe, PracHub, a close variant](https://prachub.com/interview-questions/design-a-distributed-metrics-counter))

A: Metrics tolerate approximation more than likes do. Each server counts locally in memory and sends a total every few seconds (a buffer and flush), so the central store sees servers × 1 writes, not events. Say the consistency story: a server crash loses its last window, and you accept that for metrics. For exact needs, use a log.

**Q: Design a real-time favorites service at scale** ([Roblox, PracHub, a close variant](https://prachub.com/interview-questions/design-a-real-time-favorites-service-at-scale))

A: The extra points here are idempotency and deduplication: the (item, user) unique key. Add a user-facing detail: show the user their own favorite immediately from the table, even if the shared count lags a second.

**Q: Design product page view tracking** ([Uber, PracHub, a close variant](https://prachub.com/interview-questions/design-product-page-view-tracking))

A: Views are events, not a single number. Write each view to a log, count from the log in windows, and use a HyperLogLog for unique viewers. Say exactly what "a view" means (a page open, de-duplicated per user per hour) before you design, since that choice changes the numbers.

**Q: Why not just use `count(*)` on the likes table?**

A: It reads every row for the post. A viral post with 2 million likes means a 2-million-row scan per view, and thousands of views a second. A counter makes the read one row (or N shard rows) and a cache makes it one read a second. Say: "The table is the truth. The counter is the speed."

**Q: What breaks at 10× the load?**

A: 500,000 likes a second on one post. 1,000 shards give 500,000 a second of capacity with no spare room, so go to 2,000 or more, or add the Redis buffer so the database sees a few writes a second. The cost moves to reads: summing 2,000 rows, so the cache and a periodic "rollup" row (a precomputed sum, refreshed every second) matter more.

**Q: How would you test it?**

A: Replay a known set of likes, with duplicates and retries, into the whole pipeline, and check that the counter equals the number of distinct (user, post) pairs. Then kill Redis mid-run and check that the Reconciler restores the exact count. Measure the busiest shard against its limit.

## Related topics

- [Top-K trending](/?topic=top-k-trending&read): counting heavy hitters in a stream with a count-min sketch.
- [Leaderboard](/?topic=leaderboard&read): ranks kept in Redis sorted sets.
- [Bloom filter](/?topic=bloom-filter&read): another small structure that trades exactness for memory.
- [Database sharding](/?topic=database-sharding&read): how to split data across machines.
- [Distributed cache](/?topic=distributed-cache&read): the 1-second cache that hides read cost.
- [Rate limiter](/?topic=rate-limiter&read): counters again, this time to say "no".

## Sources

- Redis documentation: [HyperLogLog](https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/) (12 KB per key, standard error 0.81%) and the `INCR` and `GETDEL` commands.
- Philippe Flajolet, Éric Fusy, Olivier Gandouet and Frédéric Meunier, "HyperLogLog: the analysis of a near-optimal cardinality estimation algorithm", 2007.
- Google Cloud documentation, "Sharding counters" (Datastore).
- Netflix Technology Blog, "Netflix's Distributed Counter Abstraction".
- Reported questions: [Roblox, scalable like counter](https://prachub.com/interview-questions/design-a-scalable-like-counter), [Oracle, viral-video like counts](https://prachub.com/interview-questions/design-a-like-count-system-for-a-large-video-platform-with-viral-video-bursts), [Nvidia, distributed multi-user counter](https://prachub.com/interview-questions/design-a-distributed-multi-user-counter), [Stripe, distributed metrics counter](https://prachub.com/interview-questions/design-a-distributed-metrics-counter), [Roblox, favorites service](https://prachub.com/interview-questions/design-a-real-time-favorites-service-at-scale), [Uber, product page view tracking](https://prachub.com/interview-questions/design-product-page-view-tracking).
- The simulator in this topic: one post, rates of 200, 5,000 and 50,000 likes a second, a seeded random shard choice and a real HyperLogLog, run in the browser.

## Why This Matters

Every product has a number that goes up: likes, views, stock sold, requests served. The first version is always one row, and it works until the day something goes viral. Knowing that a row has a speed limit, and that the count you show and the data you keep are two different things, turns that day from an outage into a config change.
