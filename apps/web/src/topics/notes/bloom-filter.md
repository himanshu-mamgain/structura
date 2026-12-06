# Bloom Filter: Skip Lookups for Things That Don't Exist

> 💡 **TL;DR**: A **Bloom filter** is a small array of bits that answers one question, "is this key in my set?", with either **"definitely not"** or **"maybe"**. It never forgets a key you added, so "definitely not" is always right. It can be wrong the other way: it may say "maybe" for a key you never added. That wrong "maybe" is called a **false positive**. In return it is tiny: it stores bits, not keys. About 10 bits a key gives about a 1% false positive rate, so 10 million usernames fit in about 12 MB. You put it in front of something expensive, such as a database or a file on disk. Then most lookups for keys that don't exist are answered from memory, and only the "maybe" ones go on.

## At a glance

| | Bloom filter | Exact set in memory (hash set) | Ask the database every time |
|---|---|---|---|
| Answer for a key that was added | "maybe" (always) | "yes" | "yes" |
| Answer for a key that was not added | "definitely not" (about 99% of the time at 10 bits a key) or "maybe" (a false positive) | "no" | "no" |
| Memory for 10 million usernames | about 12 MB | about 640 MB (10 million × 64 bytes) | none (on the server) |
| Cost of one check | k memory reads, in microseconds | one memory read | a network trip, about 1 ms |
| Delete a key | No, not in a plain filter | Yes | Yes |
| Good for | Skipping reads for keys that mostly don't exist | Small sets that fit in memory | Anything, if the load is low |

## What a Bloom filter is, and why it exists

A sign-up form asks "is this username taken?" as you type. Most of the answers are "no", because most names people try are free. Each "no" still costs a read on the database. A bot that sends random names makes this worse: every request misses, every request reaches the database, and the database gets busy answering "no" to millions of questions.

You could keep every username in a hash set in memory. But 10 million names at about 64 bytes each is 640 MB, on every server. A Bloom filter, named after Burton Bloom, who described it in 1970, gives up certainty to save memory. It does not store the names at all. It stores a few bits per name.

Without it, you read the database for every missing key. With it, about 99 in 100 missing keys are answered from memory. The 1 in 100 that slips through is just one extra read, and the answer is still correct, because the database has the final say.

## How it works underneath

A Bloom filter has two parts:
- an array of **m bits**, all 0 at the start;
- **k hash functions**. A hash function turns any text into a number. The same text always gives the same number.

**To add a key**, hash it k times. Each hash gives a position from 0 to m − 1. Set those k bits to 1.

**To check a key**, hash it the same way and read the k bits:
- if any bit is 0, the key was never added (adding it would have set that bit): **definitely not**;
- if all k bits are 1, the key was probably added, but other keys may have set those same bits: **maybe**.

A bit is never set back to 0, so a key that was added always finds all its bits at 1. That is why there are no false "definitely not" answers.

Real filters need k different hash functions. The usual trick, called **double hashing**, computes just two hashes, h1 and h2, and uses position i = (h1 + i × h2) mod m for i = 0, 1, …, k − 1. This is what the simulator and the code on this page do.

### A tiny worked example

Use a filter with m = 32 bits and k = 3. Add two usernames. The positions come from the real hash code in this topic:

| Step | Key | h1 | h2 | The 3 positions: (h1 + i × h2) mod 32 | What happens |
|---|---|---|---|---|---|
| Add | `vikram48213` | 2237916081 | 923221525 | 17, 6, 27 | set bits 6, 17, 27 |
| Add | `ananya7` | 722110106 | 1223863145 | 26, 3, 12 | set bits 3, 12, 26 |
| Check | `ghost7731` | 2015366462 | 2535441083 | 30, 25, 20 | bit 30 is 0: **definitely not** |
| Check | `sneha15` | 2066117557 | 3000661841 | 21, 6, 23 | bit 21 is 0: **definitely not** |
| Check | `guest114` | n/a | n/a | 27, 6, 17 | all three are 1: **maybe**, but it was never added: a **false positive** |

After the two adds, 6 of 32 bits are 1. The key `guest114` happens to land exactly on the bits `vikram48213` set. The filter can't tell them apart, so the database must decide. Because the filter only keeps bits, it can't say which key set them.

## How often is it wrong? The formula

After adding n keys with k hashes into m bits, a given bit is still 0 with probability about e^(−kn/m) (e is 2.718…, the base of the natural logarithm). So the chance that all k bits of a key that was never added are 1 is:

**p ≈ (1 − e^(−kn/m))^k**

Worked through for n = 100k usernames, m = 1 million bits (10 bits a key) and k = 7:
- kn/m = 7 × 100k ÷ 1 million = 0.7;
- e^(−0.7) = 0.4966, so the chance a bit is 1 is 1 − 0.4966 = 0.5034 (about half the array is 1);
- p = 0.5034^7 = 0.0082, which is **0.82%**.

We measured it with the real filter from the simulator: 20,000 names nobody has, and 168 came back "maybe". That is 0.84%, within noise of 0.82%.

| Bits per key (m ÷ n) | k = 1 | k = 3 | k = 7 | k = 11 |
|---|---|---|---|---|
| 4 | 22.4% | 14.5% | 25.7% | 47.5% |
| 8 | 12.1% | 3.0% | 2.2% | 3.9% |
| 10 | 9.6% | 1.8% | 0.84% | 1.2% |
| 16 | 6.2% | 0.46% | 0.10% | 0.07% |

Each cell is the measured false positive rate for 20,000 unknown names against 100k stored names. Read two things from it. More bits per key always helps. And more hashes help only up to a point: at 4 bits a key, k = 3 is better than k = 7, because too many hashes fill the array with 1s.

### Choosing m and k

Given the number of keys n and the rate p you accept:
- **m = −n × ln(p) ÷ (ln 2)²** bits (ln is the natural logarithm; ln 2 = 0.693, so (ln 2)² = 0.4805);
- **k = (m ÷ n) × ln 2** hashes, rounded.

For n = 10 million and p = 1% (0.01): ln(0.01) = −4.605, so m = 10 million × 4.605 ÷ 0.4805 = 95.85 million bits. That is 95.85 million ÷ 8 = 11.98 million bytes, about 12 MB, or 9.585 bits a key. Then k = 9.585 × 0.693 = 6.64, so use 7.

| Keys (n) | False positive rate (p) | Bits per key | Hashes (k) | Memory |
|---|---|---|---|---|
| 10 million | 1% | 9.585 | 7 | about 12 MB |
| 10 million | 0.1% | 14.38 | 10 | about 18 MB |
| 1 billion | 1% | 9.585 | 7 | about 1.2 GB |

At that size, the usernames themselves, at 10 bytes each, would be 10 GB. A 10× saving is the point: the filter doesn't depend on how long the keys are.

## Following one request through

The design: the API server holds a filter of every username. A nightly **Filter Builder** job rebuilds it and saves it as a file (a snapshot) in object storage, which is cloud storage for files, such as Amazon S3 (Simple Storage Service). Servers load it at start-up.

Use the simulator's default: 100k usernames, 10 bits each (m = 1 million bits, 125,000 bytes), k = 7.

| Step | What happens |
|---|---|
| 1 | The client asks `GET /users/vikram48213`. |
| 2 | The API server hashes the name twice and works out 7 positions: 778746, 88001, 397256, … |
| 3 | It reads those 7 bits. They were set when this name was added, so all are 1: **maybe**. |
| 4 | Only now does it run `SELECT 1 FROM users WHERE username = 'vikram48213'`. One row: answer 200. |
| 5 | A different client asks `GET /users/ghost7731`. Its 7 bits include a 0. The answer is 404 with no database read. |

Now 20,000 bot requests for unknown names: with the filter, 168 reach the database. Without it, 20,000 do. That is 99.2% fewer reads, at the cost of 125 KB of memory.

## The code

The first block is a complete Bloom filter. The constructor works out m and k from n and p, `add` sets the k bits, and `mightContain` returns false the moment it sees a 0.

```js
const filter = new BloomFilter(10_000_000, 0.01) // m = 95,850,584 bits (12 MB), k = 7
filter.add('vikram48213')
filter.mightContain('vikram48213') // true
filter.mightContain('ghost7731')   // almost always false
```

The API route uses the filter first, and the database only for "maybe":

```js
if (!filter.mightContain(name)) return res.sendStatus(404) // no DB read
const { rowCount } = await db.query('SELECT 1 FROM users WHERE username = $1', [name])
res.sendStatus(rowCount ? 200 : 404)
```

The second line is the exact check: a 404 from here was a false positive, or a deleted user. Sign-up must also call `filter.add(name)`, which the topic's code shows.

In production you often don't write the filter yourself. **Redis** (an in-memory database) has a module called **RedisBloom** with ready-made commands: `BF.RESERVE users:bloom 0.01 10000000` makes a filter for 10 million names at 1%, `BF.ADD` adds a key, and `BF.EXISTS` checks one.

## Where it is used in real systems

- **Databases that store data in sorted files on disk.** Cassandra and RocksDB use a design called an **LSM tree** (log-structured merge tree): new writes go to memory, then are flushed as immutable sorted files on disk. A read for one key might have to look in many files. Each file has its own Bloom filter, so a read skips every file that says "definitely not". This is the biggest real-world use.
- **Cache penetration.** An attacker asks for random keys that are neither in the cache nor in the database, so each request reaches the database. A filter of valid keys in front of the cache rejects them. See [Distributed cache](/?topic=distributed-cache&read).
- **Web crawlers.** A crawler asks "have I seen this URL?" for billions of URLs. A filter is far smaller than a list of URLs. A false positive means one page is skipped, which is fine. See [Web crawler](/?topic=web-crawler&read).
- **Username or email checks**, **recommendation "already seen" lists**, and **safe-browsing checks** (a browser checks a small local filter of bad URLs, and asks the server only on a "maybe").

## How to choose

- **Is the key space mostly misses?** If most lookups find the key, a filter saves almost nothing. It pays off when most lookups are for keys that are absent.
- **Is a wrong "maybe" cheap?** One extra read is fine. If a false "maybe" would cause harm, don't use it as the final answer.
- **Do you need to delete keys?** A plain filter can't. Choose a **counting Bloom filter** (a small counter per slot instead of one bit, so you can subtract; about 4 times the space), or a **cuckoo filter** (stores a short fingerprint of each key, supports delete, and often uses less space below 3% false positives), or rebuild on a schedule.
- **Does the set grow without a limit?** A plain filter is sized for n keys. Past that, the false positive rate climbs. Use a **scalable Bloom filter** (a chain of filters, each larger than the last) or rebuild with a bigger m.
- **Does the whole set fit in memory as an exact set?** If 10 MB is enough for a hash set, use the hash set: no false positives.

## ⚠️ Critical Mistakes

- **Forgetting to add new keys.** If a sign-up writes to the database but not the filter, the new user's bits are missing and the filter says "definitely not" for a real user. This is the only way to get a false negative. In the simulator, choose "User signed up after the build (filter not updated)".
- **Trusting "maybe".** "Maybe" means "check the real store". Returning "found" on a "maybe" is wrong about 1% of the time.
- **Trying to delete.** You can't clear a key's bits, because other keys share them. Clearing would turn other keys' answers into false "definitely not". Rebuild the filter instead.
- **Under-sizing.** If you plan for 1 million keys and add 5 million, the array fills with 1s and nearly every check says "maybe". The filter still works, but protects nothing. Watch the fill ratio (the share of bits set); about 50% is the healthy point for the best k.
- **Weak or correlated hashes.** If the hashes are poor, bits clump and the false positive rate is higher than the formula. Use a well-mixed hash, such as MurmurHash, and check the measured rate.
- **Using more hashes "to be safe".** More hashes fill the array faster. At 10 bits a key, k = 11 gave 1.2% against 0.84% for k = 7.

## Interview Q&As

**Q: Why can a Bloom filter give a false positive but never a false negative?**
A: Adding a key sets its k bits to 1, and bits are never set back to 0. So a key that was added always finds all k bits at 1: "maybe". A key that was never added can find all its bits at 1 only by chance, because other keys set them. That chance is the false positive rate. Say this in the interview: "a 0 is proof, a 1 is only a hint."

**Q: How do you size a filter for 1 billion keys and a 0.1% false positive rate?**
A: m = −n × ln(p) ÷ (ln 2)² = 1 billion × 6.908 ÷ 0.4805 = 14.38 billion bits, which is about 1.8 GB (14.38 billion ÷ 8). That is 14.38 bits a key. k = 14.38 × 0.693 = 9.97, so use 10 hashes. If that is too big for one machine, split the keys across machines by hash, each holding its own filter.

**Q: How would you delete a key?**
A: A plain filter can't, because other keys share the bits. Options: a counting Bloom filter (each slot is a small counter, add increments and delete decrements, about 4 times the space), a cuckoo filter (stores fingerprints and supports delete), or a periodic rebuild from the source of truth. For a "taken usernames" check, a rebuild is usually enough: a deleted name just costs one wasted database read until the next build.

**Q: The set keeps growing. What happens?**
A: The false positive rate rises as the array fills. At 10 bits a key and k = 7, it is 0.82% at 100% of planned capacity, but at twice as many keys (5 bits a key) it is about 14%, and at 2.5 times as many (4 bits a key) it is 26%. Fixes: size for future growth, rebuild with a bigger m, or use a scalable Bloom filter that adds a new, larger filter when the last is full.

**Q: Where would you use one to stop cache penetration?**
A: In front of the cache and database for ID lookups. Load the filter with every valid ID. A request for an ID that fails the filter gets 404 at once, without touching Redis or the database. Random-key attacks then cost about 1% of their original load. Also set bits when new rows are created.

**Q: Why not just a hash set, or a cuckoo filter?**
A: A hash set has no false positives, but it stores the keys: 10 million 64-byte names is 640 MB against 12 MB. If you can afford that, use the set. A cuckoo filter supports delete and, at low false positive rates, is often smaller than a Bloom filter, but it is more complex, and inserts can fail when it is nearly full. Bloom filters are simple, fast, and well supported.

**Q: How would you test it?**
A: Build it with known keys and check that every one says "maybe" (no false negatives, ever). Then check 100k keys you know are absent and compare the measured false positive rate with the formula. They should agree within noise. In production, count "maybe" answers that the database rejects: that is the real false positive rate.

## Related topics

- [Distributed cache](/?topic=distributed-cache&read): the filter guards the cache and database from keys that don't exist.
- [Key-value store](/?topic=key-value-store&read): LSM-tree stores keep a filter per file.
- [Web crawler](/?topic=web-crawler&read): remembering billions of seen URLs.
- [Consistent hashing](/?topic=consistent-hashing&read): another use of hashing to spread keys.
- [Database sharding](/?topic=database-sharding&read): split a huge filter by key range or hash.

## Sources

- Burton H. Bloom, "Space/Time Trade-offs in Hash Coding with Allowable Errors", Communications of the ACM, 1970.
- Adam Kirsch and Michael Mitzenmacher, "Less Hashing, Same Performance: Building a Better Bloom Filter" (the double-hashing trick), 2006.
- [RedisBloom documentation](https://redis.io/docs/latest/develop/data-types/probabilistic/bloom-filter/): BF.RESERVE, BF.ADD, BF.EXISTS.
- [awesome-database-learning: Bloom Filter](https://github.com/pingcap/awesome-database-learning#bloom-filter): links only.
- The simulator in this topic: 100k generated usernames, 20k unknown names, measured in the browser.

## Why This Matters

Many systems spend most of their time answering "no": no such user, no such file, no such page. A Bloom filter turns those answers from a network trip into a few memory reads, using a tenth of the memory of the keys themselves. It is a small idea that shows up inside databases, caches, crawlers and browsers, and interviewers like it because it tests whether you can reason about a trade-off with real numbers: accept a 1% wrong "maybe", and save 99% of the reads.
