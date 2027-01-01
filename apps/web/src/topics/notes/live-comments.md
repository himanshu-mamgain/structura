# Live Comments (Live Video Chat)

> 💡 **TL;DR**: A **live comment system** lets thousands or millions of people watching a live video see each other's comments within about a second. Saving a comment is easy. The hard part is **fan-out** (copying one message to many receivers): one comment to 1 million viewers is 1 million deliveries. You solve it with a fast live path (Pub/Sub, no disk), gateway servers that each serve about 50k viewers, one batch message per second, and sampling to about 10 comments a second, because a person cannot read more.

## What it is, and what problem it solves

A **live stream** is a video that is being recorded and shown at the same moment: a football match, a game, a product launch. Viewers can type **comments** that appear for everybody, like a stadium crowd you can read. Facebook Live, Twitch and YouTube live chat all work this way.

**Fan-out** means one input becomes many outputs. A comment is one input. With 1 million viewers, it must become 1 million outputs. The load is therefore not "comments per second" but:

`load = viewers × comments per second`

Take Mia, who watches a match with 1 million other people. 200 comments a second are posted. A first, simple design pushes each comment to each viewer: 1,000,000 × 200 = **200 million pushes a second**. No set of servers you can afford does that in real time. Meanwhile, saving 200 comments a second in a database is nothing: 200 × 120 B = 24 kB a second.

Without a good design you would get one of two bad outcomes: comments arrive minutes late (servers are overloaded and queues grow), or the servers fall over. The rest of this note is how to avoid both.

## At a glance

| Part | What it is | Number in our example |
|---|---|---|
| Comment | A short JSON message: user, text, time | about 120 B |
| Gateway | A server that holds many open viewer connections | about 50k connections each (our assumption) |
| Pub/Sub | Publish and subscribe: a message sent to a channel reaches everyone who subscribed | 1 channel per stream |
| SSE | Server-sent events: a one-way stream from server to browser over normal HTTP | 1 open connection per viewer |
| Tick | How often a gateway sends a batch | 1 s |
| Screen cap | The most comments one phone shows a second | 10 |
| Gateways needed | 1,000,000 ÷ 50,000 | 20 |

## How it works underneath

### The two paths

A comment takes two paths at once after it passes moderation.

- **The live path** goes to **Pub/Sub** and then to the gateways. It does not touch a disk, so it is fast (a few milliseconds). If something is lost here, one viewer misses one comment on screen.
- **The slow path** goes to a **queue** (Kafka: a durable log that producers append to and consumers read from) and then a **Comment Writer** saves it in the **Comment Store** (Cassandra: a database that spreads rows over many servers). It is for replay, for people who join late, and for catching up. If it is slow, the live view still works.

Splitting the paths is the first big idea. If you made viewers wait for the database, a slow disk would delay every viewer.

### Gateways: subscribe once, not a million times

A **gateway** is a server that keeps many connections open to viewers. Each viewer holds one open **SSE** connection. SSE (server-sent events) is a browser feature: the page opens a normal HTTP request, and the server keeps it open and writes small text events whenever it likes. The browser reconnects by itself, and sends the id of the last event it saw in a `Last-Event-ID` header.

Each gateway subscribes to the stream's Pub/Sub channel **once**, no matter how many viewers it holds. So Pub/Sub sends `gateways × comments` messages, not `viewers × comments`:

| | Every viewer subscribes | Gateways subscribe |
|---|---|---|
| Subscribers to the channel | 1,000,000 | 20 |
| Messages out of Pub/Sub for 200 comments a second | 200,000,000 | 20 × 200 = 4k |

### Batch, sample, and encode once

Even with 20 gateways, each gateway still has 50,000 viewers to write to. If it writes every comment to every viewer, one gateway does 50,000 × 200 = **10 million socket writes a second**. One server manages about 200k small writes a second (our assumption: a tuned server on modern hardware, so measure yours). That is 50 times too much.

Two changes fix it:

1. **Batch.** Collect comments for 1 second (the **tick**), then send one message with all of them. Writes per gateway fall from 10 million to 50,000 a second (one per viewer).
2. **Sample.** A person cannot read 200 comments a second. About 10 a second fills a phone screen. So the gateway keeps 10 of the 200 for the live view (pinned and verified users first, the rest picked at random) and drops the rest *from the live view only*. All are still in the Comment Store.

A third trick: the batch is the same for every viewer on that gateway, so the gateway builds (**encodes**) the message **once** and writes the same bytes to 50,000 connections. Building the message costs the same for 1 viewer or 50,000.

### One comment, followed all the way

Mia types "what a goal!" on her phone. Our stream has 1 million viewers and 200 comments a second.

| Step | What happens | Time |
|---|---|---|
| 1 | Phone sends `POST /streams/8841/comments` with a `client_id` | 30 ms network |
| 2 | API Server returns `202 Accepted` and passes it to the Moderation Filter | 2 ms |
| 3 | Filter checks the rate limit (3 comments in 10 s, limit 10), blocklist and spam score (0.02, block above 0.8) | 5 ms |
| 4 | Comment is published to channel `stream:8841` and also produced to Kafka with key `8841` | 2 ms |
| 5 | Kafka consumer inserts the row into Cassandra (not on the live path) | about 20 ms later |
| 6 | Each of 20 gateways receives it from Pub/Sub and adds it to its buffer | 3 ms |
| 7 | At the next tick (0 to 1,000 ms later), the gateway keeps 10 of that second's 200, encodes once, and writes to its 50,000 connections | up to 1,000 ms |
| 8 | Every phone shows it. Mia's phone matches the `client_id` and replaces her grey "sending…" bubble | 50 ms network |

So a comment is on screen within about 1.1 s in the worst case and about 0.6 s on average. The sampling means Mia's comment is shown with probability about 10 ÷ 200 = 5% for the other viewers if it is not pinned. That is the honest cost of reading a screen that moves this fast: pinned comments, comments from the streamer and comments with many likes get priority; the Comment Store keeps all of them.

### What each limit means

The numbers come from three limits of one gateway:

- **Connections:** about 50k each. Idle connections are cheap (a server can hold hundreds of thousands), but each needs memory for buffers, so 50k is a safe starting point.
- **Socket writes:** about 200k a second. A *write* is one `send` call to one connection.
- **Network card:** a 10 gigabit card carries 10 Gbit ÷ 8 = 1.25 GB a second.

For 1 million viewers and 10 comments in a batch, each gateway sends 50,000 × (10 × 120 B + 60 B) = 50,000 × 1,260 B = **63 MB a second** (504 Mbit a second), about 5% of the card. Without sampling at 5,000 comments a second it would be 50,000 × (5,000 × 120 + 60) = 30 GB a second: 24 times the card. Batching alone is not enough at that rate: you must sample.

## Real code

The first block is one gateway. `onPubSubMessage` only appends to a list. A timer runs once a second, keeps at most 10 comments (pinned ones first, the rest chosen by **reservoir sampling**: a way to pick `k` items fairly from a list in one pass), builds one SSE frame, and writes it to every connection.

```js
const SCREEN_CAP = 10
let buffer = []
const connections = new Set() // each is an open SSE response

export function onPubSubMessage(comment) { buffer.push(comment) }

setInterval(() => {
  if (buffer.length === 0) return
  const batch = sample(buffer, SCREEN_CAP)
  const frame = `id: ${batch[batch.length - 1].id}\ndata: ${JSON.stringify(batch)}\n\n`
  for (const res of connections) res.write(frame) // same bytes for everyone
  buffer = []
}, 1000)
```

`id:` is the SSE field the browser sends back as `Last-Event-ID` after a reconnect. The empty line at the end ends one event. `1000` is the tick in milliseconds.

The second block is the viewer. `EventSource` is the browser's SSE client. A comment can arrive twice (once from the live stream and once from a catch-up), so the page keeps a set of ids it has shown.

```js
const seen = new Set()
const es = new EventSource('/streams/8841/live')
es.onmessage = (e) => {
  for (const c of JSON.parse(e.data)) {
    if (seen.has(c.id)) continue // no duplicates after a reconnect
    seen.add(c.id)
    show(c)
  }
}
```

The saved copy lives in one Cassandra partition per stream. `timeuuid` is a time-based unique id, so sorting by it sorts by time. The first query is the last 50 for a late viewer (120 B × 50 = 6 kB). The second is the catch-up after a reconnect.

```sql
CREATE TABLE comments (
  stream_id bigint, comment_id timeuuid, user_id bigint, text text, status text,
  PRIMARY KEY ((stream_id), comment_id)
) WITH CLUSTERING ORDER BY (comment_id DESC);

SELECT comment_id, user_id, text FROM comments WHERE stream_id = 8841 LIMIT 50;
```

## How to choose

| Question | Choose | Why |
|---|---|---|
| How do viewers receive? | SSE for receive-only; WebSocket if the same socket must also send | SSE is plain HTTP, reconnects by itself, and works through most proxies |
| How do you send? | A normal POST | It is easy to retry, rate-limit and moderate, and needs no long-lived upload connection |
| Pub/Sub? | Redis Pub/Sub (fast, no disk) or Kafka (durable, slower) | Live path should lose a comment before it loses speed; the slow path is the durable one |
| Fewer than 10k viewers | One gateway, no sampling | 10k × 10 comments = 100k writes a second fits one server |
| 100k viewers | 2 gateways, batch every second | 50k per gateway, batching needed above about 4 comments a second |
| 1 million viewers | 20 gateways, batch and sample | Sampling is needed above 10 comments a second |
| Moderation | Before publish for big streams | An audience of 1 million cannot un-see a comment |

## Cost and where it stops

- **Cost.** At 1 million viewers, 10 comments a batch: 1.26 GB a second out of the gateways. At typical cloud prices this is the largest bill in the design, which is why you sample.
- **Limit: freshness.** Batching adds up to 1 second. For a 1-second tick that is fine for a match. A trading screen would need 100 ms ticks.
- **Limit: order.** Two comments posted within the same few milliseconds may appear in different orders for different viewers. Nobody can tell.
- **Limit: loss.** The live view may drop comments; the store does not.
- **Alternative: polling.** Asking "anything new?" every 2 s from 1 million viewers is 500k requests a second and still up to 2 s late.

## ⚠️ Critical Mistakes

- **Writing to the database before showing the comment.** One slow disk delays every viewer. Publish first, save in parallel.
- **One Pub/Sub subscription per viewer.** Your Pub/Sub then has 1 million subscribers and does 200 million sends a second. Subscribe once per gateway.
- **Encoding the message per viewer.** JSON-encoding 50,000 times a second per comment wastes CPU. Encode once per tick.
- **Sending every comment to everyone.** At 5,000 comments a second a phone cannot show them and the network card cannot carry them.
- **No jitter on reconnect.** After an outage, 1 million phones reconnect in the same second and knock the gateways over again. Add a random delay (jitter) of a few seconds.
- **Trusting the client.** Check the user, the rate and the text on the server, before publishing.
- **Dropping the `client_id`.** Without it the sender sees their own comment twice, or never gets the "sent" tick.

## Interview Q&As

**Q: Design a real-time comment system for live video, such as Facebook Live, with millions of viewers** ([Meta, PracHub](https://prachub.com/interview-questions/design-real-time-live-comments))
A: Start by saying the load is viewers × comments a second, not the database writes. Draw two paths: moderation, then Pub/Sub to gateways (live), and Kafka to Cassandra (saved). Each gateway subscribes once, buffers for 1 s, samples to about 10 comments, encodes once and writes to its 50k SSE connections. Give the numbers: 20 gateways for 1 million viewers, 4k Pub/Sub messages a second for 200 comments a second, 63 MB a second per gateway. Say this in the interview: "Naive fan-out is 200 million pushes a second, so I batch and sample."

**Q: Design a live comment overlay that stays synchronized with a video during live viewing, replay, seeking and reconnects** ([ByteDance, PracHub](https://prachub.com/interview-questions/design-a-synchronized-live-comment-overlay))
A: Give each comment two times: when it was posted and the video time it belongs to (the **playback offset**). In live viewing the overlay shows comments as they arrive. In replay and after a seek, the client asks the Comment Store for comments between `offset` and `offset + 30 s`, keyed by `(stream_id, offset bucket)`, and shows each when the video clock reaches its offset. After a reconnect, resend `Last-Event-ID` and de-duplicate by comment id.

**Q: Design a real-time comment system front end with optimistic updates** ([Cohere, PracHub](https://prachub.com/interview-questions/design-a-real-time-comment-system-front-end-with-optimistic-updates))
A: Show the sender's comment at once as "sending" with a `client_id`. When the same id comes back through the stream, mark it sent. On failure, show a retry button and keep it in order. Keep a list capped at a few hundred items and render only what is visible, because the server may send about 10 comments a second.

**Q: Why not just let every viewer subscribe to the Pub/Sub channel?**
A: The channel would have 1 million subscribers and send 200 million messages a second. With gateways it has 20 subscribers and sends 4k. Gateways also hold the connection state (who is connected, last event id).

**Q: What breaks at 10× the load, say 10 million viewers?**
A: You need 200 gateways. Pub/Sub still sends only 200 × 200 = 40k messages a second, which is fine. The total outbound bandwidth is 12.6 GB a second, so look at the cost and put gateways in several regions, each subscribing to its region's Pub/Sub. Also split a hot channel into a few shards if one channel carries more than a few thousand comments a second.

**Q: How does a viewer who lost signal catch up with no gaps and no duplicates?**
A: Every comment has a time-ordered id. SSE sends the last id with the reconnect. The gateway reads comments newer than that id from the store, sends them, then joins the live stream. The client de-duplicates by id, because a comment can arrive both ways.

**Q: How does moderation work, and how does a delete reach people who already saw the comment?**
A: Moderation (rate limit, blocklist, spam score) runs before publishing, in about 5 ms. For a delete, publish a small "hide comment id" event on the same channel. Gateways forward it in the next batch, and the app removes the comment. The store row is marked `removed`.

**Q: How would you test it?**
A: Run a load test with simulated viewers, 50k per test machine, at 10, 200 and 5,000 comments a second. Watch the 99th-percentile delay from POST to display, writes per gateway, bytes out and backlog size. Then kill a gateway and check that the viewers reconnect with no gaps. Structura's simulator on this page shows the same numbers.

## Related topics

- [Chat system](/?topic=chat-system&read): one-to-one and group chat, where each message must be delivered to a few people and kept.
- [Scaling WebSockets](/?topic=websocket-scaling&read): connections instead of requests, and reconnect storms.
- [Message queue](/?topic=message-queue&read): the slow path.
- [Video streaming](/?topic=video-streaming&read): the video that the comments sit on top of.
- [Notification system](/?topic=notification-system&read): another fan-out system, with retries.
- [Rate limiter](/?topic=rate-limiter&read): the per-user limit in the Moderation Filter.

## Sources

- [PracHub: design real-time live comments (reported at Meta)](https://prachub.com/interview-questions/design-real-time-live-comments)
- [PracHub: design a synchronized live comment overlay (reported at ByteDance)](https://prachub.com/interview-questions/design-a-synchronized-live-comment-overlay)
- [PracHub: real-time comment system front end (reported at Cohere)](https://prachub.com/interview-questions/design-a-real-time-comment-system-front-end-with-optimistic-updates)
- [MDN: Using server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)
- [Redis: Pub/Sub](https://redis.io/docs/latest/develop/interact/pubsub/)
- Capacity figures (50k connections, 200k writes a second per gateway) are assumptions for the example, not vendor limits. Measure your own servers.

## Why This Matters

Live comments are the clearest example of a fan-out problem, and the same answer appears in live sports scores, auctions, stock tickers and notifications. The habit to learn: before choosing technologies, multiply (receivers × messages a second), compare it with what one server can do, and then cut the product until the number fits. Interviewers at Meta, ByteDance and others ask it to see whether you notice that the database is not the bottleneck.
