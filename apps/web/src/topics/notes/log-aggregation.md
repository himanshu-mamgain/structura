# Log Aggregation: Centralised Logging

> 💡 **TL;DR**: A **log line** is one text record a program writes about something that happened: "card declined for order 32651". **Log aggregation** means copying every line from every host into one place you can search, so you do not have to log in to 500 machines in the middle of an outage. A small **agent** on each host reads the lines and sends them to a **buffer** (Kafka, a queue that stores messages on disk), **indexers** (programs that read lines, split them into fields and build a search index) write them to a fast **hot index** for recent data and to cheap **object storage** (a store for big files, such as Amazon Simple Storage Service) for the rest, and a **retention job** deletes data when its time is up. The big choices are: write logs as JSON, buffer with Kafka so a burst makes a queue and not a hole, and index every word or only the labels.

## At a glance

| | Full-text index (Elasticsearch style) | Labels-only index (Loki style) | Plain files and grep |
|---|---|---|---|
| What is indexed | Every word in every line | Only labels such as service and level | Nothing |
| Index size in the simulator (110k JSON lines, 2.7 MB stored) | 5.4 MB, which is 1.99× the data | 3 KB, about 1,000× smaller than the data | 0 |
| Search "card declined" | Look up one word, read 291 lines | Pick the stream, read all 42,227 lines in it, keep 291 | Read every file on every host |
| Cost of indexing one line (model) | 0.33 ms (0.04 ms × 8.1 words) | 0.05 ms | 0 |
| Best when | You search by any word, across many services | You know the service first and want cheap storage | One host, or a lab |

## What the problem is

Every program writes **log lines**. A web server writes one per request; a payment service writes one per charge. On one server you open the file and read it. In a company with 2,000 servers and containers (small isolated programs) that live for a few minutes, this breaks in three ways:

- **The file is gone.** A container that crashed at 10:03 is deleted at 10:04, and its log file goes with it.
- **The line is somewhere.** A user's checkout touched 6 services on 6 hosts. You would need to open 6 files and line them up by time.
- **Nobody can count.** "How many payment errors in the last 5 minutes?" cannot be answered from 2,000 files.

A log aggregation system solves this by copying every line to one place the moment it is written. Without it you SSH (log in remotely) to each machine. With it you type one search.

## How it works underneath

Follow one line from the simulator. Payments writes this JSON line at 10:00:00.005:

```json
{"ts":"2026-12-25T10:00:00.005Z","level":"ERROR","service":"payments","msg":"card declined","order":"ord_32651","code":"51","ms":"123"}
```

It is 136 bytes (135 characters and a newline). Here is its journey:

| Step | What happens | Where the time and bytes go |
|---|---|---|
| 1. Write | The service writes the line to a file or standard output | Microseconds. The service never waits for the network. |
| 2. Collect | The **log agent** (a small program on the host) reads the new line, adds `host=web-12` and `pod=checkout-7f9c`, and puts it in a batch of 500 lines (about 73 KB) | One network call for 500 lines, not 500 calls |
| 3. Buffer | The agent sends the batch to Kafka's `logs` topic. Kafka writes it to disk | Writes are sequential, so Kafka takes them fast |
| 4. Parse | An **indexer** reads the batch and parses each line into fields: level, service, message | 0.4 ms for JSON, 1.0 ms for plain text (model values) |
| 5. Index | The indexer adds the line to the index. Full-text: the words `ERROR`, `payments`, `card`, `declined`, `ord_32651`, `51`, `123` each get this line's id in their **posting list** (the list of line ids that contain the word) | 7 words × 0.04 ms |
| 6. Store | Lines are compressed in chunks and written to object storage. About 6× smaller, since log lines repeat the same words | 136 bytes becomes about 23 bytes |
| 7. Search | An engineer asks for `service=payments level=ERROR "card declined"`. The index returns line ids and the Query API reads them | See below |

### The agent: never hurt the app

The agent must never slow the service it watches. So it reads files (or the container's output) after they are written and keeps a buffer with a size limit. If the network is down, it keeps lines in the buffer and retries with **exponential backoff** (wait 200 ms, then 400, 800, up to 10 seconds). If the buffer is full, it drops the oldest low-value lines (`INFO` before `ERROR`) and counts what it dropped. The service itself is never blocked.

### The buffer: a burst becomes a queue

The indexers do real work for each line, so they have a limit. In the simulator, with JSON and full-text indexing, one indexer costs 0.40 ms (parse) + 0.33 ms (index) = 0.73 ms a line, which is 1,000 ms ÷ 0.73 = 1,378 lines a second. Two indexers take 2,756 lines a second. Normal traffic is 1,000 a second, so nothing waits.

Then payments starts timing out. For 10 seconds (second 20 to 30), 6,000 lines a second arrive, and 70% are errors. Total lines are 50 × 1,000 + 10 × 6,000 = 110,000.

| Setup | What happens | Result |
|---|---|---|
| Kafka buffer, JSON, full-text | The backlog grows by 6,000 − 2,756 = 3,244 lines a second for 10 seconds | Peak backlog 32,440 lines at second 29, which is 12 seconds behind. Empty at second 48. Nothing lost. |
| Straight to the indexers, same settings | The agents' buffers hold 5,000 lines each, then overflow | 27,440 lines dropped (24.9%). These are the error lines you wanted most. |
| Kafka buffer, plain text, full-text | One indexer takes 1.43 ms a line, so 699 a second, and 1,398 for two | Peak backlog 46,020 lines, 33 seconds behind. Empty at second 84. |
| Kafka buffer, JSON, labels only | 0.45 ms a line, so 2,222 a second, and 4,444 for two | Peak backlog 15,560 lines, 4 seconds behind. Empty at second 34. |

A queue is a decision: you accept that search is a little late during a storm so that no line is lost. Kafka is the common choice because it stores lines on disk in order, keeps them for days, and lets many readers (indexers, alert rules) read the same stream.

### The index: full-text or labels

**A full-text index** is an **inverted index**: for each word, a list of the lines that contain it. To find "declined", look up one entry. To find "card declined", intersect the lists for `card` and `declined`. Elasticsearch (a search engine) and OpenSearch work like this. It is fast for any word, but it is big. In the simulator, 110,000 JSON lines have 895,016 postings and 85,808 different words. Almost all different words are IDs such as `ord_32651`, which appear once. At 4 bytes a posting plus the words, the index is 5.4 MB for 2.7 MB of compressed lines: 1.99× the data. Plain text is worse (6.5 MB for 1.7 MB: 3.74×), because the timestamp, level and field names also become words.

**A labels-only index** records only **labels** (small key-value tags: `service=payments`, `level=ERROR`) and stores the lines in compressed chunks. All lines with the same labels form a **stream**. Grafana Loki works like this. Here there are 15 streams (5 services × 3 levels), and the index is 3 KB. A search picks the stream first, then reads its chunks and filters (a parallel grep). Searching "card declined" in `payments` + `ERROR` reads 42,227 lines (1.1 MB compressed) to return 291. That is slower than one lookup, but the index is about 1,000× smaller and indexing is faster, so you need fewer indexers.

The catch with labels is **cardinality** (the number of different values). A label such as `order_id` has millions of values, so every order becomes its own stream and the index explodes. Keep labels to a few dozen values: service, level, environment, region. Put the rest in the line.

### Tiers: hot, cold, gone

Recent logs are searched often, old logs rarely. So data moves down:

- **Hot (7 days):** on fast disks with the index. Searches answer in a second.
- **Cold (30 days):** compressed chunks in object storage. Cheap, and a search reads chunks, so it is slower.
- **Deleted:** after the retention time, set by cost and by rules about personal data.

At the simulator's rate, the raw volume is 16.1 MB in 60 seconds, which is 16.1 MB ÷ 60 × 86,400 = 23.22 GB a day. Compressed ÷ 6 is 3.9 GB a day, so 30 days is 116 GB in object storage. Seven days hot with a full-text index is 81 GB; with labels only it is 27 GB. That is the cost of choosing full-text.

## Size it for a real company

| Quantity | Working | Result |
|---|---|---|
| Lines a second | 2,000 hosts × 50 lines | 100k a second |
| Raw bytes a second | 100k × 250 bytes | 25 MB a second |
| Raw bytes a day | 25 MB × 86,400 s | 2.16 TB a day |
| Compressed a day | 2.16 TB ÷ 6 | 360 GB a day |
| 30 days in object storage | 360 GB × 30 | 10.8 TB |
| 7 days hot with a full-text index | 7 × 360 GB = 2.5 TB data, plus an index 2× that = 5 TB | about 7.6 TB |
| Kafka kept 1 day, 3 copies | 2.16 TB × 3 | 6.5 TB |
| Indexers at about 1,000 lines a second each | 100k ÷ 1,000 | 100 indexers; 150 with margin |

Say in the interview: "The money is in storage and indexing, so I cut it by dropping `DEBUG` lines in production, compressing, tiering, and sampling repeated `INFO` lines."

## What to put in a log line

- **Write JSON.** Fields have names, parsing is cheap and a format change does not break a regular expression. A JSON line was bigger (147 bytes against 95 for plain text in the simulator), but it parsed in 0.4 ms against 1.0 ms, and it needs no custom parser per service.
- **Always include** `ts` (time, in UTC), `level` (`ERROR`, `WARN`, `INFO`), `service`, `msg` and a **trace id** (one id passed from service to service for one user request). With the trace id, one search returns the whole request across 6 services.
- **Never log secrets.** Strip passwords, tokens and card numbers in the agent, before the line leaves the host. Once in the index, it is in backups too.
- **Don't log in a hot loop.** One line per request is fine. One line per item in a 10,000-item cart is a self-made storm.

## The code

The first block is a minimal agent. `add` never blocks the app: if the buffer is full it returns `false`. `flush` sends 500 lines at a time and retries with growing waits (200 ms, doubled each time, up to 10,000 ms).

```javascript
class Agent {
  constructor(send, { batchSize = 500, maxBuffered = 50_000 } = {}) {
    this.send = send; this.batchSize = batchSize; this.maxBuffered = maxBuffered
    this.buf = []
  }
  add(line) {
    if (this.buf.length >= this.maxBuffered) return false
    this.buf.push({ ...line, host: 'web-12' })
    if (this.buf.length >= this.batchSize) this.flush()
    return true
  }
  async flush() {
    const batch = this.buf.splice(0, this.batchSize)
    for (let wait = 200; ; wait = Math.min(wait * 2, 10_000)) {
      try { return await this.send(batch) } catch { await new Promise((r) => setTimeout(r, wait)) }
    }
  }
}
```

The second block is a tiny inverted index. `addLine` puts the line's id in the list of every distinct word. `search` takes the lists for the words you ask for, and keeps the ids that are in all of them. It starts with the shortest list, so the work is small.

```javascript
const index = new Map()
function addLine(id, text) {
  for (const word of new Set(text.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean))) {
    if (!index.has(word)) index.set(word, [])
    index.get(word).push(id)
  }
}
function search(...words) {
  const lists = words.map((w) => index.get(w) ?? []).sort((a, b) => a.length - b.length)
  return lists.reduce((acc, l) => { const s = new Set(l); return acc.filter((id) => s.has(id)) })
}
```

A real agent such as Fluent Bit or Promtail is configured, not written. This Fluent Bit setting reads files under `/var/log/app/`, adds a label and sends to Kafka. `Mem_Buf_Limit 50MB` is the buffer limit: when it is full the agent pauses reading and does not touch the app.

```ini
[INPUT]
    Name           tail
    Path           /var/log/app/*.log
    Mem_Buf_Limit  50MB
[FILTER]
    Name           modify
    Match          *
    Add            env prod
[OUTPUT]
    Name           kafka
    Match          *
    Brokers        kafka-1:9092
    Topics         logs
```

## ELK, Loki and the cloud services

- **ELK** (Elasticsearch, Logstash, Kibana) is the classic stack: Logstash or Beats collect and parse, Elasticsearch stores and indexes, Kibana is the search screen. It is a full-text design.
- **Loki** with Grafana is the labels-only design: cheap to run, search by stream first.
- **OpenSearch**, **Splunk**, **Datadog** and **CloudWatch Logs** are the hosted or commercial versions. You pay per GB ingested, which is why dropping noisy lines matters.

## Where it stops

- **Search is late during a storm.** A queue trades delay for no loss. In the simulator it was 12 to 33 seconds behind.
- **It costs.** Indexing is the large cost. A full-text index is as big as the data.
- **Logs are poor for trends.** Counting errors over a month by scanning lines is slow. Use [metrics](/?topic=metrics-monitoring&read) for counts and trends, and logs for the detail behind one event.
- **Order is not exact.** Clocks on hosts differ by milliseconds, so sort by timestamp plus a sequence number.

## How to choose

- **One host, or a small team:** write to files and use grep, or send to a managed service. Do not run your own cluster.
- **Many hosts, and you search by any word:** use a full-text index, size the hot tier small (7 days).
- **Many hosts, cost matters, and you know the service first:** use labels-only.
- **Spiky traffic or a need to never lose a line:** put Kafka between the agents and the indexers.
- **Counts and graphs:** send metrics to a [time series database](/?topic=time-series-database&read); keep logs for details.
- **One request across services:** add a trace id to every line, and use tracing if you need timings.

## ⚠️ Critical Mistakes

1. **Sending logs straight to the indexers.** In the storm test, 27,440 of 110k lines (24.9%) were dropped, at the moment you needed them. Put a queue between them.
2. **Letting logging block the app.** A full agent buffer must drop lines, never wait. A logger that hangs on a network call can take the service down.
3. **Plain text with no structure.** A parser per format at 1.0 ms a line, and every change to a message breaks it. Write JSON.
4. **High-cardinality labels.** An `order_id` label gives millions of streams. Keep labels to a few dozen values.
5. **No retention.** At 360 GB a day, a year in the hot tier is 131 TB. Set hot, cold and delete times on day one.
6. **Secrets in logs.** A leaked token in a line is searchable by everyone with access. Strip it at the agent.
7. **One shared partition key for a noisy service.** One service's storm saturates one partition. Key by service and host, and rate-limit per service at the agent.
8. **No trace id.** You can search a service but cannot follow a request.

## Interview Q&As

**Q: Design a Log Collection System** ([Amazon, PracHub](https://prachub.com/interview-questions/design-a-log-collection-system))

A: The prompt is a scalable system for many services across thousands of machines. Trace one line: service writes JSON, agent batches it, Kafka buffers it, indexers parse and index it, hot index plus object storage keep it, a query API reads it. Give numbers: 100k lines a second, 250 bytes, 2.16 TB a day raw, 360 GB compressed. Then reliability: an agent buffer with a limit, Kafka for bursts, retries with backoff.

**Q: Design a scalable logging system** ([Rippling, PracHub](https://prachub.com/interview-questions/design-a-scalable-logging-system))

A: This one is for a large organisation, so cover **multi-tenancy** (many teams sharing one system) and retention. Put a `tenant_id` label on every line at the agent, check it in the Query API on every search, and give each tenant a rate limit and its own retention. Say that one team's storm must not slow another's: limit per tenant at the agent and key Kafka by tenant and service.

**Q: Design an observability logging system for emitting and querying logs** ([Baseten, PracHub](https://prachub.com/interview-questions/design-an-observability-logging-system-for-emitting-and-querying-logs))

A: Split the answer into emit and query. Emit: a structured logging library (JSON, level, service, trace id) that writes to a local buffer, never blocking. Query: filter by time range, labels and words, with a limit and a cursor for paging. Say how fast you need results: for example, search within 10 seconds of the write, and a 1-hour query in under 2 seconds.

**Q: Design distributed log storage service** ([Google, PracHub](https://prachub.com/interview-questions/design-distributed-log-storage-service))

A: This is the storage layer under the pipeline: a partitioned, replicated, append-only log. Split by key into partitions, write each to a leader and 2 followers, and assign offsets in order. Reads go by offset. This is Kafka's design; see the [Kafka](/?topic=kafka&read) topic. Add retention by time and size, and compaction only if you need the latest value per key.

**Q: Why not write logs straight to Elasticsearch?**

A: A slow or busy index would back up into the app, and a storm would drop lines (24.9% in the simulator). Kafka decouples them: lines are safe on disk, and indexers read at their own pace. Say: "The buffer is what makes losing no logs possible."

**Q: What breaks at 10× the load?**

A: At 1 million lines a second, indexing is the limit: about 1,000 indexers at 1,000 lines a second each. Cut the work first: drop `DEBUG` lines, sample repeated `INFO` lines 1 in 10, and index labels only. Then scale Kafka partitions and indexers together. Watch consumer lag; if it grows, search is stale.

**Q: How do you search across 50 services for one request?**

A: Put a trace id in every line and pass it in the request headers. Then `trace_id=abc123` returns every line from every service. In a labels-only design, trace id is not a label (too many values), so the query scans lines for it; in full-text it is one lookup.

**Q: How would you test it?**

A: Send a known number of lines and count what arrives (no loss, no duplicates). Pull the indexers' power during a storm and check that the backlog drains. Fill an agent's buffer and confirm the app does not slow down.

## Related topics

- [Kafka](/?topic=kafka&read): the buffer that turns a burst into a queue.
- [Metrics monitoring](/?topic=metrics-monitoring&read): counts and trends, where logs are the detail.
- [Time series database](/?topic=time-series-database&read): how metrics are stored.
- [Message queue](/?topic=message-queue&read): why a queue between producer and consumer helps.
- [Object storage](/?topic=object-storage&read): where the compressed chunks live.

## Sources

- [Elastic documentation: the inverted index and Elasticsearch basics](https://www.elastic.co/guide/en/elasticsearch/reference/current/documents-indices.html)
- [Grafana Loki documentation: labels and cardinality](https://grafana.com/docs/loki/latest/get-started/labels/)
- [Fluent Bit documentation: the tail input and Kafka output](https://docs.fluentbit.io/manual)
- Reported questions: [PracHub, Amazon](https://prachub.com/interview-questions/design-a-log-collection-system), [PracHub, Rippling](https://prachub.com/interview-questions/design-a-scalable-logging-system), [PracHub, Baseten](https://prachub.com/interview-questions/design-an-observability-logging-system-for-emitting-and-querying-logs), [PracHub, Google](https://prachub.com/interview-questions/design-distributed-log-storage-service).
- The simulator in this topic: 60 seconds of generated lines from 5 services, measured in the browser. Its costs per line (0.4 ms JSON parse, 1.0 ms text parse, 0.04 ms a word, 0.05 ms a label line) and the 6× compression are assumptions of the model, not measurements of a product.

## Why This Matters

When something breaks at 3 a.m., the log line that explains it is on a host you may not be able to reach, or on one that no longer exists. A log aggregation system makes that line searchable within seconds. The design questions are the same ones an interviewer asks: how not to lose lines in a burst, how to keep the index from costing more than the data, and how long to keep what. If you can answer those with numbers, you can answer most pipeline questions.
