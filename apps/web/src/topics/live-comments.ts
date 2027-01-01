import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Live comments on a live video (Facebook Live, Twitch chat, YouTube live chat). The hard part is
// not storing comments: it is fan-out. One comment must reach every viewer, so the work is
// viewers × comments per second. The simulator computes that load against two limits of ONE
// gateway server (assumptions, stated in the note): about 50k open connections and about 200k small
// socket writes a second, and a 10 gigabit network card (1.25 GB a second).

const COMMENT_BYTES = 120 // one comment as JSON: user, text, time
const FRAME_BYTES = 60 // headers of one pushed message
const CONNS_PER_GATEWAY = 50_000
const WRITES_PER_S = 200_000
const NIC_BYTES_PER_S = 1_250_000_000
const SCREEN_CAP = 10 // comments a person can follow on a phone screen per second
const TICK_MS = 1000
const HISTORY = 50

const VIEWER = 'Viewer (posts a comment)'
const API = 'API Server'
const MOD = 'Moderation Filter'
const QUEUE = 'Comment Queue (Kafka)'
const WRITER = 'Comment Writer'
const STORE = 'Comment Store (Cassandra)'
const PUBSUB = 'Pub/Sub (one channel per stream)'
const GWA = 'Gateway A (SSE connections)'
const GWB = 'Gateway B (SSE connections)'
const BATCH = 'Batch & Sample (1 s tick)'
const OTHERS = 'Other Viewers (watching)'

const MODES = ['Send each comment at once', 'Batch every 1 s', 'Batch every 1 s, show at most 10'] as const

const num = (s: string) => Number(s.replace(/[^\d]/g, '')) || 0
const fmt = (x: number) => (x >= 10_000 && x % 1000 === 0 ? shortNumber(x) : x.toLocaleString('en-US'))
const mb = (b: number) =>
  b >= 1e9 ? `${Number((b / 1e9).toFixed(2))} GB` : b >= 1e6 ? `${Number((b / 1e6).toFixed(1))} MB` : `${Number((b / 1e3).toFixed(1))} kB`

/** The load one gateway carries each second, for a delivery mode. */
export function gatewayLoad(viewers: number, rate: number, mode: string) {
  const gateways = Math.max(1, Math.ceil(viewers / CONNS_PER_GATEWAY))
  const perGw = Math.ceil(viewers / gateways)
  const each = mode === MODES[0]
  const shown = mode === MODES[2] ? Math.min(rate, SCREEN_CAP) : rate
  const writes = each ? perGw * rate : perGw
  const bytes = each ? perGw * rate * (COMMENT_BYTES + FRAME_BYTES) : perGw * (shown * COMMENT_BYTES + FRAME_BYTES)
  const over = Math.max(writes / WRITES_PER_S, bytes / NIC_BYTES_PER_S)
  return { gateways, perGw, shown, writes, bytes, over, ok: over <= 1 }
}

const simulator: Simulator = {
  fields: [
    { id: 'viewers', label: 'Viewers on the stream', options: ['10k viewers', '100k viewers', '1 million viewers'] },
    { id: 'rate', label: 'Comments posted per second', options: ['10 a second', '200 a second', '5,000 a second'] },
    { id: 'mode', label: 'How gateways deliver', options: [...MODES] },
  ],
  defaults: { viewers: '1 million viewers', rate: '200 a second', mode: MODES[2] },
  run({ viewers, rate, mode }) {
    const v = viewers.startsWith('1 million') ? 1_000_000 : num(viewers) * (viewers.includes('k') ? 1000 : 1)
    const r = num(rate)
    const L = gatewayLoad(v, r, mode)
    const naive = v * r
    const perDayBytes = r * 7200 * COMMENT_BYTES
    const input = `${shortNumber(v)} viewers, ${fmt(r)} comments a second, ${mode.toLowerCase()}`
    const steps: Trace['steps'] = []

    steps.push(
      {
        text: `Mia is watching a live match and types "what a goal!". Her phone sends it to the API Server over HTTPS. It is a normal POST: only the watching side needs a long-lived connection.`,
        nodes: [VIEWER, API],
        data: `POST /streams/8841/comments\n{"text":"what a goal!","client_id":"c-7f3a"}\n→ 202 Accepted   (client_id lets the app match the echo to its own message)`,
      },
      {
        text: `The Moderation Filter runs first, because a comment that is seen by ${shortNumber(v)} people cannot be taken back. It checks a per-user rate limit, a blocklist and a spam score, in about 5 ms. Only a comment that passes goes on.`,
        nodes: [API, MOD],
        data: `user mia: 3 comments in the last 10 s (limit 10) ✓\nblocklist: no match ✓\nspam score 0.02 (block above 0.8) ✓\n→ allowed`,
      },
      {
        text: `The filter sends the comment down two paths at once. The live path goes to Pub/Sub, so viewers see it fast. The slow path goes to the Comment Queue, so it is saved later without making viewers wait for a disk. Both are keyed by the stream id, so one stream's comments stay in order.`,
        nodes: [MOD, PUBSUB, QUEUE],
        data: `live path:  PUBLISH stream:8841 {"id":"01J8…","u":"mia","t":"what a goal!"}\nslow path:  produce(topic=comments, key=8841, value=…)\nlive path waits for: nothing on disk`,
      },
      {
        text: `On the slow path the Comment Writer reads the queue and inserts rows into the Comment Store. Comments arrive at ${fmt(r)} a second, which is ${fmt(r)} × ${COMMENT_BYTES} B = ${mb(r * COMMENT_BYTES)} a second, small for one partition. A 2-hour stream stores ${mb(perDayBytes)}. This copy is for replay and for people who join late.`,
        nodes: [QUEUE, WRITER, STORE],
        data: `INSERT INTO comments (stream_id, comment_id, user_id, text) VALUES (8841, 01J8…, 'mia', 'what a goal!')\nwrites/s: ${fmt(r)}   bytes/s: ${fmt(r * COMMENT_BYTES)}   2 h of stream: ${mb(perDayBytes)}`,
      },
      {
        text: `Pub/Sub does not talk to ${shortNumber(v)} phones. Each gateway server subscribes to the stream's channel once. With ${fmt(CONNS_PER_GATEWAY)} connections per server, ${shortNumber(v)} viewers need ${L.gateways} gateway${L.gateways > 1 ? 's' : ''}, so Pub/Sub sends ${fmt(L.gateways * r)} messages a second instead of ${fmt(naive)}.`,
        nodes: [PUBSUB, GWA, GWB],
        data: `gateways = ceil(${fmt(v)} ÷ ${fmt(CONNS_PER_GATEWAY)}) = ${L.gateways}\nPub/Sub messages per second = ${L.gateways} gateways × ${fmt(r)} comments = ${fmt(L.gateways * r)}\nif every viewer subscribed: ${fmt(v)} × ${fmt(r)} = ${fmt(naive)}`,
      },
    )

    if (mode === MODES[0]) {
      steps.push({
        text: `Each gateway pushes every comment to each of its ${fmt(L.perGw)} open connections at once. That is ${fmt(L.perGw)} × ${fmt(r)} = ${fmt(L.writes)} socket writes a second per server. One server manages about ${fmt(WRITES_PER_S)}. ${L.writes <= WRITES_PER_S ? 'This stream fits.' : `That is ${Number(L.over.toFixed(1))} times too much.`}`,
        nodes: [GWA, GWB, OTHERS],
        data: `writes per gateway per s = ${fmt(L.perGw)} viewers × ${fmt(r)} = ${fmt(L.writes)}\nlimit ≈ ${fmt(WRITES_PER_S)}\nbytes per gateway per s = ${mb(L.bytes)} (network card: ${mb(NIC_BYTES_PER_S)})`,
      })
    } else {
      steps.push(
        {
          text: `Each gateway puts new comments in a buffer and wakes up once a second. The Batch & Sample step takes everything that arrived in that tick. In this tick that is ${fmt(r)} comments.`,
          nodes: [GWA, GWB, BATCH],
          data: `tick = ${TICK_MS} ms   buffer: ${fmt(r)} comments (${mb(r * COMMENT_BYTES)})`,
        },
        mode === MODES[2] && r > SCREEN_CAP
          ? {
              text: `A phone screen can only show about ${SCREEN_CAP} comments a second before it is unreadable. So the gateway keeps ${SCREEN_CAP} of the ${fmt(r)} (it prefers pinned and verified users, then picks the rest at random) and drops ${fmt(r - SCREEN_CAP)}. It encodes the result once and writes the same bytes to every connection.`,
              nodes: [BATCH, GWA, GWB],
              data: `kept: ${SCREEN_CAP} of ${fmt(r)}   dropped from the live view: ${fmt(r - SCREEN_CAP)} (all still saved in the Comment Store)\nmessage = ${SCREEN_CAP} × ${COMMENT_BYTES} B + ${FRAME_BYTES} B = ${fmt(L.shown * COMMENT_BYTES + FRAME_BYTES)} B`,
            }
          : {
              text: `All ${fmt(r)} comments go into one message. The gateway builds the message once and writes the same bytes to each of its ${fmt(L.perGw)} connections, so the cost of building it does not grow with the number of viewers.`,
              nodes: [BATCH, GWA, GWB],
              data: `message = ${fmt(L.shown)} × ${COMMENT_BYTES} B + ${FRAME_BYTES} B = ${fmt(L.shown * COMMENT_BYTES + FRAME_BYTES)} B\nwrites per gateway per s = ${fmt(L.perGw)} (one per viewer)`,
            },
        {
          text: `Each viewer now gets one message a second. A gateway makes ${fmt(L.perGw)} writes a second (limit ≈ ${fmt(WRITES_PER_S)}) and sends ${mb(L.bytes)} a second (a 10 gigabit card carries ${mb(NIC_BYTES_PER_S)}). ${L.ok ? 'Both fit.' : `The network card is the limit: it is ${Number(L.over.toFixed(1))} times over.`}`,
          nodes: [BATCH, OTHERS],
          data: `writes per gateway per s = ${fmt(L.writes)}\nbytes per gateway per s = ${fmt(L.perGw)} × ${fmt(L.shown * COMMENT_BYTES + FRAME_BYTES)} B = ${mb(L.bytes)}\nwhole stream: ${mb(v * (L.shown * COMMENT_BYTES + FRAME_BYTES))} a second to ${fmt(v)} viewers`,
        },
      )
    }

    const lateAt = Math.round(10 * (L.over - 1))
    steps.push({
      text: L.ok
        ? `Result: it works. A comment reaches viewers ${mode === MODES[0] ? 'in about 50 ms' : `in at most ${TICK_MS} ms (the wait for the next tick) plus about 50 ms of network time`}. Each gateway runs at ${Math.round(L.over * 100)}% of its tightest limit, so there is room for a spike.`
        : `Result: it breaks. Each second of comments takes ${Number(L.over.toFixed(1))} seconds to send, so a queue grows inside every gateway. After 10 s of the stream, viewers see comments that are about ${fmt(lateAt)} s old, and memory keeps growing until the server falls over. Batching and sampling are not an optimisation here; they are the design.`,
      nodes: [OTHERS, BATCH, ...(L.ok ? [] : [GWA, GWB])],
      data: `gateways: ${L.gateways}   viewers per gateway: ${fmt(L.perGw)}\nload vs tightest limit: ${Number((L.over * 100).toFixed(0)).toLocaleString('en-US')}%   ${L.ok ? 'OK' : `backlog after 10 s ≈ ${fmt(lateAt)} s of delay`}`,
    })
    steps.push({
      text: `A new viewer opens the stream late. Its phone opens one SSE connection (server-sent events: a one-way stream over normal HTTP) to a gateway. The gateway first sends the last ${HISTORY} comments from the Comment Store (a cache in front of it in practice), then the live ones, so the screen is not empty.`,
      nodes: [OTHERS, GWA, STORE],
      data: `GET /streams/8841/live   Accept: text/event-stream\nSELECT … FROM comments WHERE stream_id = 8841 ORDER BY comment_id DESC LIMIT ${HISTORY}   (≈ ${mb(HISTORY * COMMENT_BYTES)})\nthen: id: 01J8…  data: {…}  once a second`,
    })
    return { input, steps }
  },
}

export const liveComments: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'live-comments',
  title: 'Live Comments (Live Video Chat)',
  blurb: 'How one comment reaches a million viewers of a live stream in about a second',
  guides: ['primer-asynchronism', 'primer-communication', 'primer-availability-vs-consistency'],
  takeaways: [
    'Live comments are a fan-out problem: the work is viewers × comments per second, not the writes into the database.',
    'Use two paths: a live path (Pub/Sub, no disk) for speed, and a slow path (queue, then store) for replay and late joiners.',
    'Gateways subscribe to a stream once each, so Pub/Sub carries gateways × comments, not viewers × comments.',
    'Batch comments every second and encode the message once per gateway: the cost no longer grows with every comment.',
    'A person can read about 10 comments a second, so sampling the live view is correct, not a loss; the Comment Store keeps all of them.',
    'Use SSE (one-way push over HTTP) for viewers and a plain POST for sending; reconnect with a last-seen id to catch up.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'persist', label: 'Slow path (saved for replay)' },
      { id: 'gateways', label: 'Gateway tier (holds the open connections)' },
    ],
    nodes: [
      { id: 'viewer', label: VIEWER, shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: API, shape: 'rectangle', color: 'violet', group: null },
      { id: 'mod', label: MOD, shape: 'diamond', color: 'violet', group: null },
      { id: 'queue', label: QUEUE, shape: 'rectangle', color: 'yellow', group: 'persist' },
      { id: 'writer', label: WRITER, shape: 'rectangle', color: 'orange', group: 'persist' },
      { id: 'store', label: STORE, shape: 'rectangle', color: 'green', group: 'persist' },
      { id: 'pubsub', label: PUBSUB, shape: 'rectangle', color: 'red', group: null },
      { id: 'gwa', label: GWA, shape: 'rectangle', color: 'violet', group: 'gateways' },
      { id: 'gwb', label: GWB, shape: 'rectangle', color: 'violet', group: 'gateways' },
      { id: 'batch', label: BATCH, shape: 'rectangle', color: 'orange', group: 'gateways' },
      { id: 'others', label: OTHERS, shape: 'ellipse', color: 'blue', group: null },
    ],
    edges: [
      { from: 'viewer', to: 'api', label: 'POST comment', dashed: false },
      { from: 'api', to: 'mod', label: 'check', dashed: false },
      { from: 'mod', to: 'pubsub', label: 'publish (live path)', dashed: false },
      { from: 'mod', to: 'queue', label: 'save (slow path)', dashed: true },
      { from: 'queue', to: 'writer', label: 'consume', dashed: false },
      { from: 'writer', to: 'store', label: 'insert', dashed: false },
      { from: 'pubsub', to: 'gwa', label: 'subscribe once', dashed: false },
      { from: 'pubsub', to: 'gwb', label: 'subscribe once', dashed: false },
      { from: 'gwa', to: 'batch', label: 'buffer', dashed: false },
      { from: 'gwb', to: 'batch', label: 'buffer', dashed: true },
      { from: 'batch', to: 'others', label: 'one message a second', dashed: false },
      { from: 'others', to: 'gwa', label: 'open SSE stream', dashed: true },
      { from: 'store', to: 'gwa', label: 'last 50 on join', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'streams',
        name: 'streams',
        columns: [
          { name: 'stream_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'title', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'started_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: "enum('live','ended')", pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'comments',
        name: 'comments (Cassandra: partition key stream_id, sorted by comment_id)',
        columns: [
          { name: 'stream_id', type: 'bigint', pk: true, fk: 'streams.stream_id', nullable: false, unique: false },
          { name: 'comment_id', type: 'timeuuid', pk: true, fk: null, nullable: false, unique: true },
          { name: 'user_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'text', type: 'varchar(500)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: "enum('visible','hidden','removed')", pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'bans',
        name: 'bans',
        columns: [
          { name: 'stream_id', type: 'bigint', pk: true, fk: 'streams.stream_id', nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'until', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [
      { from: 'streams', to: 'comments', kind: 'one-to-many', label: 'has' },
      { from: 'streams', to: 'bans', kind: 'one-to-many', label: 'blocks users from' },
    ],
  },
  explanation: {
    title: 'Live Comments (Live Video Chat)',
    summary:
      'On a live stream, every comment must reach every viewer within about a second. One comment to 1 million viewers is 1 million deliveries, so the cost is viewers × comments per second. The design sends comments down a fast live path, groups viewers on gateway servers, batches and samples once a second, and saves a copy on a slow path.',
    sections: [
      {
        heading: 'Overview',
        body: 'A live stream (a football match, a game, a product launch) lets people comment while they watch. Everyone expects to see new comments within about a second, and some streams have 1 million viewers. Saving a comment is easy: 200 comments a second is a tiny database load. Showing it to everyone is hard. If each comment is pushed to each viewer, 200 comments a second to 1 million viewers is 200 million pushes a second. The answer is to split the work: Pub/Sub (publish and subscribe: a message goes to everyone who subscribed to a channel) reaches a few gateway servers, and each gateway batches and sends to its own viewers.',
      },
      {
        heading: 'Requirements',
        body: '- A viewer posts a comment, and other viewers see it in about 1 to 2 seconds.\n- One stream can have 1 million viewers and hundreds of comments a second.\n- Comments are checked (spam, banned words, banned users) before anyone sees them.\n- A viewer who joins late sees the last 50 comments, and a viewer who loses signal catches up without gaps or duplicates.\n- Comments are saved so they can be replayed with the recording.\n- Losing a few comments from the live view is fine. Losing a saved comment is not.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Comment size: about 120 B as JSON (user, text, time). 200 comments a second is 24 kB a second to save. A 2-hour stream at 100 a second is 720k comments, 86.4 MB.\n- Gateways: if one server holds about 50k connections (our assumption), 1 million viewers need 1,000,000 ÷ 50,000 = 20 gateways.\n- Naive fan-out: 1 million viewers × 100 comments a second = 100 million pushes a second, which is 5 million writes a second on each of 20 gateways. One server manages about 200k (our assumption), so it is 25 times too much.\n- Pub/Sub with gateways: 20 gateways × 100 comments = 2k messages a second.\n- Batch and sample: 10 comments × 120 B + 60 B of headers = 1,260 B per viewer a second. For 1 million viewers that is 1.26 GB a second, which is 63 MB a second (504 Mbit a second) on each gateway, well under a 10 gigabit card.',
      },
      {
        heading: 'Step by step',
        body: '1. The Viewer (posts a comment) sends the text to the API Server with a POST.\n2. The API Server asks the Moderation Filter to check the user and the text.\n3. A comment that passes goes to Pub/Sub (one channel per stream) on the live path, and to the Comment Queue (Kafka) on the slow path.\n4. The Comment Writer reads the Comment Queue (Kafka) and inserts rows into the Comment Store (Cassandra).\n5. Gateway A (SSE connections) and Gateway B (SSE connections) each subscribed to the channel once, and receive the comment from Pub/Sub (one channel per stream).\n6. Each gateway buffers comments, and once a second the Batch & Sample (1 s tick) step keeps at most 10 and builds one message.\n7. The gateway writes that message to every one of its Other Viewers (watching).\n8. A late viewer opens an SSE stream and first gets the last 50 comments from the Comment Store (Cassandra).',
      },
      {
        heading: 'Components',
        body: '- Viewer (posts a comment): the phone app. It sends comments with a plain POST and receives them on a separate one-way stream.\n- API Server: checks the login, gives each comment an id and returns 202 Accepted.\n- Moderation Filter: rate limit per user, blocklist and a spam score, in a few milliseconds. It decides what the audience may see.\n- Comment Queue (Kafka): a log of comments keyed by stream id. It absorbs spikes so the database is never hit directly.\n- Comment Writer: a worker that reads the queue and inserts in batches.\n- Comment Store (Cassandra): saves every comment, partitioned by stream, for replay and the last-50 history.\n- Pub/Sub (one channel per stream): carries each comment to every gateway that has viewers of that stream. It keeps nothing on disk.\n- Gateway A (SSE connections): holds about 50k open viewer connections and subscribes to channels once for all of them.\n- Gateway B (SSE connections): a second gateway; add more as viewers grow.\n- Batch & Sample (1 s tick): once a second, takes the buffer, keeps at most 10 comments, encodes one message and writes it to all connections.\n- Other Viewers (watching): the phones that receive the stream and show the comments.',
      },
      {
        heading: 'Key decisions',
        body: '- Push vs poll: polling every 2 s from 1 million viewers is 500k requests a second and still 2 s late. SSE pushes only when there is news.\n- SSE vs WebSocket: viewers only receive, so SSE (one-way, plain HTTP, auto-reconnect) is enough. Use WebSocket if the same connection must also send.\n- Two paths: the live path never waits for a disk. If the store is slow, viewers still see comments.\n- Moderate before publish vs after: before is safe but adds a few ms; after is faster but shows bad content. Big streams moderate first and add a fast "hide" event.\n- Sample at the gateway: the live view shows about 10 a second, and the store keeps all.\n- Order: comments are ordered by comment id (a time-based id). Two viewers may see two near-simultaneous comments in a different order, which is fine.',
      },
      {
        heading: 'Scaling and failure',
        body: '- More viewers: add gateways. Each is independent, and Pub/Sub grows by one subscription per gateway.\n- A hot stream: one channel for one stream is fine at 5k comments a second (600 kB a second). For extreme streams, split the channel into a few shards.\n- Gateway crash: its viewers reconnect to another gateway with the last id they saw, and the new gateway sends what was missed from the store.\n- Reconnect storm: after an outage, 1 million phones reconnect at once. Use random delay (jitter) in the client and limit connections per second.\n- Pub/Sub loses a message: the live view may miss one comment, and the next batch or a catch-up fills the gap.\n- Store down: the queue holds comments until it is back; the live view is unaffected.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why not let every viewer subscribe to Pub/Sub themselves?\n- How do you handle a stream with 1 million viewers and 5,000 comments a second?\n- How does a viewer who loses signal catch up with no gaps or duplicates?\n- Where is moderation, and how does a "delete" reach people who already saw the comment?\n- How would you keep the comment overlay in sync with a replay of the video?\n- Why SSE and not WebSocket, and when would you switch?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Batch once a second, encode once, write to everyone',
        language: 'javascript',
        source: `// One gateway. New comments arrive from Pub/Sub; once a second we send ONE message to all viewers.
const SCREEN_CAP = 10
let buffer = []
const connections = new Set() // each is a response object of an open SSE request

export function onPubSubMessage(comment) {
  buffer.push(comment) // O(1): no per-viewer work here
}

export function sample(comments, k) {
  if (comments.length <= k) return comments
  const pinned = comments.filter((c) => c.pinned)
  const rest = comments.filter((c) => !c.pinned)
  // Reservoir sampling: a fair random pick of the rest, in one pass.
  const picked = rest.slice(0, k - pinned.length)
  for (let i = picked.length; i < rest.length; i++) {
    const j = Math.floor(Math.random() * (i + 1))
    if (j < picked.length) picked[j] = rest[i]
  }
  return [...pinned.slice(0, k), ...picked]
}

setInterval(() => {
  if (buffer.length === 0) return
  const batch = sample(buffer, SCREEN_CAP)
  const lastId = batch[batch.length - 1].id
  // Encode ONCE: the cost does not grow with the number of viewers.
  const frame = \`id: \${lastId}\\ndata: \${JSON.stringify(batch)}\\n\\n\`
  for (const res of connections) res.write(frame)
  buffer = []
}, 1000)`,
        versions: [
          {
            language: 'java',
            source: `import java.util.*;
import java.util.concurrent.*;

public class Gateway {
  record Comment(String id, String user, String text, boolean pinned) {}
  static final int SCREEN_CAP = 10;
  static final List<Comment> buffer = new ArrayList<>();
  static final Set<Connection> connections = ConcurrentHashMap.newKeySet();

  interface Connection { void write(String frame); }

  static synchronized void onPubSubMessage(Comment c) { buffer.add(c); }

  static List<Comment> sample(List<Comment> all, int k) {
    if (all.size() <= k) return all;
    List<Comment> pinned = all.stream().filter(Comment::pinned).limit(k).toList();
    List<Comment> rest = all.stream().filter(c -> !c.pinned()).toList();
    int room = k - pinned.size();
    List<Comment> picked = new ArrayList<>(rest.subList(0, Math.min(room, rest.size())));
    Random rnd = new Random();
    for (int i = picked.size(); i < rest.size(); i++) { // reservoir sampling
      int j = rnd.nextInt(i + 1);
      if (j < picked.size()) picked.set(j, rest.get(i));
    }
    List<Comment> out = new ArrayList<>(pinned);
    out.addAll(picked);
    return out;
  }

  static synchronized void tick() {
    if (buffer.isEmpty()) return;
    List<Comment> batch = sample(buffer, SCREEN_CAP);
    String frame = "id: " + batch.get(batch.size() - 1).id() + "\\ndata: " + batch + "\\n\\n"; // encode once
    for (Connection c : connections) c.write(frame);
    buffer.clear();
  }

  public static void main(String[] args) {
    Executors.newSingleThreadScheduledExecutor().scheduleAtFixedRate(Gateway::tick, 1, 1, TimeUnit.SECONDS);
  }
}`,
          },
        ],
      },
      {
        title: 'Viewer side: SSE with catch-up after a drop',
        language: 'javascript',
        source: `// The browser's EventSource reconnects by itself and sends the last "id:" it saw
// in the Last-Event-ID header, so the gateway can replay what the phone missed.
const seen = new Set() // comment ids already on screen (the same comment can arrive twice)

export function watch(streamId, show) {
  const es = new EventSource(\`/streams/\${streamId}/live\`)
  es.onmessage = (e) => {
    for (const c of JSON.parse(e.data)) {
      if (seen.has(c.id)) continue // de-duplicate after a reconnect
      seen.add(c.id)
      show(c)
    }
  }
  es.onerror = () => {} // do nothing: EventSource retries with a delay
  return () => es.close()
}

// Sending is a normal POST. The client adds its own id, so when the echo comes back
// through the stream we know it is ours and replace the "sending…" bubble.
export async function send(streamId, text) {
  const client_id = crypto.randomUUID()
  await fetch(\`/streams/\${streamId}/comments\`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, client_id }),
  })
  return client_id
}`,
      },
      {
        title: 'Saved comments: Cassandra table and the last 50',
        language: 'sql',
        source: `-- One partition per stream: all of a stream's comments sit together, newest first.
-- (A very long stream is split into one partition per hour with a "bucket" column.)
CREATE TABLE comments (
  stream_id  bigint,
  comment_id timeuuid,          -- time-based id: sorting by it sorts by time
  user_id    bigint,
  text       text,
  status     text,              -- visible, hidden, removed
  PRIMARY KEY ((stream_id), comment_id)
) WITH CLUSTERING ORDER BY (comment_id DESC);

-- A late viewer: the last 50 comments.
SELECT comment_id, user_id, text FROM comments WHERE stream_id = 8841 LIMIT 50;

-- A viewer who reconnected and last saw comment 5d3f…: what did I miss?
SELECT comment_id, user_id, text FROM comments
WHERE stream_id = 8841 AND comment_id > 5d3f1c40-9a1e-11ef-8000-000000000000
ORDER BY comment_id ASC;`,
      },
    ],
    related: ['Message queue', 'Chat system', 'Video streaming', 'Notification system', 'Rate limiter', 'Distributed cache'],
  },
  simulator,
}
