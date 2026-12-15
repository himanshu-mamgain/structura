import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator models one post that receives `rate` likes a second.
// A database row can take one update at a time and each update holds the row's lock for about
// 2 ms, so one row tops out at 1 / 0.002 = 500 updates a second. A Redis node does about 100k
// simple commands a second. Sharded writes pick a shard with a seeded random generator, so the
// spread (and the busiest shard) is real, not a formula. The view counter is a real
// HyperLogLog: 2^14 registers, a 32-bit hash, linear counting for small counts.

const ROW_CAP = 500
const REDIS_CAP = 100_000
const CRASH_AT = 47.5
const P = 14
const M = 1 << P

const RATES = ['200 likes a second (a normal post)', '5,000 likes a second (a popular post)', '50,000 likes a second (a viral post)']
const RATE_OF = [200, 5000, 50000]
const STRATEGIES = ['One row: UPDATE count = count + 1', 'Sharded counter rows (random shard)', 'Redis buffer, flushed to the database']
const SHARDS = ['10', '100', '1000']
const FLUSHES = ['1 s', '5 s', '30 s']
const CRASHES = ['No crash', 'Redis dies at 47.5 s']

const L = {
  client: 'Client (taps like, opens post)',
  api: 'Like and Count API',
  likes: 'Likes Table (one row per user and post)',
  buffer: 'Counter Buffer (Redis INCR)',
  flusher: 'Flusher (every few seconds)',
  shards: 'Counter Shards (N rows per post)',
  cache: 'Count Cache (1 s)',
  hll: 'View Counter (HyperLogLog)',
  recon: 'Reconciler (nightly recount)',
}

function mix32(x: number): number {
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  return (x ^ (x >>> 16)) >>> 0
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// HyperLogLog: the first P bits of the hash pick a register; the register keeps the longest
// run of leading zeros (plus 1) seen in the other 32 − P bits.
function hyperLogLog(n: number): { estimate: number; empty: number } {
  const reg = new Uint8Array(M)
  for (let v = 1; v <= n; v++) {
    const h = mix32(v * 2654435761)
    const idx = h >>> (32 - P)
    const rest = (h << P) >>> 0
    const rank = rest === 0 ? 32 - P + 1 : Math.clz32(rest) + 1
    if (rank > reg[idx]) reg[idx] = rank
  }
  let sum = 0
  let empty = 0
  for (let i = 0; i < M; i++) {
    sum += Math.pow(2, -reg[i])
    if (reg[i] === 0) empty++
  }
  const alpha = 0.7213 / (1 + 1.079 / M)
  let e = (alpha * M * M) / sum
  if (e <= 2.5 * M && empty > 0) e = M * Math.log(M / empty)
  return { estimate: Math.round(e), empty }
}

const fmt = (n: number) => n.toLocaleString('en-US')

const simulator: Simulator = {
  fields: [
    { id: 'rate', label: 'Likes on one post', options: RATES },
    { id: 'strategy', label: 'How the count is kept', options: STRATEGIES },
    { id: 'shards', label: 'Shards (sharded rows only)', options: SHARDS },
    { id: 'flush', label: 'Flush every (Redis buffer only)', options: FLUSHES },
    { id: 'crash', label: 'Failure', options: CRASHES },
  ],
  defaults: { rate: RATES[2], strategy: STRATEGIES[1], shards: '100', flush: '5 s', crash: CRASHES[0] },
  run(values) {
    const ri = RATES.includes(values.rate) ? RATES.indexOf(values.rate) : 2
    const rate = RATE_OF[ri]
    const strategy = STRATEGIES.includes(values.strategy) ? values.strategy : STRATEGIES[1]
    const S = SHARDS.includes(values.shards) ? Number(values.shards) : 100
    const flushLabel = FLUSHES.includes(values.flush) ? values.flush : '5 s'
    const T = Number(flushLabel.split(' ')[0])
    const crash = values.crash === CRASHES[1]
    const single = strategy === STRATEGIES[0]
    const sharded = strategy === STRATEGIES[1]
    const buffered = strategy === STRATEGIES[2]
    const postId = 'p_9001'
    const steps: Trace['steps'] = []

    steps.push({
      text: `A Client taps like. The Like and Count API first inserts a row into the Likes Table, keyed by (post, user). The key makes a second like from the same user a no-op, so the count can never be pushed up by double taps or retries. This table is the truth: the counter is only a fast copy of how many rows it holds.`,
      nodes: [L.client, L.api, L.likes],
      data: `POST /posts/${postId}/like  (user u_48213)\nINSERT INTO likes (post_id, user_id) VALUES ('${postId}', 'u_48213')\n  ON CONFLICT DO NOTHING;   -- 1 row inserted → count it\n(a second tap: 0 rows inserted → do not count)\n${fmt(rate)} new likes a second arrive for this post`,
    })

    // The write path.
    const load = new Array<number>(sharded ? S : 1).fill(0)
    if (sharded) {
      const r = rng(11)
      for (let i = 0; i < rate; i++) load[Math.floor(r() * S)]++
    } else load[0] = rate
    const maxLoad = Math.max(...load)
    const minLoad = Math.min(...load)
    const over = load.filter((x) => x > ROW_CAP).length
    let failedPerSec = 0

    if (single) {
      failedPerSec = Math.max(0, rate - ROW_CAP)
      const wait10 = failedPerSec > 0 ? (failedPerSec * 10) / ROW_CAP : 0
      steps.push({
        text: `Every like runs UPDATE ... SET count = count + 1 on the same row. The database lets one update touch a row at a time, and each holds the lock about 2 ms, so the row can take 1 ÷ 0.002 s = ${fmt(ROW_CAP)} updates a second, however big the server is. ${rate <= ROW_CAP ? `${fmt(rate)} a second is ${Math.round((rate / ROW_CAP) * 100)}% of that, so it works.` : `${fmt(rate)} a second is ${(rate / ROW_CAP).toFixed(0)}× that. Each second ${fmt(failedPerSec)} more updates arrive than the row can finish, so the queue grows and, 10 seconds in, a new like waits ${wait10.toFixed(0)} s. The API gives up after 1 s, so about ${Math.round((failedPerSec / rate) * 100)}% of counter updates fail.`}`,
        nodes: [L.api, L.shards],
        data: `UPDATE posts SET like_count = like_count + 1 WHERE id = '${postId}';\nrow capacity: 1 ÷ 2 ms = ${fmt(ROW_CAP)} updates/s\narriving: ${fmt(rate)}/s → ${rate <= ROW_CAP ? 'fits' : `${fmt(failedPerSec)}/s too many; wait after 10 s = ${wait10.toFixed(0)} s`}`,
      })
    } else if (sharded) {
      steps.push({
        text: `Instead of one row, the post has ${fmt(S)} counter rows. Each like picks one at random and adds 1 to it, so ${fmt(rate)} a second spread out to about ${fmt(rate / S)} a second per row (${fmt(rate)} ÷ ${fmt(S)}). Random is not even, though: in this run the busiest shard took ${fmt(maxLoad)} and the quietest ${fmt(minLoad)}. A row can finish ${fmt(ROW_CAP)} a second, so ${over === 0 ? 'every shard keeps up' : `${over} shard${over > 1 ? 's' : ''} fell behind, which still delays some likes`}.`,
        nodes: [L.api, L.shards],
        data: `shard = random(0..${S - 1})\nUPDATE post_counters SET n = n + 1 WHERE post_id = '${postId}' AND shard = 17;\nmean ${fmt(Math.round(rate / S))}/s · busiest ${fmt(maxLoad)}/s · quietest ${fmt(minLoad)}/s · limit ${fmt(ROW_CAP)}/s\ntotal capacity ${fmt(S)} × ${fmt(ROW_CAP)} = ${fmt(S * ROW_CAP)}/s vs ${fmt(rate)}/s arriving${over ? `\nshards over the limit: ${over}` : ''}`,
      })
      failedPerSec = load.reduce((a, x) => a + Math.max(0, x - ROW_CAP), 0)
    } else {
      steps.push({
        text: `The API does not touch the database for the counter. It runs INCR on a Redis key, which adds 1 in memory in well under a millisecond. One Redis node takes about ${fmt(REDIS_CAP)} such commands a second, so ${fmt(rate)} a second uses ${((rate / REDIS_CAP) * 100).toFixed(1)}% of it. The like is already safe in the Likes Table, so the key only holds the likes not yet written to the counter row.`,
        nodes: [L.api, L.buffer],
        data: `INCR delta:${postId}  → ${fmt(Math.round(rate * 0.5))}\nlimit ≈ ${fmt(REDIS_CAP)} commands/s · arriving ${fmt(rate)}/s (${((rate / REDIS_CAP) * 100).toFixed(1)}%)`,
      })
      steps.push({
        text: `Every ${T} s the Flusher takes the key's value and resets it (GETDEL), then adds the whole amount to the counter row in one update. That is 1 database write every ${T} s instead of ${fmt(rate)} a second: ${T === 1 ? '1 write' : (1 / T).toFixed(2) + ' writes'} a second against a limit of ${fmt(ROW_CAP)}. Each flush carries about ${fmt(rate * T)} likes (${fmt(rate)} × ${T}). The price is lag: the row is up to ${T} s behind.`,
        nodes: [L.buffer, L.flusher, L.shards],
        data: `delta = GETDEL delta:${postId}   -- e.g. ${fmt(rate * T)}\nUPDATE posts SET like_count = like_count + ${rate * T} WHERE id = '${postId}';\ndatabase writes: 1 every ${T} s (was ${fmt(rate)}/s)`,
      })
    }

    // Reading.
    const readRows = sharded ? S : 1
    steps.push({
      text: `A Client opens the post and asks for its count. The Count Cache keeps the answer for 1 second, so however many people look, the database is asked at most once a second. On a miss, ${sharded ? `the API adds up all ${fmt(S)} shard rows (SUM) – that is the price of sharding: a read costs ${fmt(S)} row reads, not 1` : single ? 'the API reads the one row' : `the API reads the counter row and adds the pending Redis value, so the number is current to the second even though the row lags by up to ${T} s`}. ${rate >= 5000 ? `At ${fmt(rate)} likes a second the shown count grows by about ${fmt(rate)} between refreshes: nobody can tell it is 1 s old.` : ''}`,
      nodes: [L.client, L.api, L.cache, L.shards],
      data: `GET /posts/${postId}/likes\ncache hit → return (up to 1 s old)\ncache miss → ${sharded ? `SELECT SUM(n) FROM post_counters WHERE post_id = '${postId}'  -- ${fmt(readRows)} rows` : `SELECT like_count FROM posts WHERE id = '${postId}'${buffered ? ' + GET delta' : ''}`}\ndatabase reads at most 1 per second per post, whatever the traffic`,
    })

    // Failure.
    const total = rate * CRASH_AT
    if (crash && buffered) {
      const lastFlush = Math.floor(CRASH_AT / T) * T
      const lost = Math.round((CRASH_AT - lastFlush) * rate)
      steps.push({
        text: `Redis dies at ${CRASH_AT} s, with no copy of its memory. The last flush was at ${lastFlush} s, so the likes from the last ${(CRASH_AT - lastFlush).toFixed(1)} s were only in Redis and are gone: ${fmt(lost)} of ${fmt(total)} (${((lost / total) * 100).toFixed(2)}%). The Likes Table still has every one of them, because it was written first.`,
        nodes: [L.buffer, L.flusher, L.shards],
        data: `crash at ${CRASH_AT} s · last flush at ${lastFlush} s\nlost = (${CRASH_AT} − ${lastFlush}) × ${fmt(rate)} = ${fmt(lost)} counts\ncounter row: ${fmt(total - lost)}   likes table: ${fmt(total)}`,
      })
    } else if (crash) {
      steps.push({
        text: `Redis dies at ${CRASH_AT} s. This design does not use it for the count, so nothing is lost: every like was added to a database row before the Client heard OK. Only the 1-second Count Cache goes cold, and the next reads hit the database.`,
        nodes: [L.cache, L.shards],
        data: `crash at ${CRASH_AT} s → counts lost: 0\nthe cache refills from the database in 1 s`,
      })
    }

    // Views.
    const viewers = rate * 20
    const hll = hyperLogLog(viewers)
    const err = ((hll.estimate - viewers) / viewers) * 100
    steps.push({
      text: `"How many different people viewed it?" cannot be a plain counter: the same person opening the post twice must count once. An exact answer needs to remember every viewer: ${fmt(viewers)} × 8 bytes = ${fmt(viewers * 8)} bytes. A HyperLogLog does it in 12 KB. It hashes each viewer, uses ${P} bits to pick one of ${fmt(M)} registers, and each register remembers only the longest run of leading zeros it saw. Many leading zeros are rare, so the longest run says roughly how many different viewers there were. Its typical error is 1.04 ÷ √${fmt(M)} = 0.81%.`,
      nodes: [L.api, L.hll],
      data: `PFADD views:${postId} u_48213 u_77120 …  (${fmt(viewers)} viewers, some twice)\nPFCOUNT views:${postId} → ${fmt(hll.estimate)}\ntrue distinct: ${fmt(viewers)} · error ${err >= 0 ? '+' : ''}${err.toFixed(2)}%\nmemory: 12,288 bytes vs ${fmt(viewers * 8)} bytes exact (${fmt(Math.round((viewers * 8) / 12288))}× smaller)`,
    })

    // Reconcile.
    const drift = crash && buffered ? Math.round((CRASH_AT - Math.floor(CRASH_AT / T) * T) * rate) : Math.round(failedPerSec * CRASH_AT)
    steps.push({
      text: `Every night the Reconciler recounts the Likes Table and compares it with the counter. ${drift === 0 ? 'This run: they match, so there is nothing to repair.' : `This run: the counter is ${fmt(drift)} too low, so it overwrites the counter with the real count. Counters are fast and slightly wrong; the table is slow and right; the Reconciler lets you have both.`}`,
      nodes: [L.recon, L.likes, L.shards],
      data: `SELECT count(*) FROM likes WHERE post_id = '${postId}'  → ${fmt(total)}\ncounter says ${fmt(total - drift)}  →  drift ${fmt(drift)}${drift ? '\nUPDATE posts SET like_count = <real count>;  -- repaired' : ''}`,
    })

    return {
      input: `${shortNumber(rate)} likes/s · ${single ? 'one row' : sharded ? `${fmt(S)} shards` : `Redis, flush ${T} s`}${crash ? ' · Redis dies' : ''}`,
      steps,
    }
  },
}

export const distributedCounter: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'distributed-counter',
  title: 'Distributed Counter: Likes and Views at Scale',
  blurb: 'Count likes on a viral post without melting one database row: sharded counters, a Redis buffer, HyperLogLog for unique views',
  guides: ['db-bloom-filter', 'primer-design-the-twitter-timeline-and-search-or-facebook-feed-and-search'],
  takeaways: [
    'One database row can take about 500 updates a second (each holds a 2 ms lock), so a viral post breaks the plain count = count + 1.',
    'A sharded counter splits one count into N rows: writes go to a random row, a read adds all N up, and capacity is N × 500 a second.',
    'A Redis buffer turns thousands of increments into one database write every few seconds, at the price of losing that window if Redis dies.',
    'Keep one row per (post, user) in a table with a unique key: it stops double likes and is the truth the counter is checked against.',
    'Unique views need a HyperLogLog: 12 KB and about 0.8% error instead of remembering every viewer.',
    'Cache the shown number for a second and recount from the table at night: nobody needs the live count to be exact.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'write', label: 'Write path' },
      { id: 'read', label: 'Read path' },
      { id: 'truth', label: 'Truth and repair' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: L.api, shape: 'rectangle', color: 'violet', group: 'write' },
      { id: 'buffer', label: L.buffer, shape: 'rectangle', color: 'red', group: 'write' },
      { id: 'flusher', label: L.flusher, shape: 'rectangle', color: 'orange', group: 'write' },
      { id: 'shards', label: L.shards, shape: 'rectangle', color: 'green', group: 'write' },
      { id: 'hll', label: L.hll, shape: 'rectangle', color: 'red', group: 'write' },
      { id: 'cache', label: L.cache, shape: 'rectangle', color: 'red', group: 'read' },
      { id: 'likes', label: L.likes, shape: 'rectangle', color: 'green', group: 'truth' },
      { id: 'recon', label: L.recon, shape: 'rectangle', color: 'orange', group: 'truth' },
    ],
    edges: [
      { from: 'client', to: 'api', label: 'POST like, GET count', dashed: false },
      { from: 'api', to: 'likes', label: 'INSERT (post, user)', dashed: false },
      { from: 'api', to: 'buffer', label: 'INCR delta', dashed: false },
      { from: 'api', to: 'shards', label: '+1 on a random shard', dashed: false },
      { from: 'buffer', to: 'flusher', label: 'GETDEL every T s', dashed: false },
      { from: 'flusher', to: 'shards', label: '+delta', dashed: false },
      { from: 'api', to: 'hll', label: 'PFADD viewer', dashed: false },
      { from: 'api', to: 'cache', label: 'GET count', dashed: false },
      { from: 'cache', to: 'shards', label: 'SUM on a miss', dashed: true },
      { from: 'likes', to: 'recon', label: 'COUNT(*)', dashed: false },
      { from: 'recon', to: 'shards', label: 'fix drift', dashed: true },
      { from: 'cache', to: 'client', label: 'count (up to 1 s old)', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'likes',
        name: 'likes',
        columns: [
          { name: 'post_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(user_id, created_at DESC): the posts one user liked'],
      },
      {
        id: 'post_counters',
        name: 'post_counters',
        columns: [
          { name: 'post_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'shard', type: 'smallint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'n', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(post_id, shard): one row per shard, summed on read'],
      },
    ],
    relations: [],
  },
  explanation: {
    title: 'Distributed Counter: Likes and Views at Scale',
    summary:
      'A like button looks like count = count + 1. At scale that one row becomes a bottleneck: a database row takes about 500 updates a second. A distributed counter spreads the count over many rows (shards) or batches it in Redis, shows a count that is allowed to be a second old, keeps a table with one row per (post, user) as the truth, and counts unique viewers with a HyperLogLog.',
    sections: [
      {
        heading: 'Overview',
        body: 'Every post shows "1.2M likes" and "8.4M views". The first idea is one column and UPDATE posts SET like_count = like_count + 1. It works for a normal post. For a viral post, thousands of people tap at once, and all of them need the same row. The database must let them in one at a time, so they queue.\n\nIn the simulator, one row at 5,000 likes a second is 10× over its limit of 500: updates wait longer than the API timeout, and about 90% fail. Switch to 100 sharded rows at 5,000 a second and each row takes about 50 a second. Switch to the Redis buffer and the database sees 1 write every 5 seconds.\n\nThe lesson is that the count is two different things: the true set of likes (must be right, kept in a table) and the number you show (may be a second late and 0.01% off).',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Add 1 when a user likes a post, once per user, even with retries.\n- Show the like count for a post, and the number of different viewers.\n- Handle one post getting 50k likes a second.\n\nHow well it must do it:\n- Taps feel instant (under 50 ms to answer).\n- A shown count may be up to a few seconds old and slightly off.\n- A like is never lost for good: the true count can always be rebuilt.',
      },
      {
        heading: 'Capacity estimates',
        body: '- All likes: 1 billion a day ÷ 86,400 s = about 11,574 a second. At 5× for the busiest hour, about 57,870 a second, over millions of posts.\n- One viral post: 50,000 a second.\n- One database row: each update holds the row lock for about 2 ms, so 1 ÷ 0.002 = 500 updates a second.\n- Shards needed: 50,000 ÷ 500 = 100 at perfect spread. Random spread is uneven: in the simulator, 100 shards at 50,000 a second had a busiest shard of 576, over the limit. 1,000 shards had a busiest of 76 and every shard kept up.\n- Likes Table: about 64 bytes a row (two 8-byte ids, an 8-byte time, index and overhead) × 1 billion = 64 GB a day, about 23 TB a year.\n- Redis buffer: one key of about 100 bytes per active post. 1 million active posts = 100 MB.\n- Unique views: 1 million viewers × 8 bytes = 8 MB exact, against 12 KB for a HyperLogLog, 651× smaller.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client (taps like, opens post) sends the like to the Like and Count API.\n2. The Like and Count API inserts (post, user) into the Likes Table (one row per user and post). If the row already exists, it stops: the like is already counted.\n3. For a normal post, it adds 1 to a random row of the Counter Shards (N rows per post).\n4. For a hot post, it runs INCR on the Counter Buffer (Redis INCR) instead.\n5. Every few seconds the Flusher (every few seconds) takes the buffered amount and adds it to the Counter Shards (N rows per post) in one update.\n6. When the Client opens the post, the Like and Count API reads the Count Cache (1 s); on a miss it adds up the shard rows.\n7. For unique views, the API sends the viewer to the View Counter (HyperLogLog).\n8. Every night the Reconciler (nightly recount) counts the Likes Table and fixes any drift in the Counter Shards.',
      },
      {
        heading: 'Components',
        body: '- Client (taps like, opens post): sends likes and shows the count.\n- Like and Count API: checks the like is new, bumps the counter, serves counts.\n- Likes Table (one row per user and post): the truth; the unique key stops double likes.\n- Counter Buffer (Redis INCR): holds the likes not yet written to the database.\n- Flusher (every few seconds): moves the buffered amount into the counter rows in one write.\n- Counter Shards (N rows per post): the count split over N rows, so no row is hot.\n- Count Cache (1 s): holds the shown number for one second.\n- View Counter (HyperLogLog): counts different viewers in 12 KB.\n- Reconciler (nightly recount): compares counters with the table and repairs them.',
      },
      {
        heading: 'Key decisions',
        body: '- Exact or approximate. Likes should be exact in the end (the table), shown approximately. Views are often approximate by design.\n- Shards or buffer. Shards are durable (the database has every like) but need N row reads to show a count. A buffer is cheap for the database but loses the flush window if Redis dies. Many systems use both: buffer first, shards below.\n- Shard only hot posts. Start with 1 row; when a post passes about 300 updates a second, split it to 10, then 100.\n- Number of shards: choose capacity at 2× the peak so random uneven spread (576 vs a mean of 500 in the simulator) does not tip a shard over.\n- Flush interval: 1 s loses little but writes often; 30 s writes rarely but loses up to 30 s of likes on a crash (1.5 million at 50k a second).\n- Never let the counter be the truth. Keep the Likes Table and a nightly recount.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Hot post: split its counter into more shards; the Redis key can also be split (delta:p_9001:0 to :7).\n- Redis dies: you lose only what was not flushed; the Reconciler repairs it. For stricter cases, write each like to a log (Kafka) first and rebuild from it.\n- Database slow: the cache keeps showing the last count; likes can queue.\n- Retries and double taps: the unique key makes them harmless.\n- Unlike: delete the row from the Likes Table and add −1 to the counter. Do it in that order, so the count never goes below the table.\n- Bots: rate-limit per user; one account cannot like a post twice anyway.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why not count(*) on the likes table for every read?\n- How many shards, and how do you grow it?\n- What if Redis crashes between flushes?\n- How do you stop one user liking twice?\n- How do you count unique viewers cheaply?\n- Exact or approximate: what does the product need?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'A sharded counter',
        language: 'javascript',
        source: `// One logical count, N physical rows. A write picks a random row; a read adds them all up.
const SHARDS = 100

async function addLike(db, postId) {
  const shard = Math.floor(Math.random() * SHARDS)
  // Upsert: the first write to a shard creates its row.
  await db.query(
    \`INSERT INTO post_counters (post_id, shard, n) VALUES ($1, $2, 1)
     ON CONFLICT (post_id, shard) DO UPDATE SET n = post_counters.n + 1\`,
    [postId, shard]
  )
}

async function readCount(db, postId) {
  const { rows } = await db.query('SELECT COALESCE(SUM(n), 0) AS total FROM post_counters WHERE post_id = $1', [postId])
  return Number(rows[0].total)
}`,
        versions: [
          {
            language: 'java',
            source: `static final int SHARDS = 100;

void addLike(Connection db, long postId) throws SQLException {
  int shard = ThreadLocalRandom.current().nextInt(SHARDS);
  try (var st = db.prepareStatement(
      "INSERT INTO post_counters (post_id, shard, n) VALUES (?, ?, 1) " +
      "ON CONFLICT (post_id, shard) DO UPDATE SET n = post_counters.n + 1")) {
    st.setLong(1, postId); st.setInt(2, shard); st.executeUpdate();
  }
}

long readCount(Connection db, long postId) throws SQLException {
  try (var st = db.prepareStatement("SELECT COALESCE(SUM(n), 0) FROM post_counters WHERE post_id = ?")) {
    st.setLong(1, postId);
    var rs = st.executeQuery(); rs.next();
    return rs.getLong(1);
  }
}`,
          },
          {
            language: 'python',
            source: `import random

SHARDS = 100

def add_like(cur, post_id):
    shard = random.randrange(SHARDS)
    cur.execute(
        """INSERT INTO post_counters (post_id, shard, n) VALUES (%s, %s, 1)
           ON CONFLICT (post_id, shard) DO UPDATE SET n = post_counters.n + 1""",
        (post_id, shard),
    )

def read_count(cur, post_id):
    cur.execute("SELECT COALESCE(SUM(n), 0) FROM post_counters WHERE post_id = %s", (post_id,))
    return cur.fetchone()[0]`,
          },
        ],
      },
      {
        title: 'Redis buffer with a periodic flush',
        language: 'javascript',
        source: `// Like: insert the (post, user) row first, then count it in Redis only if it was new.
async function like(db, redis, postId, userId) {
  const r = await db.query(
    'INSERT INTO likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [postId, userId])
  if (r.rowCount === 1) await redis.incr('delta:' + postId)
}

// Flusher: every few seconds, move each buffered amount into the database in one write.
async function flush(db, redis, hotPostIds) {
  for (const postId of hotPostIds) {
    const delta = Number(await redis.getdel('delta:' + postId)) // read and reset in one step
    if (delta > 0) await db.query('UPDATE posts SET like_count = like_count + $2 WHERE id = $1', [postId, delta])
  }
}
setInterval(() => flush(db, redis, hotPostIds), 5000)`,
      },
      {
        title: 'Unique viewers with HyperLogLog',
        language: 'javascript',
        source: `// PFADD adds a viewer; PFCOUNT estimates how many different viewers (error about 0.81%, 12 KB per key).
await redis.pfadd('views:p_9001', userId) // the same user twice counts once
const uniqueViewers = await redis.pfcount('views:p_9001')

// Combine two posts' viewers without double counting people who saw both.
await redis.pfmerge('views:both', 'views:p_9001', 'views:p_9002')`,
      },
    ],
    related: ['Top-K Trending', 'Leaderboard', 'Bloom filter', 'Rate Limiter', 'Distributed Cache'],
  },
  simulator,
}
