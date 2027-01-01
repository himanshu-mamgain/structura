import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator builds a real inverted index over 12 product titles in the
// browser: analyse (lowercase, split, drop stop words, strip a plural "s"), postings with term
// frequencies, then Boolean match, TF-IDF or BM25 (k1 = 1.2, b = 0.75, idf = ln(1 + (N - n + 0.5) / (n + 0.5))).
// With 3 shards the documents are split by id mod 3 and each shard scores with its own statistics
// or with shared global ones, so the learner can see why shard-local scores disagree.

const DOCS = [
  'red running shoes for men lightweight running shoes',
  'blue running shoes for women',
  'red leather office shoes for men',
  'waterproof hiking boots for men and women',
  'lightweight trail running shoes waterproof',
  'red cotton running shirt for men',
  'leather boots red',
  'kids running shoes with light up soles',
  'running shoes cleaning guide how to wash running shoes at home',
  'mens formal shoes black leather',
  'shoes shoes shoes sale',
  'women red running jacket waterproof',
]
const STOP = new Set(['for', 'and', 'with', 'to', 'at', 'how', 'up'])
const QUERIES = ['red running shoes', 'waterproof shoes', 'running shoes', 'men leather shoes']
const MATCHES = ['All words (AND)', 'Any word (OR)']
const RANKS = ['None (document order)', 'TF-IDF', 'BM25']
const SHARDS = ['1 shard', '3 shards, each scores with its own statistics', '3 shards, scores use shared global statistics']
const K1 = 1.2
const B = 0.75
const TOP = 3

const L = {
  client: 'Client (search box)',
  api: 'Search API',
  analyzer: 'Query Analyzer',
  coord: 'Coordinator (scatter-gather)',
  shard: 'Index Shards (inverted index)',
  replica: 'Shard Replicas',
  ranker: 'Ranker (BM25 and signals)',
  cache: 'Result Cache (Redis)',
  stream: 'Change Stream (Kafka)',
  indexer: 'Indexer (analyze and segment)',
  source: 'Source of Truth (SQL)',
}

const analyze = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))

type Posting = { doc: number; tf: number }
interface Stats {
  n: number // documents in this scope
  avg: number // average length in terms
  df: Map<string, number>
}

const TOKENS = DOCS.map(analyze)
const LEN = TOKENS.map((t) => t.length)

function statsFor(ids: number[]): Stats {
  const df = new Map<string, number>()
  let total = 0
  for (const d of ids) {
    total += LEN[d]
    for (const t of new Set(TOKENS[d])) df.set(t, (df.get(t) ?? 0) + 1)
  }
  return { n: ids.length, avg: total / ids.length, df }
}

function postingsFor(ids: number[]): Map<string, Posting[]> {
  const m = new Map<string, Posting[]>()
  for (const d of ids) {
    const tf = new Map<string, number>()
    for (const t of TOKENS[d]) tf.set(t, (tf.get(t) ?? 0) + 1)
    for (const [t, c] of tf) {
      if (!m.has(t)) m.set(t, [])
      m.get(t)!.push({ doc: d, tf: c })
    }
  }
  return m
}

const ALL = DOCS.map((_, i) => i)
const GLOBAL = statsFor(ALL)

function score(rank: string, tf: number, term: string, doc: number, s: Stats) {
  const n = s.df.get(term) ?? 0
  if (rank === RANKS[1]) return tf * Math.log(1 + s.n / n)
  const idf = Math.log(1 + (s.n - n + 0.5) / (n + 0.5))
  return (idf * (tf * (K1 + 1))) / (tf + K1 * (1 - B + (B * LEN[doc]) / s.avg))
}

interface Hit { doc: number; score: number }

function search(ids: number[], terms: string[], match: string, rank: string, stats: Stats): Hit[] {
  const post = postingsFor(ids)
  const lists = terms.map((t) => post.get(t) ?? [])
  const cand = new Map<number, number>() // doc -> number of query words it has
  for (const l of lists) for (const p of l) cand.set(p.doc, (cand.get(p.doc) ?? 0) + 1)
  const hits: Hit[] = []
  for (const [doc, have] of cand) {
    if (match === MATCHES[0] && have < terms.length) continue
    let sc = 0
    if (rank !== RANKS[0]) terms.forEach((t, i) => { const p = lists[i].find((x) => x.doc === doc); if (p) sc += score(rank, p.tf, t, doc, stats) })
    hits.push({ doc, score: sc })
  }
  hits.sort((a, b) => (rank === RANKS[0] ? a.doc - b.doc : b.score - a.score || a.doc - b.doc))
  return hits
}

const f2 = (x: number) => x.toFixed(2)
const title = (d: number) => `#${d + 1} "${DOCS[d]}"`
const hitLine = (h: Hit, rank: string) => `${title(h.doc)}${rank === RANKS[0] ? '' : '  score ' + f2(h.score)}`

const simulator: Simulator = {
  fields: [
    { id: 'query', label: 'Search for', options: QUERIES },
    { id: 'match', label: 'A document must contain', options: MATCHES },
    { id: 'rank', label: 'Ranking', options: RANKS },
    { id: 'shards', label: 'Index layout', options: SHARDS },
  ],
  defaults: { query: QUERIES[0], match: MATCHES[1], rank: RANKS[2], shards: SHARDS[1] },
  run(values) {
    const query = QUERIES.includes(values.query) ? values.query : QUERIES[0]
    const match = MATCHES.includes(values.match) ? values.match : MATCHES[0]
    const rank = RANKS.includes(values.rank) ? values.rank : RANKS[2]
    const layout = SHARDS.includes(values.shards) ? values.shards : SHARDS[0]
    const terms = analyze(query)
    const sharded = layout !== SHARDS[0]
    const groups = sharded ? [0, 1, 2].map((s) => ALL.filter((d) => d % 3 === s)) : [ALL]
    const globalStats = layout === SHARDS[2] || !sharded

    // The answer a single big index would give: the yardstick for the sharded layouts.
    const truth = search(ALL, terms, match, rank, GLOBAL)
    const post = postingsFor(ALL)
    const steps: Trace['steps'] = []

    steps.push({
      text: `The Client sends "${query}" to the Search API. The Query Analyzer runs the same steps the Indexer ran on every document: lowercase, split into words, drop stop words and strip a plural "s". The result is ${terms.length} terms: ${terms.join(', ')}. Matching only works when both sides analyse text the same way.`,
      nodes: [L.client, L.api, L.analyzer],
      data: `GET /search?q=${encodeURIComponent(query)}\nanalyzed → [${terms.map((t) => `"${t}"`).join(', ')}]\nmatch: ${match}   ranking: ${rank}`,
    })

    steps.push({
      text: `Each term is looked up in the inverted index: a map from a term to its posting list, the documents that contain it and how often. A lookup costs the same however many documents exist. Here the index covers ${DOCS.length} documents; ${terms.map((t) => `"${t}" is in ${post.get(t)?.length ?? 0}`).join(', ')}.`,
      nodes: [L.analyzer, L.shard],
      data: terms.map((t) => `${t} → ${(post.get(t) ?? []).map((p) => `doc ${p.doc + 1}×${p.tf}`).join(', ') || '(no documents)'}`).join('\n'),
    })

    steps.push({
      text: sharded
        ? `The index is split into 3 shards: document number mod 3 decides the shard. The Coordinator sends the query to one copy of every shard (the primary or a Shard Replica), in parallel. Each shard finds its own matches from its own small inverted index. Shard 0 holds docs ${groups[0].map((d) => d + 1).join(', ')}.`
        : `With one shard, the Coordinator sends the query to a single copy of the index (the primary or a Shard Replica). It finds all matches itself. This is simple, but one machine must hold the whole index and answer every query.`,
      nodes: [L.api, L.coord, L.shard, L.replica],
      data: groups.map((g, i) => `shard ${i}: ${g.length} docs, ${search(g, terms, match, RANKS[0], GLOBAL).length} match`).join('\n'),
    })

    const perShard = groups.map((g) => {
      const st = globalStats ? GLOBAL : statsFor(g)
      return { g, st, hits: search(g, terms, match, rank, st) }
    })
    steps.push({
      text: match === MATCHES[0]
        ? `AND means a document needs every term, so each shard intersects the posting lists: it keeps only documents that appear in all of them. Walking sorted lists in step makes this fast.`
        : `OR means any term is enough, so each shard unions the posting lists. A document that matches more terms will usually score higher when ranked.`,
      nodes: [L.shard],
      data: perShard.map((p, i) => `shard ${i} matches: ${p.hits.map((h) => h.doc + 1).sort((a, b) => a - b).join(', ') || 'none'}`).join('\n'),
    })

    const scoreText =
      rank === RANKS[0]
        ? 'No ranking is applied, so results come back in document order. Document 11, "shoes shoes shoes sale", is as good as any other.'
        : rank === RANKS[1]
          ? 'TF-IDF multiplies how often a term appears in the document (tf) by how rare the term is across all documents (idf). It likes repetition: a document that says "shoes" three times beats one that is a better match.'
          : `BM25 also rewards rare terms, but a term's gain flattens as it repeats (k1 = ${K1}) and long documents are penalised a little (b = ${B}). Repeating "shoes" stops helping quickly.`
    const stText = rank === RANKS[0] ? '' : globalStats
      ? ` Every shard uses the same statistics: ${GLOBAL.n} documents, average length ${f2(GLOBAL.avg)} terms.`
      : ` Each shard uses only its own statistics, for example shard 0 sees ${perShard[0].st.n} documents and average length ${f2(perShard[0].st.avg)}, so a term's rarity depends on which shard it is in.`
    steps.push({
      text: `${scoreText}${stText}`,
      nodes: [L.shard, L.ranker],
      data: perShard.map((p, i) => `shard ${i} top ${TOP}:\n  ${p.hits.slice(0, TOP).map((h) => hitLine(h, rank)).join('\n  ') || 'none'}`).join('\n'),
    })

    const merged = perShard.flatMap((p) => p.hits.slice(0, TOP)).sort((a, b) => (rank === RANKS[0] ? a.doc - b.doc : b.score - a.score || a.doc - b.doc)).slice(0, TOP)
    const same = merged.map((h) => h.doc).join() === truth.slice(0, TOP).map((h) => h.doc).join()
    steps.push({
      text: sharded
        ? `Each shard returns only its own top ${TOP}. The Coordinator merges the lists and keeps the best ${TOP}, so it never moves the whole match list. ${rank === RANKS[0] ? 'Order here is by document number, so shards agree.' : same ? `The merged top ${TOP} is the same as a single big index would give.` : `The merged top ${TOP} differs from a single big index: scores from different shards were computed with different statistics, so they cannot be compared fairly.`}`
        : `With one shard there is nothing to merge: the shard's top ${TOP} is the answer. A sharded index would merge the best ${TOP} from each shard.`,
      nodes: [L.coord, L.ranker],
      data: `merged top ${TOP}:\n  ${merged.map((h) => hitLine(h, rank)).join('\n  ') || 'no results'}\nsingle big index would give:\n  ${truth.slice(0, TOP).map((h) => hitLine(h, rank)).join('\n  ') || 'no results'}\nsame answer: ${same ? 'yes' : 'NO'}`,
    })

    steps.push({
      text: `The Coordinator fetches the stored fields of the ${merged.length} winners and the Search API answers the Client. The list is also saved in the Result Cache (Redis) for a short time, because many people type the same query. New or changed documents reach the index later: the Source of Truth (SQL) writes a change to the Change Stream (Kafka), and the Indexer analyzes it and adds it to a new segment, usually visible after about 1 second.`,
      nodes: [L.coord, L.cache, L.api, L.client, L.source, L.stream, L.indexer],
      data: `SETEX search:${query.replace(/ /g, '+')}:${match.startsWith('All') ? 'and' : 'or'} 60 '${merged.map((h) => h.doc + 1).join(',')}'\n→ ${merged.map((h) => DOCS[h.doc]).join('\n→ ') || 'no results'}`,
    })

    return {
      input: `"${query}" · ${match.split(' (')[0]} · ${rank.split(' (')[0]} · ${sharded ? '3 shards' : '1 shard'}${sharded && layout === SHARDS[2] ? ' + global stats' : ''}`,
      steps,
    }
  },
}

export const searchEngine: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'search-engine',
  title: 'Search Engine: Inverted Index and Sharded Search',
  blurb: 'How full-text search finds and ranks documents in milliseconds: the inverted index, BM25, shards and scatter-gather',
  guides: ['how-do-search-engines-work', 'scale-distributed-searching', 'how-do-we-learn-elasticsearch'],
  takeaways: [
    'An inverted index maps each word to the documents that contain it, so a search reads a few lists instead of scanning every document.',
    'Index and query must use the same analyzer (lowercase, split, stop words, stemming), or words will not match.',
    'Rank with BM25, not raw counts: rare words count more, and repeating a word stops helping quickly.',
    'Split the index into shards and use scatter-gather: every shard returns its own top K and the coordinator merges them.',
    'Scores from shards are only comparable if they use the same statistics; otherwise share them or accept the error.',
    'Search is a copy of your data, not the source of truth: feed it from a change stream and expect about a second of delay.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'query', label: 'Query path (milliseconds)' },
      { id: 'index', label: 'Index' },
      { id: 'write', label: 'Indexing path (seconds)' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: L.api, shape: 'rectangle', color: 'violet', group: 'query' },
      { id: 'cache', label: L.cache, shape: 'rectangle', color: 'red', group: 'query' },
      { id: 'analyzer', label: L.analyzer, shape: 'rectangle', color: 'violet', group: 'query' },
      { id: 'coord', label: L.coord, shape: 'rectangle', color: 'violet', group: 'query' },
      { id: 'ranker', label: L.ranker, shape: 'rectangle', color: 'orange', group: 'query' },
      { id: 'shard', label: L.shard, shape: 'rectangle', color: 'green', group: 'index' },
      { id: 'replica', label: L.replica, shape: 'rectangle', color: 'green', group: 'index' },
      { id: 'source', label: L.source, shape: 'rectangle', color: 'green', group: 'write' },
      { id: 'stream', label: L.stream, shape: 'rectangle', color: 'yellow', group: 'write' },
      { id: 'indexer', label: L.indexer, shape: 'rectangle', color: 'orange', group: 'write' },
    ],
    edges: [
      { from: 'client', to: 'api', label: 'GET /search?q=', dashed: false },
      { from: 'api', to: 'cache', label: 'same query?', dashed: false },
      { from: 'api', to: 'analyzer', label: 'raw text', dashed: false },
      { from: 'analyzer', to: 'coord', label: 'terms', dashed: false },
      { from: 'coord', to: 'shard', label: 'scatter: query every shard', dashed: false },
      { from: 'coord', to: 'replica', label: 'or any replica', dashed: true },
      { from: 'shard', to: 'ranker', label: 'matches and tf', dashed: false },
      { from: 'ranker', to: 'coord', label: 'top K per shard', dashed: false },
      { from: 'coord', to: 'api', label: 'merged top K', dashed: false },
      { from: 'api', to: 'client', label: 'results', dashed: false },
      { from: 'source', to: 'stream', label: 'row changed', dashed: false },
      { from: 'stream', to: 'indexer', label: 'change events', dashed: false },
      { from: 'indexer', to: 'shard', label: 'new segment', dashed: false },
      { from: 'shard', to: 'replica', label: 'copy segments', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'products',
        name: 'products',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'title', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'description', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'price_paise', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'updated_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(updated_at): find rows changed since the last indexing run'],
      },
      {
        id: 'index_state',
        name: 'index_state',
        columns: [
          { name: 'product_id', type: 'bigint', pk: true, fk: 'products.id', nullable: false, unique: false },
          { name: 'version', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'indexed_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(indexed_at): spot rows that fell behind'],
      },
    ],
    relations: [{ from: 'index_state', to: 'products', kind: 'one-to-one', label: 'tracks' }],
  },
  explanation: {
    title: 'Search Engine: Inverted Index and Sharded Search',
    summary:
      'Full-text search finds documents that contain the words you typed and puts the best first. The core idea is the inverted index: a map from each word to the list of documents that contain it. A query reads a few of those lists instead of scanning every document. A ranking formula such as BM25 orders the matches. To grow past one machine, the index is split into shards, and a coordinator asks every shard for its best results and merges them.',
    sections: [
      {
        heading: 'Overview',
        body: 'A shop has 200 million products. A shopper types "red running shoes". A SQL query with LIKE \'%running%\' reads every row: far too slow, and it can\'t tell a good match from a poor one.\n\nA search engine builds an inverted index ahead of time. "Inverted" because a normal index says "document → words" and this one says "word → documents". To answer a query, it looks up each word and combines the lists.\n\nThe simulator builds a real one over 12 product titles. Try "red running shoes" with OR on 1 shard. With BM25, document 1 ("red running shoes for men lightweight running shoes") scores 1.96 and wins, then documents 6 and 12 with 1.42 each. Switch to TF-IDF and the keyword-stuffed "shoes shoes shoes sale" (document 11) jumps into third place with 2.75, because it repeats "shoes" three times. Then try "waterproof shoes" on 3 shards that each use their own statistics: the best match, document 5, scores 1.25 instead of 1.75 and is beaten by document 12. With shared global statistics the answer matches the single big index again.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Return the best matches for a few words, best first.\n- Handle typos, plurals and word forms (shoe, shoes).\n- Support filters (price, brand) and sorting next to the text match.\n- Show new and changed items soon after they change.\n\nHow well it must do it:\n- 95% of searches answered in under 200 ms.\n- Keep working when a machine dies.\n- Grow by adding machines.\n- Search may be a little behind the database (seconds), but never lose a change.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Documents: 200 million products, about 2 KB of text each = 400 GB of raw text.\n- Postings: about 150 different terms per document × 200 million = 30 billion postings. A posting (document id plus frequency) compresses to about 2 bytes with delta and variable-length encoding, so about 60 GB of posting lists. (The 150 and the 2 are assumptions to adjust with real data.)\n- Index total: 400 GB of stored fields + 60 GB of postings = about 460 GB.\n- Shards: aim for about 30 GB each, so 460 ÷ 30 = 15.3, round up to 16 shards.\n- Copies: 1 primary + 2 replicas = 3 copies, so 16 × 3 = 48 shard copies.\n- Traffic: 50 million searches a day ÷ 86,400 s = about 579 a second; a peak of 3× is about 1,736 a second.\n- Fan-out: each search touches all 16 shards, so 1,736 × 16 = about 27,800 shard queries a second at peak, spread over 48 copies = about 579 each.\n- Latency: a shard answers in about 20 ms; the slowest of 16 sets the pace, so the coordinator waits for the slowest one (the tail).',
      },
      {
        heading: 'Step by step',
        body: '1. The Client (search box) sends the words to the Search API, which first checks the Result Cache (Redis) for the same query.\n2. On a miss, the Query Analyzer lowercases, splits and stems the words with the same rules the index used.\n3. The Coordinator (scatter-gather) sends the terms to one copy of every shard: an Index Shards (inverted index) primary or a Shard Replicas copy.\n4. Each shard looks up the terms in its inverted index and intersects (AND) or unions (OR) the posting lists.\n5. The Ranker (BM25 and signals) scores each match and the shard keeps its best K.\n6. The Coordinator merges the shards\' lists into one global top K and fetches the stored fields.\n7. The Search API returns the results to the Client and saves them in the Result Cache (Redis) for a minute.\n8. Separately, the Source of Truth (SQL) publishes each change to the Change Stream (Kafka); the Indexer (analyze and segment) analyzes it and writes a new segment into the shard, which copies it to its replicas.',
      },
      {
        heading: 'Components',
        body: '- Client (search box): sends the query and shows results.\n- Search API: validates the request, checks the cache and returns the final list.\n- Result Cache (Redis): keeps results of popular queries for about a minute.\n- Query Analyzer: turns raw text into terms using the same rules as indexing.\n- Coordinator (scatter-gather): sends the query to every shard in parallel and merges the answers.\n- Ranker (BM25 and signals): scores matches with BM25 and extra signals such as popularity or freshness.\n- Index Shards (inverted index): each holds a slice of the documents and its own inverted index.\n- Shard Replicas: extra copies of each shard that share read load and take over if a primary fails.\n- Source of Truth (SQL): the real data; search is only a copy.\n- Change Stream (Kafka): carries every change so the index can catch up and replay.\n- Indexer (analyze and segment): analyzes changed documents and writes them as small immutable segments.',
      },
      {
        heading: 'Key decisions',
        body: '- Split by document, not by term. Each shard indexes whole documents, so one shard can answer for its documents alone. Splitting by term means one query needs long lists moved between machines.\n- Pick the analyzer carefully. Stemming finds "shoes" for "shoe" but "organization" and "organ" can clash. Use the same analyzer at index and query time.\n- BM25 over raw TF-IDF. In the simulator, for "red running shoes" with OR, TF-IDF puts the stuffed title "shoes shoes shoes sale" third (score 2.75); BM25 leaves it out of the top 3, because repeated words stop helping.\n- Keep scores comparable. Shard-local statistics give different idf values for the same word. Either gather global statistics first (an extra round trip) or accept small ranking differences when shards are big and evenly filled.\n- Immutable segments. New documents go into small new segments, merged in the background. Deletes are marks, removed at merge. This gives about 1 second of freshness without locking readers.\n- Cache whole results for popular queries, but keep the time short, as new documents should show up.',
      },
      {
        heading: 'Scaling and failure',
        body: '- More documents: add shards. The shard count is fixed when the index is made, so plan ahead or re-index into a new index and switch an alias.\n- More traffic: add replicas. They answer reads, and each replica adds read capacity.\n- A shard copy dies: the coordinator uses another copy; a new replica is rebuilt from the primary.\n- A slow shard: send the query to two copies and use the first answer, or return partial results with a flag after a time limit.\n- Deep paging: page 1,000 needs every shard to return its first 10,000 hits. Use search-after cursors instead.\n- Hot terms: a very common word has a huge posting list. Stop words are dropped and skip lists let intersections jump ahead.\n- Reindexing: replay the Change Stream or the database into a new index, then switch an alias.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why not use LIKE or a normal B-tree index?\n- How does an AND query use sorted posting lists?\n- Why does BM25 beat TF-IDF?\n- How do you keep search in sync with the database?\n- How do you pick the number of shards, and what if you pick wrong?\n- What breaks when shards score with different statistics?\n- How do you support typos or "did you mean"?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Build an inverted index and answer an AND query',
        language: 'javascript',
        source: `const STOP = new Set(['for', 'and', 'with', 'to'])
// Same rules for documents and queries: lowercase, split, drop stop words, strip plural s.
const analyze = (text) =>
  text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))

// term -> [{ doc, tf }]  (doc ids are added in order, so each list stays sorted)
function buildIndex(docs) {
  const index = new Map()
  docs.forEach((text, doc) => {
    const tf = new Map()
    for (const t of analyze(text)) tf.set(t, (tf.get(t) ?? 0) + 1)
    for (const [t, c] of tf) index.set(t, [...(index.get(t) ?? []), { doc, tf: c }])
  })
  return index
}

// AND: walk two sorted lists side by side, keep ids present in both.
function intersect(a, b) {
  const out = []
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i].doc === b[j].doc) out.push(a[i++].doc), j++
    else if (a[i].doc < b[j].doc) i++
    else j++
  }
  return out
}`,
        versions: [
          {
            language: 'python',
            source: `import re
from collections import defaultdict

STOP = {"for", "and", "with", "to"}

def analyze(text):
    words = [w for w in re.split(r"[^a-z0-9]+", text.lower()) if w and w not in STOP]
    return [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in words]

def build_index(docs):
    index = defaultdict(list)  # term -> [(doc, tf)]
    for doc, text in enumerate(docs):
        tf = defaultdict(int)
        for t in analyze(text):
            tf[t] += 1
        for t, c in tf.items():
            index[t].append((doc, c))
    return index

def intersect(a, b):
    out, i, j = [], 0, 0
    while i < len(a) and j < len(b):
        if a[i][0] == b[j][0]:
            out.append(a[i][0]); i += 1; j += 1
        elif a[i][0] < b[j][0]:
            i += 1
        else:
            j += 1
    return out`,
          },
        ],
      },
      {
        title: 'BM25 score for one term',
        language: 'javascript',
        source: `// n = documents containing the term, N = all documents, len = this document's length in terms.
// k1 limits how much repeats help; b controls how much a long document is penalised.
function bm25(tf, n, N, len, avgLen, k1 = 1.2, b = 0.75) {
  const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)) // rare word -> bigger
  return (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * len) / avgLen))
}

// Example: "running" in 7 of 12 documents, used 2 times in a 7-term document, average length 5.5.
console.log(bm25(2, 7, 12, 7, 5.5).toFixed(2))`,
      },
      {
        title: 'Scatter-gather: merge the best K from each shard',
        language: 'javascript',
        source: `// Each shard returns its own top K, already sorted by score. We need only K winners overall.
async function search(shards, terms, K = 10) {
  const answers = await Promise.all(
    shards.map((s) => s.topK(terms, K).catch(() => null)), // one failed shard must not fail the search
  )
  const ok = answers.filter(Boolean)
  const merged = ok.flat().sort((a, b) => b.score - a.score).slice(0, K)
  return { hits: merged, partial: ok.length < shards.length } // tell the caller if a shard was missing
}`,
      },
    ],
    related: ['Search Autocomplete', 'Web Crawler', 'Database Sharding', 'Kafka', 'Distributed Cache'],
  },
  simulator,
}
