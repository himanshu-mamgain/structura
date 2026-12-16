# Time Series Database (Metrics Storage)

> 💡 **TL;DR**: A **time series database** (TSDB) stores numbers that arrive with a time stamp, such as the CPU use of a server every 10 seconds. A **sample** is one such pair, (time, value). A **series** is all the samples of one metric with one exact set of **labels** (name and value tags such as `host="web-17"`). Ordinary databases are built to find a row and change it; a TSDB is built to add a huge number of new samples at the end and read back a time range. To do that it writes each sample to an append-only **write-ahead log** (a file that records a write before anything else, so a crash loses nothing), keeps the last 2 hours in memory, packs samples with **Gorilla compression** (16 bytes become about 0.5 to 2), writes **immutable** (never edited again) 2-hour blocks to disk, and shrinks old data into **rollups** (one summary point per hour). Its real limit is **cardinality**: the number of different series.

## At a glance

| | Relational table (one row per sample) | TSDB (series, blocks, compression) |
|---|---|---|
| Write pattern | a random page of an index changes for every sample | one append to a log and to memory |
| Bytes per sample | about 40 to 100 with row and index overhead | about 0.5 to 2 (the simulator measures 0.57 for whole numbers) |
| 200k series every 10 s (20k samples a second) for 30 days | about 52 billion rows | about 29 GB |
| "Last 30 days of CPU for one service" | scan an index, read many pages | read the chunks of 100 series |
| Delete data older than 30 days | millions of row deletes | delete one block file |
| Weak spot | size and write speed | too many different series |

## What a time series database is, and why you need one

A **metric** is a number a system reports about itself: CPU use, requests served, queue length. A **sample** is one reading: the time and the value, such as `1765000000, 37` (37% CPU at that second, counted from 1 January 1970). A **label** is a name and value tag that says which thing the number is about. A **series** is the list of samples of one metric with one exact set of labels:

`cpu_usage{host="web-17", region="ap-south-1", service="checkout"}`

Change any label and it is a different series. The database finds a series by hashing that text into a **series id** (a number such as `bed6f81f`).

Metrics have a very different shape from ordinary data:
- New samples arrive all day, every few seconds, from every machine.
- Nobody edits an old sample. Data only grows at the end.
- Almost every question has a time range: "the last 30 days", "between 2 and 3 pm".
- Old data matters less. You want every 10 seconds for today and one point an hour for last year.

You could put each sample into a normal table (`time, series, value`). It works for a demo and fails in production, because of the numbers. 2,000 hosts × 100 metrics = 200k series. Each sends a sample every 10 s, so 200k ÷ 10 = **20k samples a second**, or 20k × 86,400 s = **1.728 billion a day**. Over 30 days that is about 52 billion rows. Each row, with its index, costs a few dozen bytes, so you hold terabytes, and a B-tree index (a sorted tree stored in pages) must change a page in the middle of the tree for almost every insert. A TSDB avoids this by changing the shape of the storage, not by buying a bigger server.

If you did not have one, you would drop detail early (keep a 1-hour average, lose the spike), or keep detail and pay for it.

## How it works underneath

### 1. The write path: log first, then memory

When a sample reaches a node, three things happen:
1. **Route.** The Ingest Gateway computes `series id mod number of nodes` (the remainder after dividing by the node count). All samples of one series reach the same node, so the series' history is in one place. One node takes about 500k samples a second (an assumption of the simulator), so 20k a second needs one node's worth of work; clusters still run 3 for safety and for copies.
2. **Log.** The node appends `(series, time, value)` to the **write-ahead log** (WAL). Appending to the end of a file is the fastest thing a disk does, and the log survives a crash.
3. **Memory.** The node adds the sample to the **head block**: the newest 2 hours, held in RAM (random access memory, the computer's working memory). For each series the head keeps a small compressed **chunk** (about 120 samples; see below).

Memory is the first thing to count. In the simulator an active series (one that received a sample recently) costs about **3 KB** (an assumption: the chunk being filled, the labels and bookkeeping). 200k series × 3 KB = **600 MB**. 1.2 million series = 3.6 GB.

### 2. Compression: how 16 bytes become about 0.5

A raw sample is 16 bytes: 8 for the time and 8 for the value (a 64-bit decimal number). The **Gorilla** paper (Facebook, 2015) showed that a sample's neighbours tell you almost everything about it, so you store only the surprise:

- **Time: delta of delta.** The **delta** is the gap since the last sample (10 s). The **delta of delta** is how much the gap changed. If an agent sends every 10 s, the gap is nearly always the same, so the delta of delta is 0 and costs **1 bit**. A small change costs 9 bits; bigger ones 12, 16 or 36.
- **Value: exclusive or (XOR).** XOR compares two numbers bit by bit and gives 1 where they differ. If the value did not change, the XOR is all zeros, stored as **1 bit**. If it changed, store only the run of bits between the first and last 1 (the "meaningful bits"), and reuse the same window if it still fits.

Following six samples of `cpu_usage` (a whole-number percent). The agent is a second late once (at 41) and early once (at 50):

| # | Time | Gap (delta) | Change in gap (delta of delta) | Time bits | Value | XOR with last value | Value bits |
|---|---|---|---|---|---|---|---|
| 1 | 1765000000 | , | , | 64 (stored in full) | 37 | , | 64 (stored in full) |
| 2 | 1765000010 | 10 | 10 (first gap) | 9 | 37 | 0 | 1 |
| 3 | 1765000020 | 10 | 0 | 1 | 37 | 0 | 1 |
| 4 | 1765000030 | 10 | 0 | 1 | 38 | `0x0001800000000000` (2 meaningful bits) | 15 (13 for the header and window, 2 for the bits) |
| 5 | 1765000041 | 11 | 1 | 9 | 38 | 0 | 1 |
| 6 | 1765000050 | 9 | −2 | 9 | 37 | same bits as row 4, same window | 4 (2 header, 2 bits) |

Total: time 64 + 9 + 1 + 1 + 9 + 9 = 93 bits; value 64 + 1 + 1 + 15 + 1 + 4 = 86 bits. 179 bits for 6 samples against 6 × 128 = 768 raw: 4.3× smaller, and it is the two full 64-bit first values that dominate. Over a 720-sample series (2 hours at 10 s) the simulator measures **4.5 bits a sample, or 0.57 bytes: 28× smaller than 16 bytes**.

Compression depends on the values. A value that is 37.25 one moment and 37.31 the next has many changing bits. The same simulator on decimal values measures **18.3 bits (2.29 bytes), 7× smaller**. The Gorilla paper reports an average of 1.37 bytes a sample (12×) on Facebook's production data, and the Prometheus documentation says about 1 to 2 bytes a sample. Say "1 to 2 bytes, depending on the data".

Cost of the trick: a chunk can only be read from its start (you cannot jump to the middle), and a sample that arrives out of order breaks the delta chain. That is why a chunk covers about 2 hours or 120 samples and why TSDBs reject samples that are too old.

### 3. The label index: finding series fast

A query says `service="checkout"`, not a series id. The **label index** is an inverted index (an index from a word to the places it appears): for each label pair, a sorted list of the series ids that have it. Such a list is called a **postings list**.

| Label pair | Series ids (sorted) |
|---|---|
| `service="checkout"` | `0001c4a2`, `00a3…`, `bed6f81f`, … (100 ids) |
| `region="ap-south-1"` | about 40k ids (one fifth of 200k) |

`service="checkout"` and `region="ap-south-1"` is the overlap of two sorted lists, which a computer does by walking both lists once. No series is opened until the ids are known.

### 4. Blocks: from memory to disk

Every 2 hours the head block is written to disk as an immutable **block**: a folder with the chunks, an index and a small meta file (`minTime`, `maxTime`). Then the matching part of the log is deleted. In the simulator, 2 hours of 20k samples a second is 144 million samples; at 0.57 bytes each, **81.5 MB** a block.

Why immutable? Copying, caching and deleting a file that never changes is simple. Deleting data older than 30 days is deleting a folder, not millions of rows. A **compactor** merges small blocks into bigger ones (2 h into 6 h into 24 h) so a query opens fewer files, and it can drop duplicate data.

### 5. Retention and rollups

**Retention** is how long data is kept. **Downsampling** is replacing many samples with fewer summary points. An hourly **rollup** keeps four numbers for each series and hour: min, max, sum and count. That is 4 × 8 = 32 bytes an hour.

| Stored | Formula | Size for 200k series |
|---|---|---|
| Raw, 30 days | 0.978 GB a day × 30 | 29.3 GB |
| Hourly rollups, 365 days | 200,000 × 8,760 hours × 32 bytes | 56.1 GB |
| Raw, 365 days (what you avoid) | 0.978 GB × 365 | 357 GB |

So a year of rollups plus a month of raw is 85.4 GB against 357 GB: 4.2× less. The price is detail: an hourly maximum hides a 30-second spike inside it.

Store **sum and count**, never the average. Hour A has 10 samples averaging 20 and hour B has 2 samples averaging 80. The average of the two averages is 50, but the true average is (200 + 160) ÷ 12 = 30. With sum and count you get 360 ÷ 12 = 30. Percentiles (such as the 99th) cannot be rebuilt from min, max, sum and count at all; keep **histograms** (counts of samples per range of values) if you need them.

### 6. The query path

A dashboard asks for the average CPU of the checkout service (100 hosts) over 365 days. The Query Engine: (1) finds 100 series ids in the label index; (2) keeps blocks whose time range overlaps; (3) reads the chunks (the head block for the newest 2 hours), merges, and aggregates.

| Source | Points read | Time at 50 million points a second (assumed) |
|---|---|---|
| Hourly rollups | 100 × 365 × 24 = 876,000 | about 18 ms |
| Raw samples, 10 s | 100 × 365 × 8,640 = 315.36 million | about 6.3 s |

The same chart is about 360× cheaper from rollups. With retention of 30 days and no rollups the question has no answer: the data is gone.

## Cardinality: the limit that matters

**Cardinality** is the number of different series. It is the product of the number of values of each label. `host` (2,000 values) × `metric` (100) = 200k. Add a label with many values and the product explodes.

| Change | Series | Memory at 3 KB each |
|---|---|---|
| Stable labels (host, service, region) | 200k | 600 MB |
| Add `user_id` to one request metric: 50k users × 20 API hosts | 200k + 1 million = 1.2 million | 3.6 GB (6×) |
| Add `request_id` | one series per request, billions | the database falls over |

A high-cardinality label is also bad for compression and queries: each new series has few samples to compress and adds a postings list. **Rule: a label's values must come from a small, bounded set.** User ids, session ids, URLs with ids in them, and trace ids belong in logs or traces, not in labels. Defences: a limit on series per metric, rejecting samples that would create more, and an alert when the count jumps.

## Failure: a node dies

In the simulator with 3 nodes and 120k samples a second, each node takes 40k a second. If one dies and needs 5 minutes (assumed) to restart:
- **With one copy:** on restart it replays its write-ahead log, so every sample it had accepted comes back. But for 300 s the gateway cannot write to it: 40k × 300 = **12 million samples lost**, a hole in a third of the series, and those series cannot be queried meanwhile.
- **With two copies:** every sample was also written to a second node. Writes and queries move to it; **0 lost**. The price is double the disk and double the write work.

## What it costs, and where it stops

- **Memory** scales with series: 3 KB × series. 10 million series = 30 GB just to keep the head.
- **Disk** scales with samples × bytes per sample, so more frequent samples cost more: 10 s costs 6× what 60 s costs.
- **Out-of-order and late data** is limited to a short window behind the newest time.
- **Updates and deletes of single points** are not what it is for.
- **Joins** and rich SQL are weak in most TSDBs; if you need them, use a relational database with a time extension (see below).

## How to choose

| Need | Pick |
|---|---|
| Metrics for servers, alerting, pull model | Prometheus or a compatible store (VictoriaMetrics, Mimir, Thanos for long retention) |
| Metrics plus events, with a SQL-like query language | InfluxDB |
| Time series next to relational data, joins, SQL | TimescaleDB (a PostgreSQL extension) |
| Analytics over huge event tables, not just metrics | A column store such as ClickHouse or Apache Druid |
| A few thousand series, one machine | Plain Postgres with a partitioned table is fine |

Rule of thumb: count series first, then samples a second, then the retention you need. Ask which questions you must answer for old data; that tells you whether rollups are enough.

## ⚠️ Critical Mistakes

- **Putting a user id, request id or URL in a label.** One label can add millions of series and take the database down. Keep ids in logs.
- **Storing averages in rollups.** The average of averages is wrong (50 against a true 30 above). Store sum and count.
- **Keeping raw data forever.** 357 GB for one year of 200k series, when 85 GB would answer the same dashboards.
- **No write-ahead log, or a log that is never flushed.** A crash then loses everything in the head block, up to 2 hours.
- **Treating one copy as safe.** With one copy, a 5-minute restart means a hole in the data and failed queries.
- **Allowing any timestamp.** Samples from last week would force rewriting old blocks; accept only a short window.
- **Alerting on the raw series with no tolerance for a late sample.** A one-second delay shows as a gap.
- **Rolling up percentiles.** You cannot rebuild the 99th percentile from hourly min and max. Keep histograms.

## Interview Q&As

**Q: Design a time-series database** ([Illumio, PracHub](https://prachub.com/interview-questions/design-a-time-series-database))

A: As reported, it asks for sustained ingest and range queries across labeled series, with follow-ups on labels that change on every event and on restoring service after losing a storage node. Start with numbers (200k series, 20k samples a second, 1.7 billion a day). Then: route by series hash; write-ahead log plus an in-memory head; Gorilla chunks; immutable 2-hour blocks; an inverted label index. For "labels that change on every event" say that is a cardinality explosion: reject or drop such labels. For "lose a node": replay the log, and keep a second copy so there is no gap. Say this in the interview: "Cardinality, not sample rate, is what breaks a TSDB."

**Q: Design a metrics storage platform** ([Okta, PracHub](https://prachub.com/interview-questions/design-a-metrics-storage-platform))

A: As reported, it covers data modeling for counters, gauges and histograms, sharding, storage formats, retention, compaction and multi-tenancy (many customers in one system). A **counter** only goes up (requests served), a **gauge** goes up and down (memory in use), a **histogram** counts samples per range of values (for percentiles). Store counters as raw values and compute the rate at query time (it survives restarts of the counter). Give each tenant its own series limit so one customer cannot use all the memory.

**Q: Design a Scalable Metrics Monitoring System** ([Amazon, PracHub](https://prachub.com/interview-questions/design-a-scalable-metrics-monitoring-system-2))

A: As reported, the follow-ups are series identity, cardinality controls, partitioning, retention, late data, retry-safe alerts and graceful degradation. Series identity is the hash of name plus sorted labels. Partition by series id. Late data: accept a short window. For retry-safe alerts, make the alert key the (rule, series, window) so a retry does not page twice. Graceful degradation: if storage is slow, dashboards keep showing the last value and agents buffer, rather than the whole system stalling.

**Q: Design a Metrics and Alerting System, Focusing on How Metrics Are Stored** ([Whatnot, PracHub](https://prachub.com/interview-questions/design-a-metrics-and-alerting-system-focusing-on-how-metrics-are-stored))

A: As reported, most of the time goes on the storage design. Use this note's order: series and labels, write path, compression, blocks and the label index, then retention and rollups. Give the numbers: 0.57 bytes a sample compressed against 16 raw, 3 KB of memory a series.

**Q: Design a Metrics Ingestion Pipeline** ([Microsoft, PracHub](https://prachub.com/interview-questions/design-a-metrics-ingestion-pipeline), a close variant)

A: As reported, it asks how to keep a dashboard query fast across a 13-month retention window, and tests splitting the write path from the read path. The answer is rollups: 13 months is about 395 days, which is 8,640 × 395 = 3.41 million raw points per series at 10 s, against 395 × 24 = 9,480 hourly rollup points. Put a queue in front of ingest so a burst does not drop samples.

**Q: Design a metrics monitoring system, with compression, tiered storage and multi-tenant isolation** ([Current, PracHub](https://prachub.com/interview-questions/design-a-metrics-monitoring-system), a close variant)

A: Tiered storage means recent blocks on fast disks and older blocks in cheap object storage. Compression is Gorilla. For multi-tenant isolation, limits per tenant on series, samples a second and query cost.

**Q: Why not store metrics in MySQL or Postgres?**

A: For 20k samples a second you would write 1.728 billion rows a day, each with an index entry, at about 40 to 100 bytes, which is 70 to 170 GB a day against 1 GB. Deletes by age are slow. Plain Postgres is fine for a small system; TimescaleDB gives you partitions and compression on top of it.

**Q: What breaks at 10× the load?**

A: Memory first, if the 10× is more series (30 GB for 10 million series at 3 KB). Add nodes and shard by series id. If it is 10× the sample rate (200k samples a second), add ingest nodes and make blocks flush on size, not only every 2 hours.

**Q: How would you test it?**

A: Write a known set of samples with a late one and a duplicate, kill a node in the middle, and check that after replay the query returns exactly the accepted samples. Also load-test with a growing label such as `user_id` and check that the series limit trips before memory runs out.

## Related topics

- [Metrics & Monitoring System](/?topic=metrics-monitoring&read): how metrics are collected, pushed or pulled, and alerted on.
- [Distributed Counter](/?topic=distributed-counter&read): another hot write path, solved with shards and a buffer.
- [Database sharding](/?topic=database-sharding&read): how series are spread over nodes.
- [Message queue](/?topic=message-queue&read): a buffer in front of ingest.
- [Bloom filter](/?topic=bloom-filter&read): another small structure trading exactness for memory.

## Sources

- Pelkonen et al., "Gorilla: A Fast, Scalable, In-Memory Time Series Database", Proceedings of the VLDB Endowment, 2015 (delta of delta, XOR, 1.37 bytes a sample on average).
- Prometheus documentation, "Storage" (2-hour blocks, write-ahead log, about 1 to 2 bytes a sample).
- Fabian Reinartz, "Writing a Time Series Database from Scratch" (Prometheus 2 design: head block, blocks, inverted index).
- Structura guide: Time Series DB (TSDB) in 20 Lines, and the Time Series Databases reading list.
- Reported questions: [Illumio, time-series database](https://prachub.com/interview-questions/design-a-time-series-database), [Okta, metrics storage platform](https://prachub.com/interview-questions/design-a-metrics-storage-platform), [Amazon, scalable metrics monitoring](https://prachub.com/interview-questions/design-a-scalable-metrics-monitoring-system-2), [Whatnot, how metrics are stored](https://prachub.com/interview-questions/design-a-metrics-and-alerting-system-focusing-on-how-metrics-are-stored), [Microsoft, metrics ingestion pipeline](https://prachub.com/interview-questions/design-a-metrics-ingestion-pipeline).
- The simulator in this topic: a fleet of 50k to 1 million series, a real Gorilla bit count on a 720-sample series, and stated assumptions for node speed, memory per series and scan speed.

## Why This Matters

Every production system is watched by metrics, and the store behind the graphs is a TSDB. Knowing why it is log-structured, how compression gets below 2 bytes, and why one careless label can cost gigabytes of memory is what lets you design a monitoring system that is still standing when the traffic grows.
