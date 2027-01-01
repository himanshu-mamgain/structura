import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator makes 60 seconds of log lines in the browser from a fixed seed
// (5 services, about 1,000 lines a second; the storm option sends 6,000 a second for 10 seconds,
// mostly payment errors), writes each line as plain text or JSON, and tokenises it to size a
// full-text index for real. The queue part is a per-second loop: 2 indexers, each taking
// 1,000 ÷ (parse ms + index ms) lines a second. The costs per line (text parse 1.0 ms, JSON parse
// 0.4 ms, 0.04 ms per indexed word, 0.05 ms for a label-only line) and the 6× compression of stored
// chunks are assumptions of this model, said so in the walkthrough.

const SECONDS = 60
const INDEXERS = 2
const AGENT_BUFFER = 5_000
const COMPRESSION = 6
const STORM_FROM = 20
const STORM_TO = 30

const FORMATS = ['Plain text lines', 'Structured JSON']
const TRAFFIC = ['Normal day (about 1,000 lines a second)', 'Error storm (6× for 10 seconds)']
const BUFFERS = ['Agents send straight to the indexers', 'Kafka buffer between them']
const INDEXES = ['Full-text: index every word', 'Labels only: index service and level']

const L = {
  services: 'Services (write log lines)',
  agent: 'Log Agent (on every host)',
  kafka: 'Kafka Buffer (logs topic)',
  indexers: 'Indexers (parse and index)',
  hot: 'Hot Search Index (7 days)',
  cold: 'Object Storage (compressed chunks)',
  retention: 'Retention Job (tiering)',
  query: 'Query API',
  engineer: 'Engineer (search and dashboards)',
  alerts: 'Alert Rules (on log patterns)',
}

const SERVICES = ['gateway', 'checkout', 'payments', 'search', 'auth']
const WEIGHTS = [0.4, 0.2, 0.15, 0.15, 0.1]

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Line {
  svc: number
  level: 'INFO' | 'WARN' | 'ERROR'
  msg: string
  fields: Record<string, string>
}

const pad = (n: number, w: number) => String(n).padStart(w, '0')
const stamp = (s: number, ms: number) => `2026-12-25T10:${pad(Math.floor(s / 60), 2)}:${pad(s % 60, 2)}.${pad(ms, 3)}Z`

function makeLine(r: () => number, storm: boolean): Line {
  const order = 'ord_' + (10000 + Math.floor(r() * 90000))
  const user = 'u_' + (1000 + Math.floor(r() * 9000))
  if (storm && r() < 0.7) {
    return { svc: 2, level: 'ERROR', msg: 'upstream timeout from bank', fields: { order, upstream: 'bank-' + (1 + Math.floor(r() * 4)), code: '504' } }
  }
  let x = r()
  let svc = 0
  while (svc < SERVICES.length - 1 && x >= WEIGHTS[svc]) x -= WEIGHTS[svc++]
  const roll = r()
  const lvl: Line['level'] = roll < 0.9 ? 'INFO' : roll < 0.97 ? 'WARN' : 'ERROR'
  const ms = String(5 + Math.floor(r() * 400))
  switch (svc) {
    case 0:
      return { svc, level: lvl, msg: lvl === 'ERROR' ? 'bad gateway' : 'request served', fields: { path: r() < 0.5 ? '/api/orders' : '/api/cart', status: lvl === 'ERROR' ? '502' : '200', ms, req: 'req_' + Math.floor(r() * 1e6) } }
    case 1:
      return { svc, level: lvl, msg: lvl === 'ERROR' ? 'stock check failed' : 'order created', fields: { order, user, total: String(100 + Math.floor(r() * 4000)) } }
    case 2:
      return { svc, level: lvl, msg: lvl === 'ERROR' ? 'card declined' : 'charge ok', fields: { order, code: lvl === 'ERROR' ? '51' : '00', ms } }
    case 3:
      return { svc, level: lvl, msg: lvl === 'ERROR' ? 'index shard slow' : 'query ok', fields: { q: ['phone', 'shoes', 'laptop', 'book'][Math.floor(r() * 4)], hits: String(Math.floor(r() * 500)), ms } }
    default:
      return { svc, level: lvl, msg: lvl === 'WARN' || lvl === 'ERROR' ? 'bad password' : 'login ok', fields: { user } }
  }
}

function render(l: Line, s: number, ms: number, json: boolean): string {
  const ts = stamp(s, ms)
  if (json) return JSON.stringify({ ts, level: l.level, service: SERVICES[l.svc], msg: l.msg, ...l.fields })
  return `${ts} ${l.level} ${SERVICES[l.svc]} ${l.msg} ${Object.entries(l.fields).map(([k, v]) => `${k}=${v}`).join(' ')}`
}

const words = (s: string) => s.split(/[^A-Za-z0-9_]+/).filter(Boolean)

interface Data {
  arrivals: number[]
  total: number
  bytes: number
  tokensPerLine: number
  postings: number
  terms: number
  termBytes: number
  streams: number
  streamLines: number[]
  streamBytes: number[]
  declined: number
  declinedMatches: number
  paymentsErrorLines: number
  paymentsErrorBytes: number
  sample: string
  sampleLine: Line
}

const cache = new Map<string, Data>()

function build(json: boolean, storm: boolean): Data {
  const key = `${json}|${storm}`
  const hit = cache.get(key)
  if (hit) return hit
  const r = rng(11)
  const arrivals: number[] = []
  const terms = new Map<string, number>()
  const stream = new Map<string, { lines: number; bytes: number }>()
  let total = 0
  let bytes = 0
  let postings = 0
  let declined = 0
  let declinedMatches = 0
  let sample = ''
  let sampleLine: Line | null = null
  for (let s = 0; s < SECONDS; s++) {
    const inStorm = storm && s >= STORM_FROM && s < STORM_TO
    const n = inStorm ? 6000 : 1000
    arrivals.push(n)
    for (let i = 0; i < n; i++) {
      const line = makeLine(r, inStorm)
      const text = render(line, s, Math.floor((i / n) * 1000), json)
      if (!sample && line.svc === 2 && line.level === 'ERROR' && line.msg === 'card declined') {
        sample = text
        sampleLine = line
      }
      total++
      bytes += text.length + 1
      // The timestamp is its own field in the index, so words come from everything after it.
      const toks = new Set(words(json ? [line.level, SERVICES[line.svc], line.msg, ...Object.values(line.fields)].join(' ') : text.slice(25)))
      postings += toks.size
      for (const t of toks) terms.set(t, (terms.get(t) ?? 0) + 1)
      const sk = `${SERVICES[line.svc]}|${line.level}`
      const st = stream.get(sk) ?? { lines: 0, bytes: 0 }
      st.lines++
      st.bytes += text.length + 1
      stream.set(sk, st)
      if (line.svc === 2 && line.level === 'ERROR') {
        declined++
        if (line.msg === 'card declined') declinedMatches++
      }
    }
  }
  const pe = stream.get('payments|ERROR') ?? { lines: 0, bytes: 0 }
  let termBytes = 0
  for (const t of terms.keys()) termBytes += t.length + 12
  const d: Data = {
    arrivals,
    total,
    bytes,
    tokensPerLine: postings / total,
    postings,
    terms: terms.size,
    termBytes,
    streams: stream.size,
    streamLines: [...stream.values()].map((v) => v.lines),
    streamBytes: [...stream.values()].map((v) => v.bytes),
    declined,
    declinedMatches,
    paymentsErrorLines: pe.lines,
    paymentsErrorBytes: pe.bytes,
    sample,
    sampleLine: sampleLine!,
  }
  cache.set(key, d)
  return d
}

const fmt = (n: number) => n.toLocaleString('en-US')
const bytesText = (b: number) => (b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? (b / 1e3).toFixed(0) + ' KB' : Math.round(b) + ' bytes')

const simulator: Simulator = {
  fields: [
    { id: 'format', label: 'How services write logs', options: FORMATS },
    { id: 'traffic', label: 'Traffic', options: TRAFFIC },
    { id: 'buffer', label: 'Between agents and indexers', options: BUFFERS },
    { id: 'index', label: 'What the index holds', options: INDEXES },
  ],
  defaults: { format: FORMATS[1], traffic: TRAFFIC[1], buffer: BUFFERS[1], index: INDEXES[0] },
  run(values) {
    const json = (FORMATS.includes(values.format) ? values.format : FORMATS[1]) === FORMATS[1]
    const storm = (TRAFFIC.includes(values.traffic) ? values.traffic : TRAFFIC[1]) === TRAFFIC[1]
    const kafka = (BUFFERS.includes(values.buffer) ? values.buffer : BUFFERS[1]) === BUFFERS[1]
    const full = (INDEXES.includes(values.index) ? values.index : INDEXES[0]) === INDEXES[0]
    const d = build(json, storm)

    // Cost of one line in an indexer, in milliseconds (model assumptions, see the top of the file).
    const parseMs = json ? 0.4 : 1.0
    const indexMs = full ? 0.04 * d.tokensPerLine : 0.05
    const costMs = parseMs + indexMs
    const perIndexer = 1000 / costMs
    const cap = Math.floor(perIndexer * INDEXERS)

    // One second at a time: lines arrive, indexers take what they can.
    let backlog = 0
    let dropped = 0
    let done = 0
    let peak = 0
    let peakAt = 0
    let drainedAt = -1
    for (let s = 0; s < SECONDS + 120; s++) {
      const a = s < SECONDS ? d.arrivals[s] : 0
      backlog += a
      const take = Math.min(backlog, cap)
      backlog -= take
      done += take
      if (!kafka && backlog > AGENT_BUFFER) {
        dropped += backlog - AGENT_BUFFER
        backlog = AGENT_BUFFER
      }
      if (backlog > peak) { peak = backlog; peakAt = s }
      if (s >= STORM_FROM && drainedAt < 0 && s >= (storm ? STORM_TO : STORM_FROM) && backlog === 0) drainedAt = s
      if (s >= SECONDS && backlog === 0) break
    }
    const lagSeconds = peak / cap
    const peakRate = Math.max(...d.arrivals)

    // Storage.
    const stored = d.bytes / COMPRESSION
    const indexBytes = full
      ? d.postings * 4 + d.termBytes
      : (d.streams + Math.ceil(stored / 262144)) * 100
    const perDay = (d.bytes / SECONDS) * 86400

    // The query: errors from payments that say "card declined", whole minute.
    const scanLines = full ? d.declinedMatches : d.paymentsErrorLines
    const scanBytes = full ? 0 : d.paymentsErrorBytes / COMPRESSION

    const steps: Trace['steps'] = []
    steps.push({
      text: `Services write one line for every event. In this test ${SERVICES.length} services write ${fmt(d.total)} lines in ${SECONDS} seconds (${shortNumber(d.arrivals[0])} a second${storm ? `, ${shortNumber(peakRate)} a second from second ${STORM_FROM} to ${STORM_TO}, when payments starts timing out` : ''}). Each line is ${json ? 'a JSON object, so every field has a name' : 'plain text, so a program must guess where each field is'}. The lines average ${(d.bytes / d.total).toFixed(0)} bytes, ${bytesText(d.bytes)} in all.`,
      nodes: [L.services],
      data: d.sample,
    })

    steps.push({
      text: `A Log Agent runs on every host. It reads the log files (or the container's output), adds the host and pod name, groups lines into batches, and sends them on. If the next step is slow or down, the agent keeps lines in a small buffer on disk or in memory. ${kafka ? 'Here it sends to Kafka, which always accepts writes quickly.' : `Here it sends straight to the indexers, and its buffer holds only ${fmt(AGENT_BUFFER)} lines.`}`,
      nodes: [L.services, L.agent],
      data: `batch of 500 lines, about ${bytesText(500 * (d.bytes / d.total))}\n+ host=web-12 pod=checkout-7f9c\n→ ${kafka ? 'produce to topic "logs" (key = service)' : 'POST /bulk to an indexer'}`,
    })

    const bufText = kafka
      ? `Kafka stores every batch on disk, in order, so a slow indexer only makes a queue (lag), it never loses lines. ${peak === 0 ? 'Nothing ever queued: the indexers kept up with every second.' : `The backlog peaked at ${fmt(peak)} lines at second ${peakAt}: the indexers were ${fmt(Math.round(lagSeconds))} seconds behind.`}`
      : dropped > 0
        ? `With no buffer the indexers' limit decides. Lines arrived faster than they could be taken, the agents' small buffers (${fmt(AGENT_BUFFER)} lines) filled, and ${fmt(dropped)} lines (${((dropped / d.total) * 100).toFixed(1)}% of all) were dropped. They are gone: those are the error lines you needed most.`
        : `The indexers can take ${fmt(cap)} lines a second and at most ${fmt(peakRate)} arrive, so nothing waits and nothing is dropped. Remove the margin (a storm, a slower format) and this changes.`
    steps.push({
      text: `Now the buffer. The indexers can take about ${fmt(cap)} lines a second. ${bufText}${kafka && drainedAt > 0 && storm ? ` The backlog was empty again at second ${drainedAt}.` : ''}`,
      nodes: [L.agent, ...(kafka ? [L.kafka] : []), L.indexers],
      data: `capacity: ${INDEXERS} indexers × ${fmt(Math.floor(perIndexer))}/s = ${fmt(cap)} lines/s\npeak arrival: ${fmt(peakRate)} lines/s\n${kafka ? `peak backlog: ${fmt(peak)} lines (second ${peakAt})` : `dropped: ${fmt(dropped)} lines`}\nindexed: ${fmt(done)} of ${fmt(d.total)}`,
    })

    steps.push({
      text: `Each Indexer parses a line into fields and adds it to the index. ${json ? 'JSON parses fast (about 0.4 ms) because the field names are in the line.' : 'Plain text needs a regular expression for each format (about 1.0 ms), and one log format change breaks it.'} ${full ? `Full-text indexing also splits the line into words (${d.tokensPerLine.toFixed(1)} a line here) and records each word in a posting list. That costs ${indexMs.toFixed(2)} ms more.` : 'Labels-only indexing records just the service and level, and stores the line as text. That costs about 0.05 ms more.'} One line costs ${costMs.toFixed(2)} ms, so one indexer takes about ${fmt(Math.floor(perIndexer))} lines a second.`,
      nodes: [L.indexers],
      data: `parse ${parseMs.toFixed(2)} ms + index ${indexMs.toFixed(2)} ms = ${costMs.toFixed(2)} ms per line\n1000 ms ÷ ${costMs.toFixed(2)} = ${fmt(Math.floor(perIndexer))} lines/s per indexer`,
    })

    steps.push({
      text: `The index and the data are kept apart. Lines are compressed in chunks and written to Object Storage (about ${COMPRESSION}× smaller, an assumption that fits repetitive text), and the Hot Search Index keeps what is needed to find them. ${full ? `The full-text index has ${fmt(d.terms)} different words. IDs such as order numbers are almost all different, so they make most of the dictionary. Its size is ${bytesText(indexBytes)}, which is ${(indexBytes / stored).toFixed(2)}× the stored data.` : `The label index has ${d.streams} streams (each service and level pair) and a few chunks, only ${bytesText(indexBytes)}: ${(stored / indexBytes).toFixed(0)}× smaller than the data.`}`,
      nodes: [L.indexers, L.hot, L.cold],
      data: `raw lines:   ${bytesText(d.bytes)}\nstored (÷${COMPRESSION}): ${bytesText(stored)}\nindex:       ${bytesText(indexBytes)} (${full ? `${fmt(d.postings)} postings × 4 bytes + ${fmt(d.terms)} words` : `${d.streams} streams + chunks × 100 bytes`})`,
    })

    steps.push({
      text: `An Engineer searches: errors from payments that say "card declined", in this minute. ${full ? `The Query API looks up "declined" in the index and gets ${fmt(scanLines)} matching lines straight away. It reads only those.` : `The Query API picks the stream payments + ERROR from the label index, then reads every line in it, ${fmt(scanLines)} lines (${bytesText(scanBytes)} compressed), and filters them for the words. It is a parallel grep. It is slower on a big stream, but the index stayed tiny.`}${storm ? ` During the storm, ${fmt(d.declined - d.declinedMatches)} more payment errors say "upstream timeout" instead.` : ''}`,
      nodes: [L.engineer, L.query, L.hot, L.cold],
      data: `service=payments level=ERROR "card declined"\n${full ? `index lookup → ${fmt(scanLines)} lines` : `stream scan → ${fmt(scanLines)} lines read, ${fmt(d.declinedMatches)} match`}`,
    })

    steps.push({
      text: `Alert Rules read the same stream and count patterns, for example "more than 50 payments errors in one minute". The Retention Job moves old data from the hot index to cheaper storage and deletes it when its time is up. At this volume the system writes ${bytesText(perDay)} of raw lines a day (${bytesText(d.bytes)} ÷ ${SECONDS} s × 86,400 s), so 7 days hot is ${bytesText(perDay * 7 / COMPRESSION + (indexBytes / d.bytes) * perDay * 7)} and 30 days in object storage is ${bytesText((perDay * 30) / COMPRESSION)}.`,
      nodes: [L.alerts, L.retention, L.hot, L.cold],
      data: `alert: count(level=ERROR, service=payments) > 50 over 1 m\nretention: hot 7 d → object storage 30 d → delete`,
    })

    return {
      input: `${json ? 'JSON' : 'Text'} · ${storm ? 'storm' : 'normal'} · ${kafka ? 'Kafka' : 'direct'} · ${full ? 'full-text' : 'labels only'}`,
      steps,
    }
  },
}

export const logAggregation: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'log-aggregation',
  title: 'Log Aggregation: Centralised Logging',
  blurb: 'Collect log lines from thousands of hosts into one place you can search, with agents, a Kafka buffer, indexers and tiered storage',
  guides: ['scale-distributed-logging', 'logging-tracing-metrics', 'what-is-elk-stack-and-why-is-it-so-popular-for-log-management', 'scale-logging-at-linkedin'],
  takeaways: [
    'A log aggregation system moves every host\'s log lines to one searchable place, so you do not have to SSH into 500 machines during an outage.',
    'Put a buffer such as Kafka between the agents and the indexers: a burst then makes a queue instead of lost lines.',
    'Write logs as JSON with a request id: parsing is cheaper and one search follows a request across services.',
    'Full-text indexing makes search fast but the index can be as big as the data; indexing only labels keeps it tiny and scans the matching stream.',
    'Keep a short hot window for fast search and move older chunks to cheap object storage, then delete by a retention rule.',
    'Logs are for events you need in detail; use metrics for trends and traces for the path of one request.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'hosts', label: 'On every host' },
      { id: 'pipe', label: 'Pipeline' },
      { id: 'store', label: 'Storage' },
      { id: 'read', label: 'Reading' },
    ],
    nodes: [
      { id: 'services', label: L.services, shape: 'ellipse', color: 'blue', group: 'hosts' },
      { id: 'agent', label: L.agent, shape: 'rectangle', color: 'orange', group: 'hosts' },
      { id: 'kafka', label: L.kafka, shape: 'rectangle', color: 'yellow', group: 'pipe' },
      { id: 'indexers', label: L.indexers, shape: 'rectangle', color: 'orange', group: 'pipe' },
      { id: 'hot', label: L.hot, shape: 'rectangle', color: 'green', group: 'store' },
      { id: 'cold', label: L.cold, shape: 'rectangle', color: 'green', group: 'store' },
      { id: 'retention', label: L.retention, shape: 'rectangle', color: 'orange', group: 'store' },
      { id: 'query', label: L.query, shape: 'rectangle', color: 'violet', group: 'read' },
      { id: 'engineer', label: L.engineer, shape: 'ellipse', color: 'blue', group: 'read' },
      { id: 'alerts', label: L.alerts, shape: 'rectangle', color: 'violet', group: 'read' },
    ],
    edges: [
      { from: 'services', to: 'agent', label: 'log files, stdout', dashed: false },
      { from: 'agent', to: 'kafka', label: 'batches + host labels', dashed: false },
      { from: 'kafka', to: 'indexers', label: 'consume at own pace', dashed: false },
      { from: 'indexers', to: 'hot', label: 'index entries', dashed: false },
      { from: 'indexers', to: 'cold', label: 'compressed chunks', dashed: false },
      { from: 'retention', to: 'hot', label: 'drop after 7 days', dashed: true },
      { from: 'retention', to: 'cold', label: 'delete after 30 days', dashed: true },
      { from: 'engineer', to: 'query', label: 'search, filter, tail', dashed: false },
      { from: 'query', to: 'hot', label: 'find lines', dashed: false },
      { from: 'query', to: 'cold', label: 'read chunks', dashed: false },
      { from: 'kafka', to: 'alerts', label: 'same stream', dashed: true },
      { from: 'alerts', to: 'engineer', label: 'page on pattern', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'log_events',
        name: 'log_events',
        columns: [
          { name: 'ts', type: 'timestamptz', pk: true, fk: null, nullable: false, unique: false },
          { name: 'stream_id', type: 'bigint', pk: true, fk: 'log_streams', nullable: false, unique: false },
          { name: 'seq', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'level', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'trace_id', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'message', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'fields', type: 'jsonb', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(stream_id, ts): read one stream in time order', '(trace_id): follow one request across services'],
      },
      {
        id: 'log_streams',
        name: 'log_streams',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'service', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'env', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'tenant_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(service, env, tenant_id) unique: one stream per label set'],
      },
      {
        id: 'log_chunks',
        name: 'log_chunks',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'stream_id', type: 'bigint', pk: false, fk: 'log_streams', nullable: false, unique: false },
          { name: 'from_ts', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'to_ts', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'object_key', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'bytes', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(stream_id, from_ts): which chunks cover a time range'],
      },
    ],
    relations: [
      { from: 'log_events', to: 'log_streams', kind: 'one-to-many', label: 'belongs to' },
      { from: 'log_chunks', to: 'log_streams', kind: 'one-to-many', label: 'belongs to' },
    ],
  },
  explanation: {
    title: 'Log Aggregation: Centralised Logging',
    summary:
      'A log aggregation system collects the log lines that every service writes on every host and puts them in one place you can search. A small agent on each host ships lines to a buffer such as Kafka, indexers parse them and build an index, recent data stays in a fast search index, and older data moves to cheap object storage until a retention rule deletes it. The main choices are how to write logs (JSON), whether to index every word or only labels, and how to survive a burst.',
    sections: [
      {
        heading: 'Overview',
        body: 'Every program writes log lines: "payment declined for order 48213". On one server you read the file. With 2,000 servers and containers that live for minutes, the file is gone when you need it. A log aggregation system copies every line to one place, so one search finds the line from any host.\n\nIt is a pipeline: an agent on each host, a buffer, indexers, storage and a search API. The simulator makes 60 seconds of lines from 5 services. With JSON and full-text indexing, 2 indexers take about 2,756 lines a second, so a normal 1,000 a second never queues. In a storm of 6,000 a second for 10 seconds (110k lines in all), the Kafka buffer builds a backlog of 32,440 lines at second 29, 12 seconds behind, and is empty again at second 48: nothing is lost. Pick "Agents send straight to the indexers" and 27,440 lines (24.9%) are dropped. Switch to plain text and the same storm backs up 46,020 lines, 33 seconds behind, because parsing text is slower.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Collect lines from every service and host, including short-lived containers.\n- Search by time, service, level and words, and show the lines around a match.\n- Follow one request across services with a trace id.\n- Alert when a pattern appears.\n\nHow well it must do it:\n- A line is searchable within about 10 seconds.\n- A burst, such as an outage that makes every service print errors, must not lose lines.\n- Logging must never slow or crash the service that writes it.\n- Old logs cost little, and are deleted on schedule.\n- Teams only see their own logs.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Lines: 2,000 hosts × 50 lines a second = 100k lines a second. A storm of 5× is 500k a second.\n- Size: a line is about 250 bytes, so 100k × 250 = 25 MB a second = 2.16 TB a day raw (25 MB × 86,400 s).\n- Stored: compressed about 6×, so 2.16 TB ÷ 6 = 360 GB a day. 30 days is about 10.8 TB in object storage.\n- Hot (7 days, full-text): 7 × 360 GB = 2.5 TB of compressed data, plus an index about 2× that (1.99× measured below) = 5 TB, so about 7.6 TB.\n- Indexers: if one takes about 1,000 lines a second with full-text, 100k a second needs 100 indexers, and 500k needs 500. Buffer the storm instead and size for about 1.5× the average.\n- Kafka: 25 MB a second in is 2.16 TB a day; with 3 copies that is 6.5 TB a day kept. Keeping 7 days would be about 45 TB, so keep 1 or 2 days (6.5 to 13 TB).\n- Measured in the simulator (110k lines in the storm, 16.1 MB of JSON): a JSON line averaged 147 bytes and the same events as plain text 95 bytes. The full-text index was 5.4 MB against 2.7 MB of compressed data (1.99×); the label index was 3 KB, about 1,000× smaller.',
      },
      {
        heading: 'Step by step',
        body: '1. Services (write log lines) write one line per event, as JSON with a request id, to a file or standard output.\n2. A Log Agent (on every host) tails the files, adds host and pod labels, batches lines and sends them.\n3. The Kafka Buffer (logs topic) stores the batches in order, so a burst becomes a queue.\n4. Indexers (parse and index) read at their own pace, parse each line into fields and build index entries.\n5. The Hot Search Index (7 days) holds the entries; the Object Storage (compressed chunks) holds the compressed lines.\n6. An Engineer (search and dashboards) sends a search to the Query API, which finds lines in the index and reads their chunks.\n7. Alert Rules (on log patterns) read the same stream and page on patterns; the Retention Job (tiering) drops and deletes by age.',
      },
      {
        heading: 'Components',
        body: '- Services (write log lines): the programs that emit one line per event.\n- Log Agent (on every host): reads files or container output, labels and batches lines, and retries when the next step is down.\n- Kafka Buffer (logs topic): an on-disk queue that absorbs bursts and lets indexers catch up.\n- Indexers (parse and index): turn lines into fields and index entries and write chunks.\n- Hot Search Index (7 days): the fast index for recent logs.\n- Object Storage (compressed chunks): cheap, durable storage for compressed lines.\n- Retention Job (tiering): moves data from hot to cold and deletes it when its time is up.\n- Query API: turns a search into index lookups and chunk reads, and checks who may see what.\n- Engineer (search and dashboards): the person who searches, filters and tails logs.\n- Alert Rules (on log patterns): count patterns in the stream and notify.',
      },
      {
        heading: 'Key decisions',
        body: '- JSON or text. JSON lines are bigger (147 bytes against 95 in the simulator) but parse in 0.4 ms against 1.0 ms for text in the model, and fields keep their names. Use JSON with `trace_id`, `service`, `level`.\n- Full-text or labels only. Full-text answers "find this word" fast, but the index can be as large as the data and each indexer is slower. Labels-only (Loki style) keeps the index tiny and scans the matching stream; use it when you always know the service first.\n- Buffer or direct. In the simulator the storm with direct sending dropped 27,440 of 110k lines; with Kafka none were lost. The buffer costs a cluster to run.\n- Push or pull collection. Agents push lines to a queue; some systems (Prometheus style) pull. For logs, push is normal.\n- Sampling. Keep every ERROR; keep 1 in 10 of repeated INFO lines when volume is too high.\n- Retention. 7 days hot and 30 days cold is common; set it by the law and by how often people look.',
      },
      {
        heading: 'Scaling and failure',
        body: '- More hosts: add Kafka partitions and indexers. Each indexer reads its own partitions.\n- The index is slow or down: Kafka keeps lines; indexers catch up from the saved offset.\n- An agent cannot send: it keeps lines in a file and sends later. Make sure its buffer has a size limit so it cannot fill the disk of the service host.\n- A log storm from one noisy service: set per-service rate limits at the agent so one service cannot starve the rest.\n- A hot partition: key by service plus host, not service alone.\n- Secrets in logs: strip passwords, tokens and card numbers at the agent, before the line leaves the host.\n- Cost: most of the money is storage and indexing. Drop DEBUG in production, compress, and tier old data.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How do you make sure logging never takes the app down?\n- What do you do when the indexers fall behind?\n- Full-text index or labels only: when each?\n- How do you search across 50 services for one request?\n- How long do you keep logs, and how do you cut cost?\n- How do you keep one team from seeing another team\'s logs?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'A log agent: batch, send, retry',
        language: 'javascript',
        source: `// Collect lines, send them in batches, and keep them if the send fails. Never block the app.
class Agent {
  constructor(send, { batchSize = 500, maxBuffered = 50_000 } = {}) {
    this.send = send; this.batchSize = batchSize; this.maxBuffered = maxBuffered
    this.buf = []
  }
  add(line) {
    if (this.buf.length >= this.maxBuffered) return false // full: drop the oldest INFO, never block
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
}`,
        versions: [
          {
            language: 'java',
            source: `import java.util.*;
import java.util.function.Consumer;

class Agent {
  private final Consumer<List<Map<String, String>>> send;
  private final int batchSize = 500, maxBuffered = 50_000;
  private final List<Map<String, String>> buf = new ArrayList<>();

  Agent(Consumer<List<Map<String, String>>> send) { this.send = send; }

  boolean add(Map<String, String> line) {
    if (buf.size() >= maxBuffered) return false; // full: never block the app
    line.put("host", "web-12");
    buf.add(line);
    if (buf.size() >= batchSize) flush();
    return true;
  }

  void flush() {
    var batch = new ArrayList<>(buf.subList(0, Math.min(batchSize, buf.size())));
    buf.subList(0, batch.size()).clear();
    long wait = 200;
    while (true) {
      try { send.accept(batch); return; }
      catch (RuntimeException e) {
        try { Thread.sleep(wait); } catch (InterruptedException i) { return; }
        wait = Math.min(wait * 2, 10_000);
      }
    }
  }
}`,
          },
        ],
      },
      {
        title: 'An inverted index: word to lines',
        language: 'javascript',
        source: `// Full-text: for each word, keep the ids of the lines that contain it.
const index = new Map() // word -> [lineId, lineId, ...]
function addLine(id, text) {
  for (const word of new Set(text.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean))) {
    if (!index.has(word)) index.set(word, [])
    index.get(word).push(id)
  }
}
// "card declined" = lines that have both words: the two lists, intersected.
function search(...words) {
  const lists = words.map((w) => index.get(w) ?? []).sort((a, b) => a.length - b.length)
  return lists.reduce((acc, l) => { const s = new Set(l); return acc.filter((id) => s.has(id)) })
}`,
        versions: [
          {
            language: 'python',
            source: `import re
from collections import defaultdict

index = defaultdict(list)  # word -> [line id, ...]

def add_line(line_id, text):
    for word in set(re.split(r"[^a-z0-9_]+", text.lower())) - {""}:
        index[word].append(line_id)

def search(*words):
    lists = sorted((index.get(w, []) for w in words), key=len)
    result = set(lists[0])
    for l in lists[1:]:
        result &= set(l)
    return sorted(result)`,
          },
        ],
      },
      {
        title: 'Labels only: pick the stream, then scan',
        language: 'javascript',
        source: `// Index only the labels. A stream is one label set; its lines are stored in time-ordered chunks.
const streams = new Map() // 'payments|ERROR' -> [{ from, to, key }, ...] (chunks in object storage)
function chunksFor(service, level, from, to) {
  return (streams.get(service + '|' + level) ?? []).filter((c) => c.to >= from && c.from <= to)
}
async function grep(service, level, from, to, word, readChunk) {
  const hits = []
  for (const c of chunksFor(service, level, from, to)) {
    for (const line of await readChunk(c.key)) if (line.includes(word)) hits.push(line)
  }
  return hits
}`,
      },
    ],
    related: ['Kafka', 'Metrics monitoring', 'Time series database', 'Message queue', 'Object storage'],
  },
  simulator,
}
