import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Distributed tracing: one checkout request touches three services. Each service records spans
// (timed steps) tagged with the same trace id, which travels in the W3C `traceparent` header. The
// simulator computes the spans from the chosen outcome, whether the sampler keeps the trace, and
// how much storage each sampling rule costs.

const SPANS_PER_TRACE = 7
const SPAN_BYTES = 500 // an average span as stored: ids, name, times, a few attributes
const DAY_S = 86400
const BAD_SHARE = 0.02 // 1% of traces have an error and 1% are slow (overlap ignored)
const BASE_RATE = 0.01 // 1% of ordinary traces are kept for a baseline
const SLOW_MS = 1000 // tail rule: keep a trace that took 1 s or more
const WAIT_S = 30 // the tail sampler waits this long for a trace's last span

// Trace ids are 32 hex characters. "Keep 1%" is decided from the id itself: the last 8 hex digits
// as a number, modulo 100, below 1. The same id gives the same answer in every service.
const TRACE_A = '4bf92f3577b34da6a3ce929d0e0e4736'
const TRACE_B = 'a1b2c3d4e5f60718293a4b5c6d7e8f90' // the orphan trace when the header is lost
const bucket = (traceId: string) => parseInt(traceId.slice(-8), 16) % 100
const ROOT = '00f067aa0ba902b7'
const SPAN_IDS = ['00f067aa0ba902b7', '53ce929d0e0e4736', 'b7ad6b7169203331', 'c3a91f0e5d2b7a64', '9f1d2c3b4a5e6f70', '3d4e5f6a7b8c9d01', '7a6b5c4d3e2f1a09']

const OUTCOMES: Record<string, { gatewayMs: number; error: boolean; what: string }> = {
  'Fast and OK': { gatewayMs: 54, error: false, what: 'all calls succeed' },
  'Slow card gateway (1.8 s)': { gatewayMs: 1800, error: false, what: 'the card gateway takes 1.8 s' },
  'Payment fails (500)': { gatewayMs: 54, error: true, what: 'the card gateway returns 502 and Payment answers 500' },
}

const bytes = (b: number) => {
  const gb = b / 1e9
  if (gb >= 1000) return `${Number((gb / 1000).toFixed(2))} TB`
  if (gb >= 1) return `${Number(gb.toFixed(2))} GB`
  return `${Number((b / 1e6).toFixed(0))} MB`
}

interface Span { n: number; svc: string; name: string; start: number; ms: number; parent: number | null; status: string }

function buildSpans(gatewayMs: number, error: boolean): Span[] {
  // Times in ms from the start of the request. Payment's inner steps stretch with the gateway.
  const gwStart = 50
  const gwEnd = gwStart + gatewayMs
  const payEnd = gwEnd + 4
  const callEnd = payEnd + 3
  const rootEnd = callEnd + 8
  const st = error ? 'ERROR' : 'OK'
  return [
    { n: 1, svc: 'checkout', name: 'POST /checkout', start: 0, ms: rootEnd, parent: null, status: st },
    { n: 2, svc: 'checkout', name: 'call inventory', start: 8, ms: 32, parent: 1, status: 'OK' },
    { n: 3, svc: 'inventory', name: 'GET /stock', start: 10, ms: 28, parent: 2, status: 'OK' },
    { n: 4, svc: 'inventory', name: 'SELECT stock', start: 12, ms: 24, parent: 3, status: 'OK' },
    { n: 5, svc: 'checkout', name: 'call payment', start: 42, ms: callEnd - 42, parent: 1, status: st },
    { n: 6, svc: 'payment', name: 'POST /charge', start: 45, ms: payEnd - 45, parent: 5, status: st },
    { n: 7, svc: 'payment', name: 'card gateway', start: gwStart, ms: gatewayMs, parent: 6, status: st },
  ]
}

function waterfall(spans: Span[]): string {
  const total = spans[0].ms
  const width = 28
  const depth = (s: Span): number => (s.parent === null ? 0 : 1 + depth(spans[s.parent - 1]))
  return spans
    .map((s) => {
      const a = Math.round((s.start / total) * width)
      const len = Math.max(1, Math.round((s.ms / total) * width))
      const bar = ' '.repeat(a) + '█'.repeat(Math.min(len, width - a))
      const label = `${'  '.repeat(depth(s))}${s.svc}: ${s.name}`
      return `${label.padEnd(34)}|${bar.padEnd(width)}| ${s.ms} ms${s.status === 'ERROR' ? ' ✗' : ''}`
    })
    .join('\n')
}

const simulator: Simulator = {
  fields: [
    { id: 'outcome', label: 'What happens to the request', options: Object.keys(OUTCOMES) },
    { id: 'sampling', label: 'Sampling rule', options: ['Keep everything (100%)', 'Head: keep 1% at the start', 'Tail: keep errors, slow and 1%'] },
    { id: 'context', label: 'Trace header on the call to Payment', options: ['Passed on', 'Lost (a queue hop drops it)'] },
    { id: 'rate', label: 'Requests a second', options: ['1k', '20k'] },
  ],
  defaults: {
    outcome: 'Slow card gateway (1.8 s)',
    sampling: 'Head: keep 1% at the start',
    context: 'Passed on',
    rate: '1k',
  },
  run({ outcome, sampling, context, rate }) {
    const o = OUTCOMES[outcome] ?? OUTCOMES['Fast and OK']
    const rps = rate === '20k' ? 20000 : 1000
    const mode = sampling.startsWith('Head') ? 'head' : sampling.startsWith('Tail') ? 'tail' : 'all'
    const lost = context.startsWith('Lost')
    const spans = buildSpans(o.gatewayMs, o.error)
    const total = spans[0].ms
    const bad = o.error || total >= SLOW_MS

    // Which spans belong to which trace. A lost header splits the request in two.
    const mainSpans = lost ? spans.filter((s) => s.n <= 5) : spans
    const orphanSpans = lost ? spans.filter((s) => s.n >= 6) : []
    const bA = bucket(TRACE_A)
    const bB = bucket(TRACE_B)
    const headKeepA = mode === 'all' || (mode === 'head' && bA < 1)
    const headKeepB = mode === 'all' || (mode === 'head' && bB < 1)
    const orphanTotal = orphanSpans.length ? Math.max(...orphanSpans.map((s) => s.start + s.ms)) - orphanSpans[0].start : 0
    const orphanBad = o.error || orphanTotal >= SLOW_MS
    // A tail sampler judges each trace it sees: the main trace is judged on its own spans only.
    const mainBad = o.error || (lost ? 42 + (spans[4].ms) >= SLOW_MS : total >= SLOW_MS)
    const keepA = mode === 'tail' ? mainBad || bA < 1 : headKeepA
    const keepB = mode === 'tail' ? orphanBad || bB < 1 : headKeepB

    const flag = (keep: boolean) => (mode === 'head' ? (keep ? '01' : '00') : '01')
    const tpA = `00-${TRACE_A}-${ROOT}-${flag(headKeepA)}`

    const steps: Trace['steps'] = []

    steps.push({
      text:
        mode === 'head'
          ? `A customer posts an order. No tracing header comes with it, so the Tracing SDK in Checkout starts a new trace: a random 128-bit trace id and a root span id. Head sampling decides now, from the trace id: the last 8 hex digits are ${parseInt(TRACE_A.slice(-8), 16).toLocaleString('en-US')}, and ${parseInt(TRACE_A.slice(-8), 16).toLocaleString('en-US')} mod 100 = ${bA}. The rule keeps ids below 1, so this trace is ${headKeepA ? 'kept' : 'not sampled: its flag is 00, and the SDK will record no spans for it'}.`
          : mode === 'tail'
            ? `A customer posts an order. No tracing header comes with it, so the Tracing SDK in Checkout starts a new trace: a random 128-bit trace id and a root span id. With tail sampling nothing is decided yet, so the sampled flag is 01 and every span will be recorded and sent on.`
            : `A customer posts an order. No tracing header comes with it, so the Tracing SDK in Checkout starts a new trace: a random 128-bit trace id and a root span id. Everything is kept, so the sampled flag is 01.`,
      nodes: ['Client', 'Checkout Service', 'Tracing SDK'],
      data: `traceparent: ${tpA}\n            ver-trace id (16 bytes)-----------span id (8 bytes)-flags\n${mode === 'head' ? `${bA} ${bA < 1 ? '<' : '≥'} 1 → ${headKeepA ? 'sampled' : 'not sampled'}` : 'sampled flag = 01'}`,
    })

    steps.push({
      text: `Checkout calls Inventory. The SDK makes a client span "call inventory" and puts its own span id in the traceparent header, so Inventory's server span can name it as its parent. Inventory runs one SELECT and answers in 28 ms.`,
      nodes: ['Checkout Service', 'Inventory Service', 'Tracing SDK'],
      data: `GET /stock/sku-9912\ntraceparent: 00-${TRACE_A}-${SPAN_IDS[1]}-${flag(headKeepA)}\n\nspan ${SPAN_IDS[2]}: parent ${SPAN_IDS[1]}, "GET /stock", 28 ms`,
    })

    if (lost) {
      steps.push({
        text: `Checkout calls Payment, but the header is lost on the way (a queue or a thread pool that does not copy it). Payment sees no traceparent, so its SDK starts a second, unrelated trace with id ${TRACE_B}. From now on the request is cut in two: ${mainSpans.length} spans in one trace and ${orphanSpans.length} in another, and nothing links them.`,
        nodes: ['Checkout Service', 'Payment Service', 'Tracing SDK'],
        data: `POST /charge\n(no traceparent header)\n\nPayment starts a NEW trace: ${TRACE_B}\n${bB} ${bB < 1 ? '<' : '≥'} 1 → ${mode === 'head' ? (headKeepB ? 'sampled' : 'not sampled') : 'decided later'}`,
      })
    } else {
      steps.push({
        text: `Checkout calls Payment with the same trace id. In this request, ${o.what}. ${o.gatewayMs >= 1000 ? 'This one step is almost the whole request, which is what a trace shows at a glance.' : o.error ? 'The error is recorded on the spans along the path, so the trace shows exactly where it began.' : 'Every call is quick.'}`,
        nodes: ['Checkout Service', 'Payment Service', 'Tracing SDK'],
        data: `POST /charge\ntraceparent: 00-${TRACE_A}-${SPAN_IDS[4]}-${flag(headKeepA)}\n\nspan ${SPAN_IDS[6]}: parent ${SPAN_IDS[5]}, "card gateway", ${o.gatewayMs} ms${o.error ? ', status ERROR (502)' : ''}`,
      })
    }

    const recorded = mode === 'head' ? (headKeepA ? mainSpans.length : 0) + (lost && headKeepB ? orphanSpans.length : 0) : spans.length
    steps.push({
      text:
        recorded === 0
          ? `Because the flag was 00, the SDKs create no spans at all. Nothing is queued and nothing leaves the process, which is why head sampling is so cheap. It is also why this slow or failing request will never appear in the tool.`
          : `Each service's SDK holds finished spans in memory and ships them in batches (say every 5 s or 512 spans) to the Collector Agent on the same host, so a request is never delayed by tracing. ${recorded} spans leave the services for this request.`,
      nodes: recorded === 0 ? ['Tracing SDK', 'Collector Agent'] : ['Tracing SDK', 'Collector Agent', 'Span Queue'],
      data: recorded === 0 ? 'spans recorded: 0\nspans sent: 0' : spans.map((s) => `${s.n} ${s.svc.padEnd(9)} ${s.name.padEnd(15)} +${s.start} ms  ${s.ms} ms ${s.status}`).join('\n'),
    })

    if (recorded > 0) {
      steps.push({
        text: `The Collector Agent forwards the batches to the Span Queue, keyed by trace id. All spans with one trace id land on the same partition, so one Sampler instance sees the whole trace, even though the spans came from three services.`,
        nodes: ['Collector Agent', 'Span Queue', 'Sampler'],
        data: `partition = hash(trace_id) mod 64\n${TRACE_A} → partition ${bA % 64}${lost ? `\n${TRACE_B} → partition ${bB % 64} (a different one)` : ''}`,
      })
    }

    steps.push({
      text:
        mode === 'tail'
          ? `The Sampler holds each trace's spans for ${WAIT_S} s, until the trace looks finished. Then it applies the rules: keep if any span has an error, keep if the trace took ${SLOW_MS / 1000} s or more, otherwise keep 1% by trace id. ${lost ? `The main trace has ${mainSpans.length} spans${mainBad ? ' and is kept' : ' and is dropped'}; the orphan with ${orphanSpans.length} spans is ${keepB ? 'kept' : 'dropped'}.` : `This trace ${keepA ? `is kept: ${o.error ? 'it has an error' : total >= SLOW_MS ? `it took ${total} ms` : `its id gave ${bA}, below 1`}` : `is dropped: no error, ${total} ms is under ${SLOW_MS} ms, and ${bA} is not below 1`}.`}`
          : mode === 'head'
            ? `The Sampler keeps everything it receives, because the decision was already made at the start. ${recorded === 0 ? 'No spans for this trace reached it.' : 'Every span that arrives is passed on.'}`
            : `The Sampler passes everything through: nothing is dropped, so the store takes every span.`,
      nodes: ['Span Queue', 'Sampler'],
      data: mode === 'tail' ? `rule 1: any span ERROR → keep\nrule 2: duration ≥ ${SLOW_MS} ms → keep\nrule 3: trace id mod 100 < 1 → keep\n${TRACE_A}: ${keepA ? 'KEEP' : 'DROP'}${lost ? `\n${TRACE_B}: ${keepB ? 'KEEP' : 'DROP'}` : ''}` : `${TRACE_A}: ${keepA ? 'KEEP' : 'DROP'}`,
    })

    const kept = keepA || (lost && keepB)
    steps.push({
      text: kept
        ? `Kept traces are written to the Trace Store, one row per span keyed by trace id, so a whole trace is one read. The Trace Index gets one small entry per trace (services, root operation, duration, error flag) so people can search without scanning spans.`
        : `Dropped traces are never written. The Trace Store and Trace Index hold nothing for this request, which saves space, but it can no longer be looked at.`,
      nodes: kept ? ['Sampler', 'Trace Store', 'Trace Index'] : ['Sampler', 'Trace Store'],
      data: kept ? `INSERT INTO trace_index (trace_id, root, duration_ms, has_error)\nVALUES ('${TRACE_A}', 'checkout POST /checkout', ${lost ? spans[4].start + spans[4].ms : total}, ${o.error})${lost && keepB ? `\n-- and a second row for ${TRACE_B}` : ''}` : 'rows written: 0',
    })

    const view = (() => {
      if (!keepA && !(lost && keepB)) return `Trace ${TRACE_A} not found`
      if (!lost) return waterfall(spans)
      const parts = [keepA ? `trace ${TRACE_A}\n${waterfall(mainSpans)}\n"call payment" has no children: the trace stops here.` : `trace ${TRACE_A} not found`]
      if (keepB) parts.push(`trace ${TRACE_B}\n${waterfall(orphanSpans.map((s, i) => ({ ...s, start: s.start - orphanSpans[0].start, parent: s.parent === 5 ? null : s.parent !== null ? s.parent - 5 : null, n: i + 1 })))}`)
      return parts.join('\n\n')
    })()
    steps.push({
      text: kept
        ? lost
          ? `An engineer searches for the slow or failing checkout. The Query Service finds trace ids in the Trace Index and loads the spans from the Trace Store. Because the header was lost, the Trace UI shows two partial traces. The Payment half has no parent, and the Checkout half ends at "call payment". Fixing the propagation is the first job.`
          : `An engineer searches for the failing or slow checkout. The Query Service finds trace ids in the Trace Index, loads the spans of one from the Trace Store and the Trace UI draws a waterfall: each bar starts when the span started and is as wide as it lasted. ${o.gatewayMs >= 1000 ? `The card gateway bar is ${o.gatewayMs} of ${total} ms, ${Math.round((o.gatewayMs / total) * 100)}% of the request.` : o.error ? 'The red bar shows the card gateway failed first, and the errors above it come from that.' : 'No bar stands out.'}`
        : `An engineer searches for the checkout that was slow or failed. The Trace Index has no entry, so the Query Service finds nothing. The metrics showed that something was wrong, but the one trace that would explain it was thrown away before anyone knew it mattered.`,
      nodes: ['Trace UI', 'Query Service', 'Trace Index', 'Trace Store'],
      data: view,
    })

    // Cost of the rule.
    const spansPerSec = rps * SPANS_PER_TRACE
    const dayAll = spansPerSec * SPAN_BYTES * DAY_S
    const keptShare = mode === 'all' ? 1 : mode === 'head' ? BASE_RATE : BAD_SHARE + (1 - BAD_SHARE) * BASE_RATE
    const dayKept = dayAll * keptShare
    const buffer = mode === 'tail' ? spansPerSec * WAIT_S * SPAN_BYTES : 0
    steps.push({
      text: `The cost of the rule at ${shortNumber(rps)} requests a second: ${SPANS_PER_TRACE} spans a request is ${shortNumber(spansPerSec)} spans a second, and at about ${SPAN_BYTES} bytes each that is ${bytes(dayAll)} a day if you keep all of it. ${mode === 'all' ? 'Keeping everything stores all of that.' : mode === 'head' ? `Head 1% stores ${bytes(dayKept)} a day, but it keeps only 1% of the failing traces too.` : `Tail keeps ${(keptShare * 100).toFixed(2)}% (${BAD_SHARE * 100}% bad, plus 1% of the other ${(1 - BAD_SHARE) * 100}%), so it stores ${bytes(dayKept)} a day and nearly every bad trace. The price is memory: ${shortNumber(spansPerSec)} spans a second held for ${WAIT_S} s is ${bytes(buffer)} in the Sampler.`}`,
      nodes: ['Tracing SDK', 'Sampler', 'Trace Store'],
      data: `${shortNumber(rps)} req/s × ${SPANS_PER_TRACE} spans = ${shortNumber(spansPerSec)} spans/s\n× ${SPAN_BYTES} B × ${DAY_S.toLocaleString('en-US')} s = ${bytes(dayAll)}/day if all kept\nkept share ${(keptShare * 100).toFixed(2)}% → ${bytes(dayKept)}/day${mode === 'tail' ? `\nsampler buffer: ${shortNumber(spansPerSec)} × ${WAIT_S} s × ${SPAN_BYTES} B = ${bytes(buffer)}` : ''}`,
    })

    const seen = kept ? (lost ? (keepA && keepB ? 'two partial traces' : 'one partial trace') : 'a full trace') : 'no trace'
    return {
      input: `${outcome}, ${sampling}, header ${lost ? 'lost' : 'passed on'}, ${shortNumber(rps)} req/s → ${seen}${bad && !kept ? ' (a bad request was dropped)' : ''}, ${bytes(dayKept)}/day`,
      steps,
    }
  },
}

export const distributedTracing: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'distributed-tracing',
  title: 'Distributed Tracing',
  blurb: 'How to follow one request through many services: trace ids, spans, context headers, sampling and the waterfall',
  guides: ['push-vs-pull-in-metrics-collecting-systems', 'primer-availability-patterns'],
  takeaways: [
    'A trace is the whole story of one request; a span is one timed step in it, with a parent, so the spans form a tree.',
    'Context propagation makes it work: the trace id and parent span id travel in a header (W3C traceparent) on every call, queue message and thread hand-off.',
    'Never make the user wait for tracing: spans are batched in memory, sent to a local collector and queued, off the request path.',
    'Tracing every request is too costly at scale, so you sample: head sampling decides cheaply at the start, tail sampling decides after the trace is complete.',
    'Head sampling can throw away the one slow or failing request you needed; tail sampling keeps it, but must buffer every span for a while.',
    'Store spans by trace id for one-read lookups, and keep a small index of services, durations and errors for search.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [],
    nodes: [
      { id: 'client', label: 'Client', shape: 'ellipse', color: 'blue', group: null },
      { id: 'checkout', label: 'Checkout Service', shape: 'rectangle', color: 'violet', group: null },
      { id: 'inventory', label: 'Inventory Service', shape: 'rectangle', color: 'violet', group: null },
      { id: 'payment', label: 'Payment Service', shape: 'rectangle', color: 'violet', group: null },
      { id: 'sdk', label: 'Tracing SDK', shape: 'rectangle', color: 'violet', group: null },
      { id: 'agent', label: 'Collector Agent', shape: 'rectangle', color: 'orange', group: null },
      { id: 'queue', label: 'Span Queue', shape: 'rectangle', color: 'yellow', group: null },
      { id: 'sampler', label: 'Sampler', shape: 'diamond', color: 'orange', group: null },
      { id: 'store', label: 'Trace Store', shape: 'rectangle', color: 'green', group: null },
      { id: 'index', label: 'Trace Index', shape: 'rectangle', color: 'green', group: null },
      { id: 'query', label: 'Query Service', shape: 'rectangle', color: 'violet', group: null },
      { id: 'ui', label: 'Trace UI', shape: 'ellipse', color: 'blue', group: null },
    ],
    edges: [
      { from: 'client', to: 'checkout', label: 'order request', dashed: false },
      { from: 'checkout', to: 'sdk', label: 'start root span', dashed: false },
      { from: 'checkout', to: 'inventory', label: 'call + traceparent', dashed: false },
      { from: 'checkout', to: 'payment', label: 'call + traceparent', dashed: false },
      { from: 'inventory', to: 'sdk', label: 'finished spans', dashed: true },
      { from: 'payment', to: 'sdk', label: 'finished spans', dashed: true },
      { from: 'sdk', to: 'agent', label: 'batched spans (OTLP)', dashed: false },
      { from: 'agent', to: 'queue', label: 'keyed by trace id', dashed: false },
      { from: 'queue', to: 'sampler', label: 'whole traces', dashed: false },
      { from: 'sampler', to: 'store', label: 'keep: all spans', dashed: false },
      { from: 'sampler', to: 'index', label: 'keep: summary', dashed: false },
      { from: 'ui', to: 'query', label: 'find a trace', dashed: false },
      { from: 'query', to: 'index', label: 'search', dashed: false },
      { from: 'query', to: 'store', label: 'load spans', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'spans',
        name: 'spans',
        columns: [
          { name: 'trace_id', type: 'char(32)', pk: true, fk: 'trace_index.trace_id', nullable: false, unique: false },
          { name: 'span_id', type: 'char(16)', pk: true, fk: null, nullable: false, unique: false },
          { name: 'parent_span_id', type: 'char(16)', pk: false, fk: null, nullable: true, unique: false },
          { name: 'service', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'start_us', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'duration_us', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'attributes', type: 'jsonb', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(trace_id) — all spans of a trace in one read, the main access path'],
      },
      {
        id: 'trace_index',
        name: 'trace_index',
        columns: [
          { name: 'trace_id', type: 'char(32)', pk: true, fk: null, nullable: false, unique: false },
          { name: 'root_service', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'root_name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'services', type: 'text[]', pk: false, fk: null, nullable: false, unique: false },
          { name: 'start_time', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'duration_ms', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'has_error', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(root_service, start_time) — recent traces of one service', '(has_error, start_time) — recent failures', '(duration_ms) — the slowest traces'],
      },
      {
        id: 'sampling_rules',
        name: 'sampling_rules',
        columns: [
          { name: 'rule_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'service', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'operation', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'keep_errors', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
          { name: 'keep_over_ms', type: 'int', pk: false, fk: null, nullable: true, unique: false },
          { name: 'base_rate', type: 'real', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(service, operation) unique — one rule per operation'],
      },
    ],
    relations: [{ from: 'trace_index', to: 'spans', kind: 'one-to-many', label: 'is made of' }],
  },
  explanation: {
    title: 'Distributed Tracing',
    summary:
      'A single click on "Pay" can touch a dozen services. When it is slow, which one is to blame? Distributed tracing gives every request a trace id, records each step as a timed span, and passes the id along every call so the spans can be joined into one tree. Because storing every span costs a lot, systems sample: they keep a small share, ideally all the slow and failing ones.',
    sections: [
      {
        heading: 'Overview',
        body: 'Logs tell you what one service did. Metrics tell you that something is wrong on average. Neither tells you where one slow request spent its time across many services. A trace does.\n\nA **trace** is the full path of one request. It is made of **spans**: one span is one timed step, such as "Payment: POST /charge, 63 ms". Each span knows its parent, so the spans form a tree and the Trace UI can draw a **waterfall**: one bar per span, laid out by time.\n\nThe hard parts are not the drawing. They are: carrying the trace id across every hop (context propagation), adding almost no delay to the request, and storing a huge number of spans cheaply (sampling).',
      },
      {
        heading: 'Requirements',
        body: '- Follow one request across many services, queues and databases.\n- Add under 1% extra latency and CPU to the services being traced.\n- Never fail or slow a request because tracing is down.\n- Find a trace by id, by service, by duration or by error.\n- Handle millions of spans a second across thousands of services.\n- Keep the slow and failing traces even when most are dropped.\n- Not required: perfect completeness. A few lost spans are fine.',
      },
      {
        heading: 'Capacity estimates',
        body: 'An example with 1k requests a second.\n- A checkout touches 3 services and makes 7 spans. Spans a second: 1k × 7 = 7k.\n- A stored span is about 500 bytes (ids, name, times, a few attributes). Bytes a second: 7k × 500 = 3.5 MB.\n- Per day: 3.5 MB × 86,400 s = 302.4 GB. At 20k requests a second that is 6.05 TB a day.\n- Head sampling at 1% keeps 3.02 GB a day (at 1k a second).\n- Tail sampling keeps all errors (1%) and slow traces (1%) plus 1% of the other 98%: 0.02 + 0.98 × 0.01 = 2.98%, about 9 GB a day.\n- Tail buffer: it holds every span for 30 s: 7k × 30 s × 500 B = 105 MB at 1k a second, and 2.1 GB at 20k.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client sends an order to the Checkout Service, which has no trace header, so the Tracing SDK starts a trace: a trace id and a root span.\n2. The Checkout Service calls the Inventory Service and the Payment Service and puts the trace id and its own span id in the traceparent header.\n3. Each service creates spans in its own Tracing SDK and, on finish, hands them to the SDK\'s in-memory batch.\n4. The Tracing SDK sends batches to the Collector Agent on the same machine.\n5. The Collector Agent forwards spans to the Span Queue, keyed by trace id.\n6. The Sampler reads whole traces from the Span Queue and decides which to keep.\n7. Kept spans go to the Trace Store, and a summary goes to the Trace Index.\n8. An engineer opens the Trace UI, which asks the Query Service to search the Trace Index and load the spans from the Trace Store.',
      },
      {
        heading: 'Components',
        body: '- Client: the caller; it sends no trace header, so the first service starts the trace.\n- Checkout Service: the entry service; it owns the root span and calls the others.\n- Inventory Service: checks stock; it continues the trace from the header it receives.\n- Payment Service: charges the card; if it does not receive the header it starts a separate trace.\n- Tracing SDK: library in each service that makes spans, copies the header onto outgoing calls and batches finished spans.\n- Collector Agent: a small process on each host that takes spans from the SDK so services never wait on the network.\n- Span Queue: a log such as Kafka that holds spans, partitioned by trace id.\n- Sampler: decides which traces to keep; with tail sampling it waits for a trace to finish first.\n- Trace Store: keeps every kept span, keyed by trace id, in a wide-column or object store.\n- Trace Index: a search index with one small entry per trace.\n- Query Service: answers searches and loads a trace from the two stores.\n- Trace UI: the screen where engineers search and read waterfalls.',
      },
      {
        heading: 'Key decisions',
        body: '- Propagate with a standard header: W3C traceparent (version, trace id, parent span id, flags). Any language and vendor can read it.\n- Keep tracing off the request path: batch in memory, send to a local agent, and drop spans when the buffer is full instead of blocking.\n- Head vs tail sampling: head decides at the first service from the trace id, so it is cheap and consistent but blind. Tail waits for the whole trace, so it can keep errors and slow ones, but needs the memory to buffer and all spans of a trace in one place.\n- Partition by trace id so one Sampler instance sees every span of a trace.\n- Store by trace id (one read per trace) and index a few fields for search. Do not index every attribute.\n- Always-on rules, not only random: errors, slow traces and named customers or endpoints are kept.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Collectors and the Sampler scale out by partition. A Sampler crash loses the traces it was holding, at most 30 s; accept it or replay from the queue.\n- Lost header: one missing hop splits a trace in two. Test propagation across queues, thread pools and async jobs, and use a span link when a batch job joins many traces.\n- Clock skew: servers\' clocks differ by milliseconds, so a child can appear to start before its parent. Draw by parent links first, and treat times as approximate.\n- Overload: when the queue lags, drop the least useful spans first (healthy fast traces), not the errors.\n- Cost: the Trace Store grows without end, so keep traces for 7 to 14 days and keep only the index longer.\n- Privacy: attributes can carry emails or card numbers. Strip them in the SDK.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How does the trace id travel across services, and across a message queue?\n- Head or tail sampling, and why?\n- How do you keep tracing from slowing the services?\n- How would you store and search billions of spans?\n- What breaks if one service forgets to forward the header?\n- How do traces, metrics and logs fit together?\n- How do you handle clock differences between servers?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Continue a trace: read and write the traceparent header',
        language: 'javascript',
        source: `import { randomBytes } from 'node:crypto'

const hex = (n) => randomBytes(n).toString('hex')

// "00-<trace id>-<parent span id>-<flags>", flags 01 = sampled.
export function parse(header) {
  const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(header ?? '')
  return m ? { traceId: m[1], parentId: m[2], sampled: m[3] === '01' } : null
}

// Start a span: continue the caller's trace, or begin a new one.
export function startSpan(name, incomingHeader, keepRate = 0.01) {
  const ctx = parse(incomingHeader)
  const traceId = ctx?.traceId ?? hex(16)
  const sampled = ctx ? ctx.sampled : parseInt(traceId.slice(-8), 16) % 100 < keepRate * 100
  return { name, traceId, spanId: hex(8), parentId: ctx?.parentId ?? null, sampled, start: Date.now() }
}

// Put the context on an outgoing call, with THIS span as the parent.
export const header = (span) => \`00-\${span.traceId}-\${span.spanId}-\${span.sampled ? '01' : '00'}\``,
        versions: [
          {
            language: 'python',
            source: `import os, re, time

def _hex(n): return os.urandom(n).hex()
_RE = re.compile(r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$")

def parse(header):
    m = _RE.match(header or "")
    return {"trace_id": m[1], "parent_id": m[2], "sampled": m[3] == "01"} if m else None

def start_span(name, incoming=None, keep_rate=0.01):
    ctx = parse(incoming)
    trace_id = ctx["trace_id"] if ctx else _hex(16)
    sampled = ctx["sampled"] if ctx else int(trace_id[-8:], 16) % 100 < keep_rate * 100
    return {"name": name, "trace_id": trace_id, "span_id": _hex(8),
            "parent_id": ctx["parent_id"] if ctx else None, "sampled": sampled, "start": time.time()}

def header(span):
    return f"00-{span['trace_id']}-{span['span_id']}-{'01' if span['sampled'] else '00'}"`,
          },
        ],
      },
      {
        title: 'Tail sampler: hold spans, then decide',
        language: 'javascript',
        source: `const WAIT_MS = 30_000
const SLOW_MS = 1000
const pending = new Map() // trace id -> { spans, firstSeen }

export function onSpan(span) {
  const t = pending.get(span.traceId) ?? { spans: [], firstSeen: Date.now() }
  t.spans.push(span)
  pending.set(span.traceId, t)
}

// Run every few seconds: judge traces that have been quiet long enough.
export function sweep(store, index, now = Date.now()) {
  for (const [id, t] of pending) {
    if (now - t.firstSeen < WAIT_MS) continue
    pending.delete(id)
    const root = t.spans.find((s) => !s.parentId)
    const hasError = t.spans.some((s) => s.status === 'ERROR')
    const slow = (root?.durationMs ?? 0) >= SLOW_MS
    const lucky = parseInt(id.slice(-8), 16) % 100 < 1 // 1% baseline
    if (hasError || slow || lucky) {
      store.write(id, t.spans)
      index.write({ traceId: id, durationMs: root?.durationMs, hasError })
    }
  }
}`,
        versions: [
          {
            language: 'go',
            source: `package tail

import (
	"strconv"
	"sync"
	"time"
)

type Span struct {
	TraceID, ParentID, Status string
	DurationMs                int
}

type trace struct {
	spans     []Span
	firstSeen time.Time
}

type Sampler struct {
	mu      sync.Mutex
	pending map[string]*trace
	Keep    func(id string, spans []Span, hasError bool)
}

func (s *Sampler) OnSpan(sp Span) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.pending[sp.TraceID]
	if !ok {
		t = &trace{firstSeen: time.Now()}
		s.pending[sp.TraceID] = t
	}
	t.spans = append(t.spans, sp)
}

// Sweep judges traces that have waited 30 s: error, slow (1 s) or 1% by id.
func (s *Sampler) Sweep(now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, t := range s.pending {
		if now.Sub(t.firstSeen) < 30*time.Second {
			continue
		}
		delete(s.pending, id)
		hasErr, slow := false, false
		for _, sp := range t.spans {
			hasErr = hasErr || sp.Status == "ERROR"
			slow = slow || (sp.ParentID == "" && sp.DurationMs >= 1000)
		}
		n, _ := strconv.ParseUint(id[len(id)-8:], 16, 64)
		if hasErr || slow || n%100 < 1 {
			s.Keep(id, t.spans, hasErr)
		}
	}
}`,
          },
        ],
      },
      {
        title: 'Find the slowest traces (SQL)',
        language: 'sql',
        source: `-- The 10 slowest checkout traces in the last hour that touched Payment.
SELECT trace_id, duration_ms, has_error
FROM trace_index
WHERE root_service = 'checkout'
  AND start_time > now() - interval '1 hour'
  AND 'payment' = ANY (services)
ORDER BY duration_ms DESC
LIMIT 10;`,
      },
    ],
    related: ['Trace and span', 'Context propagation', 'W3C traceparent', 'Head sampling', 'Tail sampling', 'OpenTelemetry', 'Waterfall view'],
  },
  simulator,
}
