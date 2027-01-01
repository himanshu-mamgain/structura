# Distributed Tracing: Following One Request Through Many Services

> 💡 **TL;DR**: A **trace** is the full story of one request as it passes through many services. It is built from **spans**: each span is one timed step, such as "Payment: POST /charge, 63 ms", and knows which span called it, so the spans form a tree. **Distributed tracing** is the machinery that makes those spans, joins them by passing a **trace id** in a header on every call (this is **context propagation**), ships them off the request path, **samples** them because keeping all is too costly, and draws them as a **waterfall** (one bar per span, placed by time) so an engineer can see where a slow or failing request lost its time. Without it, you have logs from each service on its own and averages from metrics, and you guess which service is to blame.

## What tracing is, and the problem it solves

An online shop has three services. **Checkout** takes the order, **Inventory** checks that the item is in stock and **Payment** charges the card. A customer complains: "Pay took two seconds." Where did the two seconds go?

- **Logs** (lines of text each service writes) tell you what each service did, but each log is separate. You would have to find the right lines in three places and line them up by time.
- **Metrics** (numbers counted over time, see [Metrics & Monitoring System](/?topic=metrics-monitoring&read)) say "Payment's average latency rose". They cannot say which request, or why that one was slow.
- **A trace** follows that one request. It shows Checkout 1,865 ms in total, of which the Payment call was 1,815 ms, of which the card gateway call was 1,800 ms. You see the cause in one picture.

Without tracing you debug by guessing and by reading logs side by side. With it, you open one page and the longest bar is the answer. The idea was made well known by Google's Dapper paper (2010), and today it is a standard part of **OpenTelemetry**, a vendor-neutral set of tools and formats for traces, metrics and logs. Open-source back ends include **Jaeger** and **Zipkin**; cloud ones include AWS X-Ray.

## At a glance

| Question | Short answer |
|---|---|
| What is a trace? | All the work done for one request, across every service. It has one trace id: 32 hex characters (a 128-bit number) |
| What is a span? | One timed step inside a trace: a name, a start time, a duration, a status and a parent span |
| How are spans joined? | Each service reads the trace id and parent span id from a header and copies them onto its own spans and outgoing calls |
| Which header? | `traceparent`, defined by the W3C (World Wide Web Consortium, the web standards body) Trace Context standard |
| Who pays the cost? | The SDK (software development kit: a library you add to each service) must be cheap. Storage is the big bill |
| How do you cut storage? | Sampling: keep a share of traces. Head sampling decides at the start; tail sampling decides at the end |
| What breaks it? | A hop that does not forward the header, such as a queue, a thread pool or a scheduled job |
| Where is it stored? | Spans in a wide-column or object store keyed by trace id; a small index for search |
| How long do you keep it? | Usually 7 to 14 days of full traces; metrics and the index live longer |

## How it works underneath

### Spans and trace ids

A span has these fields. This is what one stored row looks like:

```json
{
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id": "7a6b5c4d3e2f1a09",
  "parent_span_id": "9f1d2c3b4a5e6f70",
  "service": "payment",
  "name": "card gateway",
  "start_us": 1765585800050000,
  "duration_us": 1800000,
  "status": "ERROR",
  "attributes": { "http.status_code": 502 }
}
```

`trace_id` is shared by every span of the request. `span_id` is unique to this span. `parent_span_id` names the span that called it, and it is empty only for the **root span**, the first one. The times are in microseconds (millionths of a second), so `duration_us` of 1,800,000 is 1,800 ms. `attributes` holds a few facts, such as the HTTP status.

Why 32 and 16 hex characters? A trace id is 16 bytes (128 random bits) and a span id is 8 bytes (64 bits). Random 128-bit ids collide so rarely that no central counter is needed: every service can make ids alone, with no coordination.

### Context propagation: the header

A service can only join its spans to the trace if it knows the trace id. The caller must tell it, and the only place is the call itself. The W3C standard puts it in one HTTP header:

```
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             ver trace id (32 hex)                 parent span id   flags
```

Read left to right: version `00`, the trace id, the id of the **caller's span** (which becomes the new span's parent), and the flags. Flag `01` means "sampled: record this trace" and `00` means "do not record". Every service does the same three things: read the header, make a child span with that parent, and write a new header (with its own span id) on each outgoing call.

The same must happen on every kind of hop: HTTP and remote procedure calls, message queues (copy the header into message metadata), thread pools and background jobs. A hop that forgets splits the trace in two. The simulator on this page shows what that looks like: the Payment half starts a new trace with a new id, and no tool can join them.

### Getting spans out without slowing the request

Tracing must never make the user wait, and must never fail a request. So:

1. The SDK creates the span in memory (a few microseconds).
2. When the span ends, it goes into a buffer in the same process.
3. A background thread sends the buffer, in batches (for example every 5 s or when it holds 512 spans), to a **Collector Agent** on the same machine, using OTLP (OpenTelemetry Protocol, the standard format for sending telemetry).
4. If the buffer fills because the agent is down, the SDK **drops** spans instead of blocking.

The agent then adds host details, may filter, and forwards the spans to a queue such as [Distributed Message Queue](/?topic=message-queue&read), so a burst does not overload the stores.

### Sampling: the central trade-off

Keeping every span is expensive. This table follows one example all the way: **1k requests a second**, each making **7 spans** of about **500 bytes**.

| Step | Calculation | Result |
|---|---|---|
| Spans a second | 1k × 7 | 7k |
| Bytes a second | 7k × 500 B | 3.5 MB |
| Bytes a day | 3.5 MB × 86,400 s | 302.4 GB |
| At 20k requests a second | 302.4 GB × 20 | 6.05 TB a day |
| Head sampling, keep 1% | 302.4 GB × 0.01 | 3.02 GB a day |
| Tail sampling | 1% errors + 1% slow + 1% of the other 98%: 0.02 + 0.98 × 0.01 = 0.0298 | 2.98%, about 9 GB a day |

So you keep a share. There are two ways to choose.

**Head sampling** decides at the start of the trace, in the first service, before anything has happened. The usual rule uses the trace id, so every service reaches the same answer without talking. Example: take the last 8 hex digits of `4bf92f3577b34da6a3ce929d0e0e4736`, which are `0e0e4736`. As a number that is 235,816,758. Then 235,816,758 mod 100 = 58. The rule is "keep if below 1", so this trace is **dropped**. It is cheap: an unsampled request makes no spans at all. But it is blind: it drops 99% of slow and failing requests, exactly the ones you wanted. (Google's Dapper paper kept about 1 in 1,024 requests, which worked for it because Google's traffic was so large that even a thin slice had many examples of every problem.)

**Tail sampling** decides at the end. The Sampler gathers every span of a trace, waits for it to look finished (30 s here), then applies rules: keep if any span has an error, keep if it took 1 s or more, otherwise keep 1% by trace id. It keeps nearly every bad trace. The costs:

- **Memory.** All spans must wait. 7k spans a second × 30 s × 500 B = 105 MB at 1k requests a second, and 2.1 GB at 20k.
- **Routing.** All spans of one trace must reach the same Sampler instance, so the queue is partitioned by trace id.
- **Everything is recorded and sent first**, so the SDKs and the network still carry 100% of the spans. Only the storage is saved.

Many companies combine them: a cheap head sample for the baseline, plus tail rules for errors and slow traces.

### Storing and searching

There are two questions, and each wants its own store:

- **"Show me trace X."** One read by trace id, so spans are stored **keyed by trace id** (Cassandra or an object store). The whole trace is one partition.
- **"Find slow checkouts in the last hour."** A search over a few fields, so a small **index** holds one entry per trace: root service, root name, services touched, start time, duration and an error flag. Index only those. Indexing every attribute makes the index bigger than the data.

## How to choose

| If your situation is… | Choose | Why |
|---|---|---|
| A few services and low traffic (under about 100 requests a second) | Keep everything (100%) | Storage is small, and you never miss a trace |
| Large traffic, tight budget, you mostly look at averages | Head sampling at 1% to 10% | Cheapest; the SDK does no work for dropped traces |
| You debug individual slow or failing requests | Tail sampling with error and latency rules | Keeps the traces you need; plan the memory |
| Both | Head for the baseline plus tail for errors and slow traces | Cost control with a safety net |
| Traces break at queues or jobs | Fix propagation first, then sample | Perfect sampling of broken traces is still broken |
| You only want "is it slow?" | Metrics, not traces | Metrics are far cheaper for averages and alerts |

## ⚠️ Critical Mistakes

1. **Sampling at 1% at the head and expecting to debug errors.** Of 100 failing requests, about 99 are gone before they start. Use tail rules for errors and slow traces.
2. **Not propagating through queues and thread pools.** The trace splits at the first async hop, and you see two half-stories. Copy the header into message metadata and into the context that a thread pool carries.
3. **Doing the export on the request path.** A synchronous call to the collector turns a tracing outage into a site outage. Buffer in memory and drop when full.
4. **Putting secrets and personal data in span attributes.** URLs with tokens, emails and card numbers end up in a store many people can read. Redact in the SDK.
5. **Indexing every attribute.** Attributes such as a user id have millions of values, so the index grows like the data. Index a few fields and search the rest inside a single trace.
6. **Trusting timestamps blindly.** Servers' clocks differ by a few milliseconds (the network time protocol (NTP) keeps them close but not equal), so a child can appear to start before its parent. Draw by parent links, and treat times as approximate.
7. **Tail sampling without memory planning.** At 20k requests a second the buffer is 2.1 GB; with a 5-minute wait it is 21 GB. Size it, and drop healthy traces first when it is full.

## Interview Q&As

Reported questions first, then the follow-ups interviewers push with.

**Q: Design a company-wide monitoring system** ([LinkedIn, PracHub](https://prachub.com/interview-questions/design-a-company-wide-monitoring-system))
A: Reported as a close variant: the system covers telemetry from many services and hosts, with querying, alerting and dashboards, and trade-offs such as cardinality, retention and backpressure. Split it into the three signals. Metrics go to a time series store, logs to a search store, and traces to the design above. Say that the three share one idea, the **service name and trace id on every record**, so you can jump from an alert to a trace to its logs. Then spend your time on the shared problems: collect with a local agent, buffer in a queue so a burst does not drop data (backpressure), and keep high-cardinality tags (a field with many different values, like a user id) out of metrics.

**Q: Design a distributed tracing system that handles millions of spans per second across thousands of services** (reported on Prepfully and InterviewPal without a company named here: [Prepfully](https://prepfully.com/answers/tracing-system))
A: Start with numbers: 1 million spans a second × 500 B = 500 MB a second, 43 TB a day, so you must sample and partition. Then draw the path: SDK, local agent, queue keyed by trace id, sampler, store by trace id, small index, query service. Then the three hard parts: propagation, sampling and cost. Say "I would sample at the tail for errors and slow traces, plus a small head sample for a baseline."

**Q: How does a trace id get from one service to the next, including across a message queue?**
A: In the `traceparent` header on HTTP calls. For a queue, the producer copies the trace id and its span id into the message's metadata (headers), and the consumer reads them and starts its span with that parent. If one consumer handles a batch from many traces, give the batch span **links** to each message's span, because a span has only one parent.

**Q: Head or tail sampling, and why?**
A: Head is cheap and consistent but blind; it keeps 1% of failures as well as 1% of successes. Tail sees the whole trace, so it can keep every error and slow trace, but it must buffer all spans for the wait time (105 MB at 1k requests a second, 2.1 GB at 20k) and route a trace's spans to one place. Say: "Head for cost, tail for debugging; I would do both."

**Q: How do you keep tracing from slowing the services?**
A: Create spans in memory, never wait on the network: buffer, send in batches from a background thread to a local agent, and **drop** spans when the buffer is full. Sample at the head so unsampled requests create nothing. The target is under 1% extra CPU and latency, and a tracing outage must never cause a request to fail.

**Q: Why not just use logs with a request id?**
A: A request id in every log line is a good start, and it is a poor man's trace. But it gives no timing tree (no parent links, so you cannot tell what ran in parallel and what was waiting), no search by duration, and you must gather lines from many log stores. Traces make the structure explicit and queryable.

**Q: What breaks at 10 times the load?**
A: Three things. The queue and Sampler need more partitions (the trace id key keeps each trace together). Tail memory grows 10 times (2.1 GB becomes 21 GB), so lower the wait or drop healthy traces first. The Trace Store grows 10 times, so cut retention, or lower the baseline rate. Say that the first rule to change is the baseline rate, not the error rule.

**Q: How would you test it?**
A: Run a synthetic request that crosses every hop, including each queue and job, and assert that one trace id appears on all the spans and that every non-root span has a parent in the trace. Alert on the share of traces with orphan spans: a rising rate means a hop lost the header.

## Related topics

- [Metrics & Monitoring System](/?topic=metrics-monitoring&read): the cheap numbers that tell you something is wrong, before a trace shows where.
- [Log Aggregation](/?topic=log-aggregation&read): the third signal; put the trace id in every log line.
- [Distributed Message Queue](/?topic=message-queue&read): the queue that holds spans, and a hop where the header is often lost.
- [Time Series Database](/?topic=time-series-database&read): where the metrics live.
- [Circuit Breaker](/?topic=circuit-breaker&read): a trace often shows which dependency to protect.

## Sources

- W3C, [Trace Context](https://www.w3.org/TR/trace-context/): the `traceparent` header, version 00.
- Google, [Dapper, a Large-Scale Distributed Systems Tracing Infrastructure](https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/) (2010): spans, low overhead and sampling.
- OpenTelemetry, [Sampling](https://opentelemetry.io/docs/concepts/sampling/): head and tail sampling.
- Jaeger, [Documentation](https://www.jaegertracing.io/docs/): an open-source tracing back end.
- Question reports: [PracHub](https://prachub.com/interview-questions/design-a-company-wide-monitoring-system) and [Prepfully](https://prepfully.com/answers/tracing-system) (found by search; the pages could not be re-opened from the build machine).

## Why This Matters

In a system of many services, "it is slow" has no owner until you can see the request's path. Tracing turns a long argument into one picture, shortens outages, and shows you which dependency to fix or protect. In interviews it shows that you think about the cost of observing a system (sampling, memory, overhead) and not only about drawing boxes.
