import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator makes 200k hashtag posts in the browser from a fixed seed
// (20k possible tags, Zipf-shaped: tag of rank r is used in proportion to 1 / r^s), counts them
// exactly, then again with a count-min sketch of d = 4 rows. The hashes are FNV-1a with a final mix,
// combined as position_i = (h1 + i × h2) mod w. The error bound is the textbook one: with w columns
// an estimate is at most (e / w) × N too high, with probability 1 − e^(−d).

const U = 20_000
const N = 200_000
const D = 4
const K = 10
const NAMES = ['worldcup', 'election', 'budget', 'monsoon', 'iphone', 'ipl', 'earthquake', 'oscars', 'diwali', 'nasa', 'f1', 'cricket']
const tagName = (i: number) => '#' + (NAMES[i] ?? 'tag' + i)

const SKEWS = ['Everyday: a few huge tags (Zipf 1.0)', 'Flat: many similar tags (Zipf 0.7)']
const WIDTHS = ['50', '200', '1000', '5000']
const WORKERS = ['1', '4']
const SPLITS = ['Split by hashtag', 'Split at random, merge top-K lists', 'Split at random, add the sketches']

const L = {
  client: 'Client (posts and reads)',
  api: 'Post and Trending API',
  stream: 'Event Stream (Kafka)',
  workers: 'Counter Workers',
  sketch: 'Count-Min Sketch (d × w counters)',
  heap: 'Top-K Heap (K candidates)',
  merger: 'Merger (every 10 s)',
  cache: 'Top-K Cache (Redis)',
  batch: 'Batch Recount (hourly)',
  store: 'Exact Counts (columnar store)',
}

function mix(text: string, seed: number): number {
  let h = (2166136261 ^ seed) >>> 0
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Two hashes per tag, made once: row i of the sketch uses column (h1 + i × h2) mod w.
const H1 = Array.from({ length: U }, (_, t) => mix(tagName(t), 0))
const H2 = Array.from({ length: U }, (_, t) => (mix(tagName(t), 0x9e3779b9) | 1) >>> 0)
const col = (t: number, i: number, w: number) => (H1[t] + i * H2[t]) % w
const shardOf = (t: number, shards: number) => mix(tagName(t), 99) % shards

const streams = new Map<number, Uint16Array>()
function stream(s: number): Uint16Array {
  let out = streams.get(s)
  if (!out) {
    const cdf = new Float64Array(U)
    let z = 0
    for (let i = 0; i < U; i++) cdf[i] = z += 1 / Math.pow(i + 1, s)
    const r = rng(7)
    out = new Uint16Array(N)
    for (let e = 0; e < N; e++) {
      const x = r() * z
      let lo = 0
      let hi = U - 1
      while (lo < hi) {
        const m = (lo + hi) >> 1
        if (cdf[m] < x) lo = m + 1
        else hi = m
      }
      out[e] = lo
    }
    streams.set(s, out)
  }
  return out
}

const fmt = (n: number) => n.toLocaleString('en-US')
const pct = (x: number) => (x * 100).toFixed(1) + '%'

const simulator: Simulator = {
  fields: [
    { id: 'skew', label: 'Which tags people use', options: SKEWS },
    { id: 'width', label: 'Sketch width w (columns)', options: WIDTHS },
    { id: 'workers', label: 'Counter workers', options: WORKERS },
    { id: 'split', label: 'How posts are split and merged', options: SPLITS },
  ],
  defaults: { skew: SKEWS[0], width: '1000', workers: '4', split: SPLITS[0] },
  run(values) {
    const skew = SKEWS.includes(values.skew) ? values.skew : SKEWS[0]
    const w = WIDTHS.includes(values.width) ? Number(values.width) : 1000
    const shards = WORKERS.includes(values.workers) ? Number(values.workers) : 4
    const split = SPLITS.includes(values.split) ? values.split : SPLITS[0]
    const s = skew === SKEWS[0] ? 1 : 0.7
    const ev = stream(s)

    const exact = new Map<number, number>()
    for (const t of ev) exact.set(t, (exact.get(t) ?? 0) + 1)
    const truth = [...exact].sort((a, b) => b[1] - a[1] || a[0] - b[0])
    const trueTop = truth.slice(0, K)
    const trueSet = new Set(trueTop.map((x) => x[0]))

    // One sketch and one candidate heap per worker.
    const sketches = Array.from({ length: shards }, () => Array.from({ length: D }, () => new Uint32Array(w)))
    const heaps = Array.from({ length: shards }, () => new Map<number, number>())
    const estimate = (sk: Uint32Array[], t: number) => {
      let m = Infinity
      for (let i = 0; i < D; i++) m = Math.min(m, sk[i][col(t, i, w)])
      return m
    }
    const inShard = new Array<number>(shards).fill(0)
    ev.forEach((t, j) => {
      const sh = shards === 1 ? 0 : split === SPLITS[0] ? shardOf(t, shards) : j % shards
      inShard[sh]++
      const sk = sketches[sh]
      for (let i = 0; i < D; i++) sk[i][col(t, i, w)]++
      const e = estimate(sk, t)
      const h = heaps[sh]
      if (h.has(t) || h.size < K) h.set(t, e)
      else {
        let minK = -1
        let minV = Infinity
        for (const [k, v] of h) if (v < minV) { minV = v; minK = k }
        if (e > minV) { h.delete(minK); h.set(t, e) }
      }
    })

    // Merge.
    let merged: [number, number][]
    if (shards > 1 && split === SPLITS[1]) {
      const m = new Map<number, number>()
      for (const h of heaps) for (const [k, v] of h) m.set(k, (m.get(k) ?? 0) + v)
      merged = [...m]
    } else if (shards > 1 && split === SPLITS[2]) {
      const sum = Array.from({ length: D }, (_, i) => {
        const a = new Uint32Array(w)
        for (const sk of sketches) for (let p = 0; p < w; p++) a[p] += sk[i][p]
        return a
      })
      const c = new Set<number>()
      for (const h of heaps) for (const k of h.keys()) c.add(k)
      merged = [...c].map((t) => [t, estimate(sum, t)])
    } else {
      const m = new Map<number, number>()
      for (const h of heaps) for (const [k, v] of h) m.set(k, v)
      merged = [...m]
    }
    merged.sort((a, b) => b[1] - a[1] || a[0] - b[0])
    const top = merged.slice(0, K)
    const hits = top.filter((x) => trueSet.has(x[0])).length
    const errs = top.map(([t, e]) => e - (exact.get(t) ?? 0))
    const maxOver = Math.max(0, ...errs)
    const maxUnder = Math.min(0, ...errs)
    const bound = Math.round((Math.E / w) * N)
    const sketchBytes = D * w * 4
    const row = ([t, e]: [number, number]) => `${tagName(t).padEnd(12)} estimate ${fmt(e).padStart(6)}   true ${fmt(exact.get(t) ?? 0).padStart(6)}   ${e - (exact.get(t) ?? 0) >= 0 ? '+' : ''}${e - (exact.get(t) ?? 0)}`

    const steps: Trace['steps'] = []
    const first = ev[0]
    steps.push({
      text: `${shortNumber(N)} posts arrive, each with one hashtag. The Post and Trending API writes each one to the Event Stream (Kafka). ${shards === 1 ? 'One Counter Worker reads all of them.' : split === SPLITS[0] ? `The stream is split by hashtag (hash of the tag mod ${shards}), so every post for one tag lands on the same Counter Worker.` : `The stream is split at random (post number mod ${shards}), so one tag's posts are spread over all ${shards} Counter Workers.`} There are ${fmt(exact.size)} different tags in this batch.`,
      nodes: [L.client, L.api, L.stream, L.workers],
      data: `POST /posts {"text": "…", "tag": "${tagName(first)}"}\n→ stream key: ${shards > 1 && split === SPLITS[0] ? `hash("${tagName(first)}") mod ${shards} = ${shardOf(first, shards)}` : 'none (round-robin)'}\nposts per worker: ${inShard.map(fmt).join(', ')}`,
    })

    const ex = trueTop[0][0]
    const exSh = shards === 1 ? 0 : split === SPLITS[0] ? shardOf(ex, shards) : 0
    const posList = Array.from({ length: D }, (_, i) => col(ex, i, w))
    const cells = posList.map((p, i) => sketches[exSh][i][p])
    steps.push({
      text: `For each post, a Counter Worker hashes the tag ${D} times, one per row, and adds 1 to each of the ${D} counters it points at. To ask "how many times was it used?", read those ${D} counters and take the smallest. The sketch has only ${D} × ${fmt(w)} = ${fmt(D * w)} counters (${sketchBytes >= 1000 ? Math.round(sketchBytes / 1000) + ' KB' : sketchBytes + ' bytes'}), however many tags there are, whereas exact counts need one entry per tag: ${fmt(exact.size)} here.`,
      nodes: [L.workers, L.sketch],
      data: `${tagName(ex)} on worker ${exSh}:\n${posList.map((p, i) => `row ${i}: column ${p} → counter ${fmt(cells[i])}`).join('\n')}\nestimate = min(${cells.map(fmt).join(', ')}) = ${fmt(Math.min(...cells))}`,
    })

    steps.push({
      text: `The sketch can't list tags, only answer for one you name. So each Counter Worker also keeps a small Top-K Heap: after each post it asks the sketch for that tag's estimate, and the tag stays in the heap only if it is among the ${K} highest estimates seen. Memory is ${K} tags plus the sketch, never the whole tag list.`,
      nodes: [L.workers, L.heap],
      data: heaps.map((h, i) => `worker ${i} keeps: ${[...h].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, v]) => `${tagName(t)}=${fmt(v)}`).join(', ')}${h.size > 4 ? ', …' : ''}`).join('\n'),
    })

    const mergeText =
      shards === 1
        ? 'With one worker there is nothing to merge: its heap is the answer.'
        : split === SPLITS[0]
          ? `Every tag lives on exactly one worker, so the Merger just joins the ${shards} heaps and keeps the ${K} biggest. No count is split, so none is lost.`
          : split === SPLITS[1]
            ? `Each tag's posts are spread over ${shards} workers. The Merger adds up each tag's numbers from the heaps that kept it. A worker that did not keep the tag has nothing to add, so its share is lost: the total comes out too low.`
            : `The Merger adds the ${shards} sketches cell by cell. A sketch is just counters, so the sum is the same sketch one worker would have made from all posts. It then asks that merged sketch for each tag any worker kept.`
    steps.push({
      text: `Every 10 seconds the Merger collects the workers' results. ${mergeText}`,
      nodes: [L.heap, L.merger],
      data: `${shards === 1 ? 'single worker' : split}\n${top.map(row).join('\n')}`,
    })

    steps.push({
      text: `The Merger writes the ${K} winners to the Top-K Cache (Redis). A Client asking for trending tags is served from there: one read, no counting at request time.`,
      nodes: [L.merger, L.cache, L.api, L.client],
      data: `SET trending:1h '${top.slice(0, 3).map((x) => tagName(x[0])).join(',')},…'\nGET /trending?k=${K}\n→ ${top.map((x) => tagName(x[0])).join('  ')}`,
    })

    const wrongRank = top.filter((x, i) => x[0] !== trueTop[i][0]).length
    steps.push({
      text: `The Batch Recount (hourly) counts the same posts exactly into the Exact Counts (columnar store), so we can grade the fast answer. It found ${hits} of the true top ${K}${hits < K ? `. Missing: ${trueTop.filter((x) => !top.some((y) => y[0] === x[0])).map((x) => tagName(x[0])).join(', ')}` : ''}. Largest overcount ${fmt(maxOver)}${maxUnder < 0 ? `; largest undercount ${fmt(-maxUnder)} (a sketch never undercounts, so this loss came from the merge)` : ''}. The sketch's own guarantee at w = ${fmt(w)}: at most (e ÷ w) × N = ${fmt(bound)} too high, with probability ${pct(1 - Math.exp(-D))} for any one tag${maxOver > bound ? '. Here one went past it: the heap keeps the tags with the most inflated estimates, so it is the unlucky ones that stay' : ''}.`,
      nodes: [L.batch, L.store],
      data: `true top ${K}:   ${trueTop.map((x) => tagName(x[0])).join(' ')}\nfast top ${K}:   ${top.map((x) => tagName(x[0])).join(' ')}\nin the true top ${K}: ${hits} of ${K}; positions that differ: ${wrongRank}\nbound: e ÷ ${w} × ${fmt(N)} = ${fmt(bound)}; measured max overcount ${fmt(maxOver)}\nmemory: sketch ${fmt(sketchBytes)} bytes vs exact ${fmt(exact.size)} entries × about 64 bytes = ${fmt(exact.size * 64)} bytes`,
    })

    return {
      input: `${skew.split(':')[0]} tags · w = ${fmt(w)} · ${shards} worker${shards > 1 ? 's' : ''}${shards > 1 ? ' · ' + split : ''}`,
      steps,
    }
  },
}

export const topKTrending: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'top-k-trending',
  title: 'Top-K Trending: Heavy Hitters in a Stream',
  blurb: 'Find the 10 most-used hashtags in a firehose of posts with a count-min sketch, a tiny heap and a batch check',
  guides: ['db-bloom-filter', 'primer-design-the-twitter-timeline-and-search-or-facebook-feed-and-search'],
  takeaways: [
    'Counting every item exactly needs memory for every distinct item; a count-min sketch uses a fixed grid of counters instead.',
    'A sketch only ever overcounts: estimate = the smallest of d counters, and it is at most (e ÷ w) × N too high with probability 1 − e^(−d).',
    'A sketch can answer for a tag but cannot list tags, so pair it with a small heap of K candidates.',
    'Split the stream by hashtag so each tag is counted in one place; if you split at random, add the sketches, never just merge the top-K lists.',
    'Trending means "now", so keep one sketch per minute and drop the oldest instead of trying to subtract.',
    'Serve the answer from a cache that a stream job refreshes every few seconds, and recount exactly in batch to correct drift.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'serve', label: 'Serving' },
      { id: 'fast', label: 'Fast path (seconds)' },
      { id: 'slow', label: 'Slow path (hourly)' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: L.api, shape: 'rectangle', color: 'violet', group: 'serve' },
      { id: 'cache', label: L.cache, shape: 'rectangle', color: 'red', group: 'serve' },
      { id: 'stream', label: L.stream, shape: 'rectangle', color: 'yellow', group: 'fast' },
      { id: 'workers', label: L.workers, shape: 'rectangle', color: 'orange', group: 'fast' },
      { id: 'sketch', label: L.sketch, shape: 'rectangle', color: 'red', group: 'fast' },
      { id: 'heap', label: L.heap, shape: 'rectangle', color: 'orange', group: 'fast' },
      { id: 'merger', label: L.merger, shape: 'rectangle', color: 'orange', group: 'fast' },
      { id: 'batch', label: L.batch, shape: 'rectangle', color: 'orange', group: 'slow' },
      { id: 'store', label: L.store, shape: 'rectangle', color: 'green', group: 'slow' },
    ],
    edges: [
      { from: 'client', to: 'api', label: 'POST /posts, GET /trending', dashed: false },
      { from: 'api', to: 'stream', label: 'one event per hashtag', dashed: false },
      { from: 'stream', to: 'workers', label: 'partitioned by tag', dashed: false },
      { from: 'workers', to: 'sketch', label: '+1 on d counters', dashed: false },
      { from: 'sketch', to: 'heap', label: 'estimate of the tag', dashed: false },
      { from: 'workers', to: 'heap', label: 'keep if in top K', dashed: false },
      { from: 'heap', to: 'merger', label: 'local top K', dashed: false },
      { from: 'merger', to: 'cache', label: 'SET trending', dashed: false },
      { from: 'cache', to: 'api', label: 'GET trending', dashed: false },
      { from: 'api', to: 'client', label: 'top 10 tags', dashed: false },
      { from: 'stream', to: 'batch', label: 'replay the hour', dashed: true },
      { from: 'batch', to: 'store', label: 'exact counts', dashed: false },
      { from: 'store', to: 'cache', label: 'correct the list', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'tag_counts',
        name: 'tag_counts',
        columns: [
          { name: 'window_start', type: 'timestamptz', pk: true, fk: null, nullable: false, unique: false },
          { name: 'tag', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'uses', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(window_start, uses DESC): the exact top K of an hour'],
      },
      {
        id: 'trending_snapshots',
        name: 'trending_snapshots',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'window', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'computed_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'source', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'tags', type: 'jsonb', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(window, computed_at DESC): the newest list per window'],
      },
    ],
    relations: [],
  },
  explanation: {
    title: 'Top-K Trending: Heavy Hitters in a Stream',
    summary:
      'A top-K service answers "what are the K most-used items right now?" over a stream too big to count exactly. The trick is a count-min sketch: a small grid of counters where each item adds 1 in d places and its count is read back as the smallest of those d counters. It can only guess too high, never too low. A small heap keeps the K best candidates, workers merge their lists every few seconds, and an hourly exact recount fixes any drift.',
    sections: [
      {
        heading: 'Overview',
        body: 'A social app wants a "Trending" box. Millions of posts arrive each hour, each with hashtags. The box must show the 10 tags used most in the last hour, refreshed every few seconds.\n\nThe simple way is a hash map from tag to count. It works until the number of different tags is huge: millions of keys, on every machine, rebuilt every hour. It also can\'t be split easily, because one popular tag is hit by every machine.\n\nThe approximate way, shown in the simulator, keeps a count-min sketch (a grid of counters) per worker plus a heap of K candidates. With 200k posts and 20k tags, one worker with a sketch of w = 1,000 columns found all 10 true top tags and overcounted by at most 106, using 16 KB. Try w = 50: only 1 of the 10 is found, because every counter is shared by hundreds of tags. Then try "Flat" tags with 4 workers and "Split at random, merge top-K lists" to see counts get lost in the merge.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Show the top K tags (K = 10) for the last hour, and for the last 5 minutes.\n- Refresh every 10 seconds.\n- Handle a sudden spike, such as an earthquake, without falling behind.\n\nHow well it must do it:\n- Reads come from a cache in under 10 ms.\n- Memory per worker stays small and fixed, however many distinct tags appear.\n- The list may be slightly off, but a truly popular tag must never be missing.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Posts: 300 million hashtag uses a day ÷ 86,400 s = about 3,472 a second. A peak of 3× is about 10,400 a second.\n- One hour: 300 million ÷ 24 = 12.5 million uses.\n- Exact counts: say 5 million different tags in an hour at about 64 bytes each (key, count, map overhead) = 320 MB per worker, rebuilt every hour.\n- Sketch: accept an error of ε = 0.0001 of the stream and a 1% chance of exceeding it. Then w = ⌈e ÷ ε⌉ = ⌈2.718 ÷ 0.0001⌉ = 27,183 columns and d = ⌈ln(1 ÷ 0.01)⌉ = ⌈4.6⌉ = 5 rows. That is 135,915 counters × 4 bytes = about 544 KB.\n- Error: ε × N = 0.0001 × 12.5 million = 1,250. A tag in the top 10 is used hundreds of thousands of times, so ±1,250 does not change the list.\n- One sketch per minute, 60 of them: 60 × 544 KB = about 33 MB per worker.\n- Measured in the simulator (200k posts, 20k tags, d = 4): one worker found 1 of the true top 10 at w = 50 (the largest overcount was 21,089), and all 10 at w = 200 (largest overcount 563), w = 1,000 (106) and w = 5,000 (13).',
      },
      {
        heading: 'Step by step',
        body: '1. The Client (posts and reads) sends a post to the Post and Trending API, which writes one event per hashtag to the Event Stream (Kafka), keyed by the tag.\n2. A Counter Workers process reads its partition. For each tag it adds 1 to d counters in its Count-Min Sketch (d × w counters).\n3. It reads the tag\'s estimate back (the smallest of the d counters) and offers it to the Top-K Heap (K candidates).\n4. Every 10 seconds the Merger (every 10 s) joins the workers\' heaps and keeps the K biggest.\n5. The Merger writes the list to the Top-K Cache (Redis).\n6. The Client asks for trending tags: the Post and Trending API reads the Top-K Cache (Redis) and returns it.\n7. Every hour, the Batch Recount (hourly) replays the hour from the Event Stream (Kafka) into the Exact Counts (columnar store) and corrects the cached list if the fast one drifted.',
      },
      {
        heading: 'Components',
        body: '- Client (posts and reads): sends posts and asks for the trending list.\n- Post and Trending API: accepts posts and serves the cached list.\n- Event Stream (Kafka): holds every hashtag event, split by tag so one tag is counted in one place.\n- Counter Workers: read events and update the sketch and heap.\n- Count-Min Sketch (d × w counters): a grid of d rows and w columns; each tag adds 1 in one column per row.\n- Top-K Heap (K candidates): the K tags with the highest estimates so far.\n- Merger (every 10 s): joins the workers\' candidates into one global top K.\n- Top-K Cache (Redis): holds the finished list for fast reads.\n- Batch Recount (hourly): counts the hour exactly, to check and correct the fast answer.\n- Exact Counts (columnar store): exact uses per tag per window, also used for history and analytics.',
      },
      {
        heading: 'Key decisions',
        body: '- Sketch or exact map. Under about a million tags, a map is simpler and exact. Past that, or when you must merge many workers, the sketch\'s fixed size wins.\n- Choose w from the error you accept (w = e ÷ ε) and d from the confidence (d = ln(1 ÷ δ)). In the simulator, with one worker, going from w = 200 to w = 1,000 cut the largest overcount from 563 to 106.\n- Split the stream by hashtag. Then each tag is counted on one worker and the merge is a plain join. Splitting at random spreads a hot tag over every worker.\n- If you do split at random, add the sketches cell by cell. With 4 workers and flat tags, merging only the top-K lists left one tag 242 too low, because some workers had dropped it from their heap; adding the sketches never came out too low.\n- Trending is about now. Keep one sketch per minute and add the last 60 to answer "last hour". Dropping the oldest is deleting a sketch. Sketches can\'t subtract cleanly.\n- Treat the fast list as a hint and the batch recount as the truth, and say which one a page shows.',
      },
      {
        heading: 'Scaling and failure',
        body: '- More posts: add partitions and workers. Each worker\'s memory stays the same.\n- A hot tag: one partition gets more than its share. Use a salted key (tag + a number from 0 to 3) for the few known hot tags and add the 4 sub-counts in the Merger.\n- A worker dies: Kafka keeps the events. A new worker replays the last few minutes from the saved offset and rebuilds the sketch.\n- The Merger dies: the cache keeps serving the last list. Add a "computed at" time so readers can see it is stale.\n- Cold start: replay the last hour from the stream into the minute sketches before serving.\n- Spam: a bot posting one tag 1 million times can steal the list. Count one use per account per tag per minute, or filter by account age.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why does a count-min sketch only overcount, and what does that mean for the top-K list?\n- How do you pick w and d for a given error and confidence?\n- How do you make it "last hour" instead of "all time"?\n- How do you merge results from many workers without losing counts?\n- What if one tag gets 50% of all traffic?\n- How would you test it against the truth?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'A count-min sketch with a top-K heap',
        language: 'javascript',
        source: `// d rows of w counters. A tag adds 1 in one column per row; its count is the smallest of the d.
class CountMin {
  constructor(w, d) {
    this.w = w; this.d = d
    this.rows = Array.from({ length: d }, () => new Uint32Array(w))
  }
  col(h1, h2, i) { return (h1 + i * h2) % this.w } // double hashing: h1, h2 come from the tag
  add(h1, h2) { for (let i = 0; i < this.d; i++) this.rows[i][this.col(h1, h2, i)]++ }
  estimate(h1, h2) {
    let m = Infinity
    for (let i = 0; i < this.d; i++) m = Math.min(m, this.rows[i][this.col(h1, h2, i)])
    return m // never below the true count
  }
}

// Keep the K tags with the highest estimates. (A real heap is faster; a Map is clearer.)
function offer(top, K, tag, est) {
  if (top.has(tag) || top.size < K) return top.set(tag, est)
  const [minTag, minEst] = [...top].reduce((a, b) => (b[1] < a[1] ? b : a))
  if (est > minEst) { top.delete(minTag); top.set(tag, est) }
}`,
        versions: [
          {
            language: 'java',
            source: `import java.util.*;

class CountMin {
  final int w, d;
  final int[][] rows;
  CountMin(int w, int d) { this.w = w; this.d = d; rows = new int[d][w]; }

  int col(long h1, long h2, int i) { return (int) ((h1 + i * h2) % w); }
  void add(long h1, long h2) { for (int i = 0; i < d; i++) rows[i][col(h1, h2, i)]++; }
  int estimate(long h1, long h2) {
    int m = Integer.MAX_VALUE;
    for (int i = 0; i < d; i++) m = Math.min(m, rows[i][col(h1, h2, i)]);
    return m; // never below the true count
  }
}

// Keep the K tags with the highest estimates.
static void offer(Map<String, Integer> top, int k, String tag, int est) {
  if (top.containsKey(tag) || top.size() < k) { top.put(tag, est); return; }
  var min = Collections.min(top.entrySet(), Map.Entry.comparingByValue());
  if (est > min.getValue()) { top.remove(min.getKey()); top.put(tag, est); }
}`,
          },
          {
            language: 'python',
            source: `class CountMin:
    def __init__(self, w, d):
        self.w, self.d = w, d
        self.rows = [[0] * w for _ in range(d)]

    def col(self, h1, h2, i):
        return (h1 + i * h2) % self.w

    def add(self, h1, h2):
        for i in range(self.d):
            self.rows[i][self.col(h1, h2, i)] += 1

    def estimate(self, h1, h2):
        # Never below the true count.
        return min(self.rows[i][self.col(h1, h2, i)] for i in range(self.d))

def offer(top, k, tag, est):
    if tag in top or len(top) < k:
        top[tag] = est
        return
    min_tag = min(top, key=top.get)
    if est > top[min_tag]:
        del top[min_tag]
        top[tag] = est`,
          },
        ],
      },
      {
        title: 'Merge workers by adding sketches',
        language: 'javascript',
        source: `// Sketches are linear: adding two cell by cell gives the sketch of both streams together.
function mergeSketches(sketches) {
  const out = new CountMin(sketches[0].w, sketches[0].d)
  for (const s of sketches)
    for (let i = 0; i < s.d; i++)
      for (let c = 0; c < s.w; c++) out.rows[i][c] += s.rows[i][c]
  return out
}

// Candidates = every tag any worker kept. Ask the merged sketch for each one.
function globalTopK(sketches, heaps, K, hashOf) {
  const merged = mergeSketches(sketches)
  const tags = new Set(heaps.flatMap((h) => [...h.keys()]))
  return [...tags]
    .map((t) => [t, merged.estimate(...hashOf(t))])
    .sort((a, b) => b[1] - a[1])
    .slice(0, K)
}`,
      },
      {
        title: 'The hour as 60 one-minute sketches',
        language: 'javascript',
        source: `// Trending = the last hour. Keep one sketch per minute; the oldest is simply dropped.
const minutes = [] // newest last, at most 60
function onMinuteTick(w, d) {
  minutes.push(new CountMin(w, d))
  if (minutes.length > 60) minutes.shift() // forgetting a minute = deleting its sketch
}
const current = () => minutes[minutes.length - 1]

// Count of a tag over the hour = sum of its estimate in each minute.
const lastHour = (h1, h2) => minutes.reduce((sum, s) => sum + s.estimate(h1, h2), 0)`,
      },
    ],
    related: ['Bloom filter', 'Kafka', 'Twitter timeline', 'Leaderboard', 'Ad click aggregator'],
  },
  simulator,
}
