# Storage Engines: B-Tree vs LSM-Tree

> 💡 **TL;DR**: A **storage engine** is the part of a database that decides how rows are laid out on disk and how they are found again. Two designs dominate. A **B-tree** keeps rows in sorted 8 KB **pages** (fixed-size blocks) and changes a page **in place**. An **LSM** (log-structured merge) **tree** keeps new rows in a sorted table in memory, writes it out as an **SSTable** (sorted string table: an immutable file of sorted rows), and merges files in a background job called **compaction**. Both first write each change to a **write-ahead log** (WAL), a file you only append to, so a crash loses nothing. The B-tree gives one predictable read and pays on writes; the LSM-tree gives cheap sequential writes and pays on reads and compaction. The price of each is measured as **write amplification** (bytes written to disk ÷ bytes the user wrote), **read amplification** (disk reads per lookup) and **space amplification** (bytes on disk ÷ bytes of live data).

## At a glance

All numbers come from the Structura simulator: a table of 20,000 rows of 128 bytes, then 40,000 writes. Each row of the table is one engine; each column says what that engine costs.

| Engine (what it is) | Write amplification, random keys | Write amplification, increasing keys | Disk reads, key exists | Disk reads, key missing | Space amplification |
|---|---|---|---|---|---|
| B-tree (update 8 KB pages in place) | 6.8× | 2.0× | 1 | 1 | 1.46× |
| LSM-tree, leveled compaction, Bloom filters on | 10.2× | 2.0× | 1.02 | 0.04 | 1.11× |
| LSM-tree, leveled compaction, Bloom filters off | 10.2× | 2.0× | 3.60 | 3.75 | 1.11× |
| LSM-tree, size-tiered compaction, Bloom filters on | 5.1× | 6.4× | 1.02 | 0.04 | 1.06× |

A Bloom filter is a small in-memory summary of a file that says "definitely not here" or "maybe here". Read the table as a trade-off: no row is best in every column.

## What a storage engine is, and why there are two kinds

A database keeps rows on a disk. A **disk** (a hard drive or an SSD, a solid state drive) is fast when you read or write in a straight line and slow when you make it jump to many places. An SSD hides the jump cost better than a spinning drive, but still writes much faster in big sequential blocks, and it wears out with every byte written. A storage engine is the code that chooses where each row goes, so reads are quick and writes do not wear out the disk.

If you had no storage engine, you would keep rows in one big file and scan it for every question. That works for 100 rows and fails for 100 million. You need an **index** (a structure that finds a row by its key without scanning). The two classic indexes solve the disk problem in opposite ways:

- **B-tree: find the place, change it.** The data is already sorted. A write finds the right page and edits it. Reads are simple; writes are scattered.
- **LSM-tree: never edit, only add.** A write goes to memory and is flushed later as a new file. Writes are sequential; a read must search several files, and the files are merged later.

PostgreSQL, MySQL's InnoDB (its default storage engine) and SQL Server use B-trees. RocksDB (a storage engine library from Facebook), LevelDB (Google's smaller ancestor of RocksDB), Cassandra and HBase use LSM-trees. MongoDB's WiredTiger engine offers both.

## How a B-tree works underneath

A **B-tree** is a sorted tree of **pages**. Every page is 8 KB (PostgreSQL's default; InnoDB uses 16 KB). The bottom pages are **leaves** and hold the rows, sorted by key. The pages above are **inner pages** and hold keys and pointers that say which child page covers which range of keys.

To find key 7391 the engine starts at the **root** (the top page), picks the child whose range contains 7391, and repeats until it reaches a leaf. The number of pages on the way is the **height**.

### The size of a real tree

Take 1 billion rows of 128 bytes: 128 GB of data. Random inserts leave leaf pages about 69% full (ln 2 = 0.69, because a full page is split into two half-full ones). That is 64 rows × 0.69 ≈ 44 rows a leaf.

| Level | How it is worked out | Pages |
|---|---|---|
| Leaves | 1 billion ÷ 44 | about 22.7 million (186 GB, which is 1.45× the data) |
| Inner level 1 | 22.7 million ÷ 350 pointers a page (8 KB ÷ 16 bytes × 69%) | about 64.9k |
| Inner level 2 | 64.9k ÷ 350 | about 186 |
| Root | 186 ÷ 350 | 1 |

The height is 4. All inner pages together are about 65k × 8 KB = 533 MB, small enough to stay in the **buffer pool** (the memory the engine uses to cache pages). So a lookup costs **1 disk read**: only the leaf. That is why B-trees have predictable reads.

### The write path

1. Append the change to the WAL. One sequential write, 128 bytes.
2. Find the leaf page and change the row inside it **in the buffer pool**. The page is now **dirty** (different in memory from on disk).
3. Later, a **checkpoint** writes the dirty pages back. Writing waits so that many changes can share one page write.

The cost shows when writes are random. In the simulator, 5,000 random writes touch nearly all of the 455 pages, so a checkpoint writes 455 × 8 KB = 3.7 MB for 5,000 × 128 B = 0.64 MB of data. Write amplification = (0.64 MB log + 3.7 MB pages) ÷ 0.64 MB = **6.8×**. Here about 11 writes share each page (5,000 ÷ 455).

At real size the sharing disappears. At 50k writes a second with a checkpoint every 5 minutes, 15 million writes land on 22.7 million leaves. The expected number of different leaves is 22.7 million × (1 − e^(−15/22.7)) = 11 million, so the checkpoint writes 11 million × 8 KB = 90 GB for 1.92 GB of data: about **47×**. This is the number behind "B-trees are bad at random writes".

### Splits, and why key order matters

When a new row belongs in a full leaf, the engine **splits** the page into two half-full pages and adds a pointer in the parent. Random keys such as UUIDs (universally unique identifiers: 128-bit random ids) split pages all over the tree and leave it 69% full. Increasing keys (timestamps, auto-increment ids) always go to the right-most leaf. That page fills to 64 rows, a new page is added on the right, and the old one stays full. In the simulator that makes write amplification **2.0×** (1 for the log, 1 for the pages) and space amplification 1.00×.

## How an LSM-tree works underneath

An **LSM-tree** never edits a file after writing it. It has five parts.

1. **Write-ahead log.** Every write is appended first. When the memtable is safely on disk as a file, the log segment is deleted.
2. **Memtable.** A sorted table in memory (often a skip list: a layered sorted linked list). A write is a memory insert. RocksDB's default is 64 MB, about 524k rows of 128 bytes; the simulator uses 200 rows so the whole story fits in one run.
3. **SSTable.** When the memtable is full, it is written as one sorted file in one sequential write. The file is **immutable** (never changed again), so it is easy to cache, copy and delete.
4. **Levels.** Files are grouped into levels. **Level 0** holds fresh files, whose key ranges can overlap. In **Level 1** and below, files in a level never overlap, so a key can be in at most one file per level. Each level is about 10× bigger than the one above (the **fanout**).
5. **Compaction.** A background job merges sorted files into new ones, keeps only the newest value of each key, and drops deleted rows at the bottom.

### Leveled compaction, step by step

**Leveled compaction** keeps one sorted, non-overlapping run per level. When Level 0 has 4 files, they are merged with every Level 1 file they overlap. When a level grows past its limit (10 files for Level 1, 100 for Level 2 in the simulator), one file is merged into the next level's overlapping files.

Why write amplification is high: a file of 200 rows in Level 1 covers about 10% of the key space, so it overlaps about 10 files in Level 2. Merging rewrites 1 + 10 files to move 1 file's worth of new data. That is about 10× for that step, and every level adds more.

The simulator's random run: 40,000 writes = 5.12 MB. Flushes wrote 5.07 MB (198 files). Compaction rewrote 41.8 MB (217 merges). Total = 5.12 + 5.07 + 41.8 = 52.0 MB, and 52.0 ÷ 5.12 = **10.2×**. The RocksDB documentation says leveled compaction's write amplification is "often larger than 10".

With **increasing keys** the new files overlap nothing, so the engine **moves** files down a level without rewriting them (580 moves, 0 bytes). Write amplification is 2.0×: the log and the flush.

### Size-tiered compaction

**Size-tiered compaction** waits until 4 files of about the same size exist and merges them into one bigger file. A row is rewritten once per size step, so random-key write amplification is lower (5.1× in the simulator). The price: the old copies of a row sit in several files until a merge, and a lookup may need to check every file. With increasing keys it is *worse* (6.4×), because it merges files that never overlapped.

### The read path and Bloom filters

A lookup checks the memtable, then Level 0 files (newest first), then one file per level, and stops at the first hit. In the simulator a random key is covered by 3.8 files, so a hit costs 3.60 disk reads and a missing key 3.75, because every covering file must be read before the engine can say "not found".

A **Bloom filter** (see [Bloom Filter](/?topic=bloom-filter&read)) is a bit array plus hash functions, kept in memory for each file. It answers "definitely not here" or "maybe here". At 10 bits a key it says "maybe" wrongly about 1% of the time. Reads drop to 1.02 for a key that exists and 0.04 for one that does not. Memory: 1 billion keys × 10 bits = 1.25 GB.

Filters do not help **range scans** (read all keys from A to B). A range scan must merge the iterators of every file, so LSM range scans cost more than a B-tree's walk along the leaves.

### Deletes and tombstones

A delete cannot edit an old file, so the engine writes a **tombstone** (a marker row meaning "this key is deleted"). It hides the older value. The space comes back only when compaction reaches the bottom level and drops both. A table with many deletes can therefore be slow to read and big on disk until compaction catches up.

## Following one write all the way through

Key 7391 is updated with a new 128-byte row.

| Step | B-tree | LSM-tree (leveled) |
|---|---|---|
| 1 | Append 128 B to the log (sequential) | Append 128 B to the log (sequential) |
| 2 | Walk root → inner → leaf (3 pages in the simulator, 1 disk read at most), change the row in the cached leaf, mark it dirty | Insert into the memtable (memory only, 0 disk reads) |
| 3 | At the next checkpoint (every 5,000 writes in the simulator), write the whole 8 KB page | When the memtable has 200 rows, write them as one 25.6 KB file in Level 0 |
| 4 | Nothing more | Over time the row is merged down: Level 0 → Level 1 → Level 2, each time rewritten |
| Total bytes written for this row (random keys) | 6.8× the row | 10.2× the row |

After a power cut at write 12,345: the B-tree lost the 450 dirty pages it had not yet checkpointed, and replays the 2,345 log records since the checkpoint at 10,000. The LSM-tree lost its memtable (78 rows) and replays 78 log records. Nothing acknowledged is lost either way.

## The three amplifications

You cannot lower all three at once. Each engine pays somewhere.

| Amplification | Meaning | B-tree | LSM-tree, leveled | LSM-tree, size-tiered |
|---|---|---|---|---|
| Write | disk bytes written ÷ user bytes written | high for random keys (7× small, 47× large), 2× for increasing keys | about 10× or more | lower (5×) but 6× on increasing keys |
| Read | disk reads per lookup | 1 | 1 with Bloom filters (3.6 without) | 1 with filters, more files |
| Space | disk bytes ÷ live data bytes | 1.45× after random inserts | about 1.1× | about 1.06× here, more in practice while merges wait |

A fourth cost is **write stalls**: if compaction cannot keep up, Level 0 piles up files and the engine slows or stops accepting writes. Watch the Level 0 file count.

## The code

The first block is a toy LSM-tree. `put` logs, inserts into the memtable and flushes a full memtable as a sorted file. `get` checks the memtable and then the files, newest first. A real engine binary-searches each file and checks a Bloom filter first.

```javascript
class MiniLsm {
  constructor(limit = 200) {
    this.limit = limit
    this.log = []
    this.memtable = new Map()
    this.files = []
  }
  put(key, value) {
    this.log.push([key, value])
    this.memtable.set(key, value)
    if (this.memtable.size >= this.limit) this.flush()
  }
  flush() {
    this.files.push([...this.memtable].sort((a, b) => a[0] - b[0]))
    this.memtable = new Map()
    this.log = []
  }
  get(key) {
    if (this.memtable.has(key)) return this.memtable.get(key)
    for (let i = this.files.length - 1; i >= 0; i--) {
      const hit = this.files[i].find(([k]) => k === key)
      if (hit) return hit[1]
    }
  }
}
```

The second block counts the B-tree's write amplification: the expected number of different pages hit by random updates between checkpoints, written whole.

```javascript
const PAGE = 8192, ROW = 128
const btreeWriteAmp = (writes, pages) =>
  1 + (pages * (1 - Math.exp(-writes / pages)) * PAGE) / (writes * ROW)
console.log(btreeWriteAmp(5000, 455).toFixed(1))       // 6.8: the simulator's table
console.log(btreeWriteAmp(15e6, 22727273).toFixed(1))  // 47.9: 1 billion rows, 5-minute checkpoint
```

The `1 +` is the log. The part inside the brackets is the page writes divided by the data written. With 11 writes per page the pages are shared; with 0.66 writes per page (15 million ÷ 22.7 million) almost every page is written for one change.

## How to choose

| Your workload | Pick | Why |
|---|---|---|
| Mixed reads and updates, many point lookups, range scans, strong transactions (orders, accounts) | **B-tree** | 1 predictable read, fast range scans, no compaction pauses |
| Writes far outnumber reads (events, logs, metrics, messages) and data is mostly new | **LSM-tree, leveled** | Writes are sequential; Bloom filters keep reads near 1 |
| Very high write rate and you can accept more files and space | **LSM-tree, size-tiered** | Fewest rewrites on random keys |
| Time-ordered keys | either | Both cost about 2× when keys only grow; avoid size-tiered |
| Random UUID primary keys on a B-tree | think twice | Every insert splits a random page; use time-ordered ids (see [Unique ID Generator](/?topic=unique-id-generator&read)) |
| Lots of deletes | be careful with an LSM-tree | Tombstones cost reads until compaction |

Start from the question "what does my disk do all day?". If it is mostly random reads, use a B-tree. If it is mostly appending, use an LSM-tree.

## ⚠️ Critical Mistakes

- **Comparing only the write column.** An LSM-tree "writes faster" until compaction falls behind; then writes stall. Measure under steady load, not for 5 minutes.
- **Random UUIDs as a B-tree primary key.** Each insert goes to a random leaf, splits pages and leaves the tree 69% full. Use a time-ordered id.
- **Running a disk at 90% full on an LSM-tree.** A compaction needs room for its output before it deletes its input. Keep 30% to 50% free.
- **Turning Bloom filters off to save memory.** Lookups for missing keys then cost 3.75 reads instead of 0.04 in the simulator.
- **Deleting a lot and expecting space back.** Tombstones free space only after compaction reaches them.
- **Believing "log-structured" means no log.** An LSM-tree still needs the write-ahead log; the memtable is in memory and vanishes in a power cut.
- **Skipping the half-written page problem on a B-tree.** A power cut during an 8 KB page write can leave a torn page. Engines protect it with a full-page copy in the log or a double-write buffer.

## Interview Q&As

I searched for company-attributed reports of this exact topic (PracHub, IGotAnOffer, LeetCode Discuss) and found only prep-site question banks, not candidate reports, so no company is named here. These are the questions such banks and interviewers push with.

**Q: When would you choose an LSM-tree over a B-tree?**
A: When writes dominate and data is mostly new: events, logs, metrics. An LSM-tree turns random writes into one sequential flush, so the disk is used well. In the simulator, increasing keys cost 2.0× on a leveled LSM-tree and 2.0× on a B-tree; random keys cost 10.2× and 6.8×, so the win is not write amplification itself. It is that LSM writes are sequential and a B-tree's are scattered 8 KB writes. Say this in the interview: "I'd pick LSM for write-heavy, append-mostly data and a B-tree for read-heavy, update-heavy data."

**Q: What is write amplification, and why is it high for random writes?**
A: Bytes written to disk ÷ bytes the user wrote. A B-tree rewrites a whole 8 KB page for one 128-byte change: up to 64× if nothing else changes in that page (47× in the 1-billion-row example above). An LSM-tree rewrites a row each time compaction moves it down a level: about 10× per level for the biggest step, 10.2× measured in total.

**Q: How does a Bloom filter help an LSM-tree read?**
A: Each file has a filter in memory. Before reading a file, the engine asks it. "Definitely not here" skips the file. At 10 bits a key it is wrong 1% of the time. The simulator went from 3.60 to 1.02 reads for a key that exists and from 3.75 to 0.04 for a key that does not. Cost: 1.25 GB of memory per billion keys. Filters do not help range scans.

**Q: Leveled or size-tiered compaction?**
A: Leveled keeps one non-overlapping run per level, so reads touch few files and space stays near 1.1×, but writes are rewritten about 10× per level. Size-tiered merges files of the same size, so it rewrites less on random keys (5.1× vs 10.2×) but leaves more files and old copies. Choose leveled for read-heavy mixed work and size-tiered for pure write bursts.

**Q: What happens to a delete in an LSM-tree?**
A: The engine writes a tombstone. It hides the older value, and both disappear only when compaction reaches the bottom level. Until then reads must skip over them. A table with heavy deletes needs a compaction plan.

**Q: What breaks if the log is not written first?**
A: Acknowledged writes can vanish. A B-tree keeps changes in dirty pages until a checkpoint; in the simulator a power cut at write 12,345 loses 2,345 changes. An LSM-tree loses the memtable (78 rows). Both replay the log on restart. A B-tree could also leave a half-written page.

**Q: What breaks at 10× the load?**
A: On a B-tree the buffer pool no longer holds the working set, so reads go to disk, and random checkpoints saturate the disk. On an LSM-tree compaction cannot keep up, Level 0 piles up, and writes stall. The fix for both is to shard (see [Database Sharding](/?topic=database-sharding&read)) so each node's engine sees less.

**Q: How would you test a storage engine choice?**
A: Replay a sample of production traffic at 2× the expected rate for hours, not minutes. Record write amplification, p99 read latency (the time that 99 of 100 reads beat), disk space over time and the number of Level 0 files. Compare engines on the same disk.

## Related topics

- [Key-Value Store (Dynamo-style)](/?topic=key-value-store&read): its nodes store data in an LSM-tree.
- [Bloom Filter](/?topic=bloom-filter&read): the structure that makes LSM reads cheap.
- [Time Series Database](/?topic=time-series-database&read): append-heavy data, with its own write-ahead log and immutable blocks.
- [Database Sharding](/?topic=database-sharding&read): spreading data over many engines.
- [Redis Persistence](/?topic=redis-persistence&read): another log-first design.

## Sources

- [RocksDB wiki: Leveled Compaction](https://github.com/facebook/rocksdb/wiki/Leveled-Compaction): level sizes, the fanout of 10 and write amplification "often larger than 10".
- [RocksDB wiki: Setup Options and Basic Tuning](https://github.com/facebook/rocksdb/wiki/Setup-Options-and-Basic-Tuning): 64 MB write buffer by default; Bloom filter at 10 bits a key gives about a 1% false-positive rate.
- [PostgreSQL documentation: Database Page Layout](https://www.postgresql.org/docs/current/storage-page-layout.html): 8 KB pages.
- [The Log-Structured Merge-Tree (LSM-Tree), O'Neil et al., 1996](https://www.cs.umb.edu/~poneil/lsmtree.pdf): the original paper.
- [Designing Data-Intensive Applications, chapter 3, Martin Kleppmann](https://dataintensive.net/): B-trees and LSM-trees compared.
- Numbers marked "simulator" were measured by Structura's own model (20,000 rows, 40,000 writes); read the ratios, not the absolute sizes.

## Why This Matters

Every database choice, from "Postgres or Cassandra" to "why is my write latency spiking at 2 am", comes down to this layout. Once you can say "a B-tree changes an 8 KB page in place, an LSM-tree appends and compacts, and each pays in write, read or space amplification", you can predict how a database will behave before you load-test it, and explain it in an interview with numbers.
