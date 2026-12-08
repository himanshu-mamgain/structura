# Top-K Trending: Heavy Hitters in a Stream

> 💡 **TL;DR**: A **top-K service** answers "which K items were used the most, right now?" for a stream of events, such as the 10 most-used hashtags in the last hour. Counting every item exactly needs memory for every different item, and there can be millions. A **count-min sketch** (a small, fixed grid of counters) counts approximately in a few KB. Each item adds 1 in several places, and its count is read back as the smallest of those places. A sketch can only guess too high, never too low, so a truly popular item is never missed. A **heavy hitter** is an item used far more than most. A small list of K candidates remembers the winners, workers send their lists to a merger every few seconds, and an hourly exact recount corrects any drift.

## At a glance

| | Exact hash map | Count-min sketch + candidate list | Sample the stream |
|---|---|---|---|
| Memory for 5 million different hashtags | about 320 MB (5 million × 64 bytes) | about 544 KB (a fixed grid) | small, but you choose how small |
| Can it be wrong? | No | Yes, counts are too high by a small amount | Yes, both too high and too low |
| Can it miss a truly popular item? | No | No, because it never counts too low | Rarely, but it can |
| Merge two workers | Add the maps, which is slow and big | Add the grids cell by cell, which is fast | Combine the samples |
| Delete or expire old data | Remove the keys | Drop a whole old sketch | Drop old samples |
| Good for | Small sets, or reports that must be exact | Huge streams, many workers | Quick estimates of rough trends |

## What the problem is, and why it is hard

A social app has a "Trending" box. People post about 300 million hashtags a day. That is 300 million ÷ 86,400 seconds = about 3,472 posts a second on average, and about 10,400 a second at 3× the average. The box must show the 10 most-used hashtags of the last hour and refresh every 10 seconds.

The easy answer is a **hash map** (a table from a key to a number) from hashtag to count. For each post you do `count[tag] += 1`. When asked, you sort and take 10. This is exact. It fails at scale for two reasons:
- **Memory.** An hour can have 5 million different hashtags. At about 64 bytes each (the text, the count and the map's own overhead), that is 5 million × 64 = 320 MB, on every worker, rebuilt every hour.
- **One machine is not enough.** At 10,400 posts a second you need many workers. If posts are spread over workers, each worker holds part of every count, and you must add them all up to know anything.

The good news is you don't need every count. You need the few that are large. Those are the **heavy hitters**. If a tag has 19,000 uses and the 10th place has 2,000, being off by 10 changes nothing. That is the idea behind the sketch.

## What a count-min sketch is

A **sketch** is a data structure that keeps a summary of a stream in a small, fixed size. The **count-min sketch** is a grid of counters with **d rows** and **w columns**, all starting at 0. It has one hash function per row. A hash function turns any text into a number, and the same text always gives the same number.

- **To add an item**, for each row i, hash the item to a column and add 1 to that counter. That is d counters changed.
- **To ask for an item's count**, look at the same d counters and take the **smallest**.

Why the smallest? Many items share each counter, so a counter holds the item's own count plus everyone who landed there too. Every counter is therefore at least the true count. The counter with the least company is the closest. So the estimate is never below the truth: it only overcounts.

### A tiny worked example

Take d = 3 rows and w = 6 columns. Three posts for `#ipl`, two for `#nasa` and one for `#f1` arrive. Say the hashes send each tag to these columns (counting from 0):

| Tag | Row 0 column | Row 1 column | Row 2 column |
|---|---|---|---|
| `#ipl` (3 posts) | 1 | 4 | 2 |
| `#nasa` (2 posts) | 1 | 0 | 5 |
| `#f1` (1 post) | 3 | 4 | 2 |

The counters end up as:
- Row 0: column 1 = 3 + 2 = 5 (`#ipl` and `#nasa` collide), column 3 = 1.
- Row 1: column 0 = 2, column 4 = 3 + 1 = 4 (`#ipl` and `#f1` collide).
- Row 2: column 2 = 3 + 1 = 4 (`#ipl` and `#f1` collide), column 5 = 2.

Now the estimates:
- `#ipl` = min(5, 4, 4) = **4**. The truth is 3, so it is 1 too high.
- `#nasa` = min(5, 2, 2) = **2**. Exact, because two of its counters had no company.
- `#f1` = min(1, 4, 4) = **1**. Exact, because row 0 had no collision.

More rows (d) means more chances that one counter is clean. More columns (w) means fewer collisions.

### How big, and how wrong

You choose two numbers:
- **ε (epsilon)**: how much error you accept, as a fraction of the stream. Use w = ⌈e ÷ ε⌉ columns, where e is 2.718.
- **δ (delta)**: the chance you accept of being worse than that. Use d = ⌈ln(1 ÷ δ)⌉ rows.

The promise is: with probability 1 − δ, an estimate is at most ε × N too high, where N is the number of posts counted.

For one hour of the real service: N = 300 million ÷ 24 = 12.5 million posts. Take ε = 0.0001 and δ = 0.01 (1%):
- w = ⌈2.718 ÷ 0.0001⌉ = 27,183 columns
- d = ⌈ln(100)⌉ = ⌈4.6⌉ = 5 rows
- counters = 27,183 × 5 = 135,915, at 4 bytes each = **543,660 bytes, about 544 KB**
- error = 0.0001 × 12.5 million = **1,250 too high at most**

The hashtag in tenth place has hundreds of thousands of uses in an hour, so 1,250 does not change the list. Compare 544 KB with 320 MB for the exact map.

## Why a sketch alone isn't enough: the candidate list

A sketch answers "how many times was `#ipl` used?" but you must name `#ipl` first. It can't list its tags, because it stored none. So each worker also keeps a **top-K heap** (a small structure that holds the K best items and quickly finds the smallest one). After each post:

1. Add 1 to the tag's d counters.
2. Read its estimate.
3. If the tag is already in the list, update its number. If the list has fewer than K tags, add it. Otherwise, if the estimate beats the smallest number in the list, swap the tag in for it.

A worker's memory is the sketch plus K tags, which is fixed. This pair is the classic way to find heavy hitters. Other algorithms give the candidate list without a sketch: **Space-Saving** and **Misra-Gries** keep K counters and replace the smallest one when a new tag arrives.

## The pipeline

1. A post goes to the API, which writes one event per hashtag to **Kafka** (a log that stores events in order, split into partitions). The event key is the hashtag.
2. Kafka sends all events with the same key to the same partition. One **counter worker** reads each partition, so each tag is counted in one place.
3. Every 10 seconds, each worker sends its top-K list to the **merger**. The merger joins the lists, keeps the K biggest, and writes them to **Redis** (an in-memory key-value store).
4. A reader gets the trending list with one Redis read.
5. Every hour, a **batch job** reads the same events from Kafka again, counts exactly into a columnar store (a database laid out by column, good for big sums), and fixes the cached list.

This is the common fast path and slow path pattern: the fast path gives an approximate answer in seconds, and the slow path gives the exact answer later.

## Following one run in the simulator

The simulator makes 200,000 posts over 20,000 possible tags (a few tags are very common and most are rare), counts them exactly, and again with a sketch of d = 4 rows. The default is 4 workers, w = 1,000, split by hashtag.

| What happened | Number |
|---|---|
| Posts per worker | 59,006, 41,133, 41,098 and 58,763 |
| `#worldcup` sent to worker | hash mod 4 = 3 |
| Its 4 counters | 19,281, 19,302, 19,286 and 19,297 |
| Estimate = the smallest | 19,281 (the true count is 19,273, so 8 too high) |
| True top 10 found | 10 of 10, in the right order |
| Largest overcount | 10 |
| Sketch memory per worker | 4 × 1,000 × 4 bytes = 16,000 bytes |
| Exact map for the same tags | 16,884 tags × about 64 bytes = 1,080,576 bytes |

Now change one setting at a time:

| Change | Result |
|---|---|
| One worker, w = 50 | Found 1 of the true top 10, and the largest overcount was 21,089. With only 50 columns, hundreds of tags share every counter. |
| One worker, w = 200 | Found all 10; the largest overcount was 563. |
| One worker, w = 1,000 | Found all 10; the largest overcount was 106. |
| One worker, w = 5,000 | Found all 10; the largest overcount was 13. |
| Flat tags, 4 workers, split at random, merge top-K lists | Found all 10, but one tag was 242 too low. |
| Flat tags, 4 workers, split at random, add the sketches | Found all 10; the largest overcount was 179 and nothing was too low. |

The bound for w = 1,000 and N = 200,000 is (e ÷ 1,000) × 200,000 = 544. The measured errors are far below it, because the bound is the worst case.

## Merging many workers

There are three ways to split work, and they behave differently.

**Split by hashtag.** The event key is the tag, so one tag is only ever on one worker. The merger joins the lists. No count is split, so nothing is lost. This is the best default. Its weakness is a **hot key**: one tag with half the traffic overloads one partition. Fix it by adding a random number from 0 to 3 to the key of the few known hot tags, and adding the 4 sub-counts in the merger.

**Split at random, merge the top-K lists.** Each worker sees a quarter of every tag. A tag near the edge of the top 10 may be kept by one worker and dropped by another. The merger then adds only the lists that kept it, and the dropped worker's share is lost. This is the one way to get a count that is too low. The simulator shows one tag 242 too low with flat tags.

**Split at random, add the sketches.** A sketch is just counters, so adding two cell by cell gives exactly the sketch you would have got from both streams together. Then you ask the merged sketch for each tag that any worker kept. This loses nothing. It costs w × d additions per merge, 4,000 in the simulator, or 135,915 for the real sizing, and the network trip to move each sketch.

## Trending means recent: time windows

"Top 10 of all time" is not trending. You need the last hour. You can't remove one post from a sketch cleanly, because you don't know which counters it shares. So you keep **one sketch per minute**. The last hour is the sum of the last 60 minutes' estimates. Forgetting a minute means deleting its sketch.

- 60 sketches at 544 KB each is 60 × 544 KB = 32.6 MB per worker.
- "Last 5 minutes" uses the last 5 of those same sketches.
- A true "trending" (rising fast) score compares this window with the same window earlier, for example now ÷ the hour before. A tag that always has 1,000 uses is popular, not trending.

## The code

The first block is a sketch with a candidate list. `col` is the double hashing trick: two hash numbers, `h1` and `h2`, give a different column for every row, as `(h1 + i × h2) mod w`. The estimate is the minimum over rows.

```javascript
class CountMin {
  constructor(w, d) {
    this.w = w; this.d = d
    this.rows = Array.from({ length: d }, () => new Uint32Array(w))
  }
  col(h1, h2, i) { return (h1 + i * h2) % this.w }
  add(h1, h2) { for (let i = 0; i < this.d; i++) this.rows[i][this.col(h1, h2, i)]++ }
  estimate(h1, h2) {
    let m = Infinity
    for (let i = 0; i < this.d; i++) m = Math.min(m, this.rows[i][this.col(h1, h2, i)])
    return m
  }
}
```

The next block adds sketches from several workers cell by cell, then asks the sum about every tag any worker kept. It is what the "add the sketches" option does.

```javascript
function mergeSketches(sketches) {
  const out = new CountMin(sketches[0].w, sketches[0].d)
  for (const s of sketches)
    for (let i = 0; i < s.d; i++)
      for (let c = 0; c < s.w; c++) out.rows[i][c] += s.rows[i][c]
  return out
}
```

Redis has the same idea built in with its probabilistic module. `CMS.INITBYPROB` makes a sketch from an error and a probability. `TOPK.RESERVE` makes a top-K list, and `TOPK.ADD` and `TOPK.LIST` use it. The first line below asks for K = 10 with a 2,000-column, 7-row sketch and a decay of 0.9 (older counts fade).

```bash
TOPK.RESERVE trending:hour 10 2000 7 0.9
TOPK.ADD trending:hour "#worldcup" "#ipl"
TOPK.LIST trending:hour
```

## Where it is used in real systems

- **Trending topics** on social apps, and **top searches** on search engines.
- **Network monitoring**: finding the few IP addresses that send most of the traffic, such as a flood from one source.
- **Databases**: counting how often keys are read, to find hot keys.
- **Streaming engines** such as Flink, and probabilistic modules such as Redis's, ship sketches.

## How to choose

- **Fewer than about a million distinct items, and one machine:** use a plain hash map. It is exact and simple.
- **Many items, or many workers:** use a count-min sketch with a candidate list.
- **You only need to know if an item has been seen, not how many times:** use a [Bloom filter](/?topic=bloom-filter&read).
- **You need the exact numbers, for money or reports:** count exactly in batch, as the hourly recount does. Use the fast list only for display.
- **You need a rank for every user, not only the top:** use a Redis sorted set, as in the [leaderboard](/?topic=leaderboard&read).
- **Choose w from the error you accept** and d from the confidence you want. Start with ε = 0.0001 and δ = 1%, then test against the exact recount.

## ⚠️ Critical Mistakes

1. **Merging only the top-K lists when posts are split at random.** A worker that dropped a tag adds nothing for it, so counts come out too low. Split by tag, or add the sketches.
2. **Using a sketch with no candidate list.** You can ask about a tag, but you can't ask "which tags are biggest". Keep K candidates.
3. **Making the sketch too narrow.** At w = 50 for 200,000 posts, only 1 of the true top 10 was found. Size it from ε, not by feel.
4. **Trying to subtract old posts.** Counters are shared, so you can't. Use one sketch per minute and drop the oldest.
5. **Believing the list is exact.** It can be slightly high and in a slightly wrong order near the edge. Show it as "trending", and use the batch recount for exact numbers.
6. **One partition for a very hot tag.** Salt the key of known hot tags.
7. **Counting spam.** A bot that posts one tag a million times takes first place. Count one use per account per tag per minute.

## Interview Q&As

**Q: Design a Real-Time Trending Hashtags System** ([Meta, PracHub](https://prachub.com/interview-questions/design-a-real-time-trending-hashtags-system))

A: Say the plan in one breath: a stream, partitioned by hashtag, counted per minute in a count-min sketch with a small top-K list, merged every 10 seconds into Redis, and corrected by an hourly exact recount. Then give numbers: 300 million uses a day is about 3,472 a second, and a sketch of w = 27,183 and d = 5 is about 544 KB. Name the trade-off: the list can be slightly high but never misses a heavy hitter.

**Q: Design a top K trending items service** ([Meta, PracHub](https://prachub.com/interview-questions/design-a-top-k-trending-items-service))

A: The question is about real-time ingestion, distributed counting, and exact versus approximate. Give both: an exact hash map is right for a small set, and a sketch is right when distinct items run into millions. Say how you merge: split by key, so the merge is a join, or add the sketches. Then say where exact numbers come from: the batch job.

**Q: Design a Top-K trending service** ([eBay, PracHub](https://prachub.com/interview-questions/design-a-top-k-trending-service))

A: The items can be hashtags, products or search queries, so keep the pipeline general: key = the item id. Cover the window (one sketch per minute), the cache (Redis, refreshed every 10 seconds) and failure (replay from Kafka). Add what you would measure: how often the fast top 10 matches the batch top 10.

**Q: Design Top K ranking system** ([LinkedIn, PracHub](https://prachub.com/interview-questions/design-top-k-ranking-system))

A: The report names staleness as a constraint. State it: the list is at most 10 seconds old on the fast path, and at most an hour old for the exact version. Show a "computed at" time in the cache so you can alert if the merger stops.

**Q: Why does a count-min sketch only overcount?**

A: Every counter holds the item's own count plus every other item that hashed there. So each counter is at least the true count, and the smallest is the closest. Say this in the interview: "It never underestimates, so a real heavy hitter is never missed. The cost is false entries near the edge of the list."

**Q: What breaks at 10× the load?**

A: At about 104,000 posts a second, add partitions and workers: each worker's sketch stays the same size. A single hot tag is the real risk. Salt its key into 4 parts and add the parts in the merger. Check consumer lag in Kafka: if it grows, the list goes stale.

**Q: How do you test it?**

A: Replay a known hour into both the sketch pipeline and the exact counter. Check that all of the true top 10 appear, and that no estimate is above the true count by more than ε × N. Do that in the hourly batch job, and alert if fewer than 9 of 10 match.

## Related topics

- [Bloom filter](/?topic=bloom-filter&read): another small structure that trades exactness for memory.
- [Kafka](/?topic=kafka&read): the log that partitions the stream and lets you replay it.
- [Twitter timeline](/?topic=twitter-timeline&read): where the hashtag posts come from.
- [Leaderboard](/?topic=leaderboard&read): exact ranks with Redis sorted sets.
- [Ad click aggregator](/?topic=ad-click-aggregator&read): exact counting in windows, for billing.

## Sources

- Graham Cormode and S. Muthukrishnan, "An Improved Data Stream Summary: The Count-Min Sketch and its Applications", 2005.
- Ahmed Metwally, Divyakant Agrawal and Amr El Abbadi, "Efficient Computation of Frequent and Top-k Elements in Data Streams" (Space-Saving), 2005.
- [Redis probabilistic: Top-K and Count-min sketch](https://redis.io/docs/latest/develop/data-types/probabilistic/): commands `TOPK.*` and `CMS.*`.
- Reported questions: [PracHub, Meta, trending hashtags](https://prachub.com/interview-questions/design-a-real-time-trending-hashtags-system), [PracHub, Meta, top K trending items](https://prachub.com/interview-questions/design-a-top-k-trending-items-service), [PracHub, eBay](https://prachub.com/interview-questions/design-a-top-k-trending-service), [PracHub, LinkedIn](https://prachub.com/interview-questions/design-top-k-ranking-system).
- The simulator in this topic: 200,000 generated posts, 20,000 tags, measured in the browser.

## Why This Matters

Many systems must find "the few big ones" in a stream they can't store: trending tags, top searches, hot database keys, the IP addresses behind an attack. A count-min sketch gives you that in a few hundred KB, merges across machines by simple addition, and never misses a real heavy hitter. Knowing when to use it, and when to fall back to an exact count, is what an interviewer wants to hear.
