import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator replays the last minute of one hot auction (a rare guitar, start
// price $100, each bid at least $5 more) from a fixed seed: 1,200 bids from 60 bidders, 25% in the
// first 55 s, 70% in the last 5 s before the 60 s close, 5% in the 4 s after it. Bidders see a price
// that is 0 to 3 bids old, so some bids are too low. Times are in milliseconds. Three ways to accept a bid are replayed on the same bids: read,
// then write 20 ms later with no check at write time; a versioned row (write only if nobody wrote
// since the read, else read again, at most 3 tries); and one writer per auction (0.2 ms a bid).

const N = 1200
const BIDDERS = 60
const STEP = 5
const START = 100
const CLOSE = 60_000
const SOFT = 10_000 // a bid in the last 10 s pushes the end to 10 s after it
const RW_GAP = 20 // ms between reading the price and writing the new one
const TRIES = 3
const OWNER_MS = 0.2
const WATCHERS = 20_000
const BATCH_MS = 250

const L = {
  client: 'Bidders and Watchers (browser and app)',
  edge: 'CDN and Edge Cache',
  api: 'Auction API',
  router: 'Bid Router (by auction id)',
  owner: 'Auction Owner (one writer per auction)',
  log: 'Bid Log (Kafka)',
  db: 'Auction DB (Postgres)',
  push: 'Update Gateway (WebSocket or SSE)',
  timer: 'Close Timer',
  pay: 'Payment Service',
  search: 'Search Index (Elasticsearch)',
  notify: 'Notification Service',
}

const STRATEGIES = [
  'Read the top bid, then write (no check at write time)',
  'Versioned row (write only if nobody wrote since)',
  'One writer per auction (bids in a line)',
]
const CLOSES = ['Fixed end time', 'Soft close: a bid in the last 10 s adds 10 s']
const PRICES = ['Plain bids: the winner pays what they typed', 'Proxy bidding: the winner pays second-highest + $5']

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Bid {
  t: number
  who: number
  amount: number
}

let stream: Bid[] | undefined
function bids(): Bid[] {
  if (!stream) {
    const r = rng(7)
    const raw = Array.from({ length: N }, () => {
      const u = r()
      return u < 0.25 ? r() * 55_000 : u < 0.95 ? 55_000 + r() * 5_000 : 60_000 + r() * 4_000
    }).sort((a, b) => a - b)
    const out: Bid[] = []
    let top = START - STEP
    const seen: number[] = []
    raw.forEach((t) => {
      const lag = Math.floor(r() * 4)
      const view = seen.length > lag ? seen[seen.length - 1 - lag] : START - STEP
      const amount = view + STEP * (1 + Math.floor(r() * 2))
      top = Math.max(top, amount)
      seen.push(top)
      out.push({ t: Math.round(t), who: 1 + Math.floor(r() * BIDDERS), amount })
    })
    stream = out
  }
  return stream
}

// A tiny binary heap, so the versioned-row replay stays fast.
class Heap {
  private a: [number, number, number, number][] = []
  get size() {
    return this.a.length
  }
  push(x: [number, number, number, number]) {
    const a = this.a
    a.push(x)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.lt(a[i], a[p])) {
        ;[a[i], a[p]] = [a[p], a[i]]
        i = p
      } else break
    }
  }
  pop() {
    const a = this.a
    const top = a[0]
    const last = a.pop()!
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const rr = l + 1
        let m = i
        if (l < a.length && this.lt(a[l], a[m])) m = l
        if (rr < a.length && this.lt(a[rr], a[m])) m = rr
        if (m === i) break
        ;[a[i], a[m]] = [a[m], a[i]]
        i = m
      }
    }
    return top
  }
  private lt(x: number[], y: number[]) {
    return x[0] < y[0] || (x[0] === y[0] && x[1] < y[1])
  }
}

const fmt = (n: number) => n.toLocaleString('en-US')
const usd = (n: number) => '$' + fmt(n)
const sec = (ms: number) => (ms / 1000).toFixed(2) + ' s'

interface Result {
  accepted: number
  tooLow: number
  late: number
  gaveUp: number
  conflicts: number
  retries: number
  backwards: number
  finalPrice: number
  winner: number
  end: number
  extensions: number
  acceptedTimes: number[]
  waitMax: number
}

function replay(kind: number, soft: boolean): Result {
  const all = bids()
  let end = CLOSE
  let extensions = 0
  const res: Result = { accepted: 0, tooLow: 0, late: 0, gaveUp: 0, conflicts: 0, retries: 0, backwards: 0, finalPrice: 0, winner: 0, end: CLOSE, extensions: 0, acceptedTimes: [], waitMax: 0 }
  let price = START - STEP
  let winner = 0
  let version = 0
  const accept = (t: number, b: Bid) => {
    if (b.amount < price) res.backwards++
    price = b.amount
    winner = b.who
    version++
    res.accepted++
    res.acceptedTimes.push(t)
    if (soft && t >= end - SOFT) {
      end = t + SOFT
      extensions++
    }
  }
  if (kind === 0) {
    const pending: { t: number; b: Bid }[] = []
    let w = 0
    for (const b of all) {
      while (w < pending.length && pending[w].t <= b.t) accept(pending[w].t, pending[w++].b)
      if (b.t >= end) res.late++
      else if (b.amount <= price) res.tooLow++
      else pending.push({ t: b.t + RW_GAP, b })
    }
    while (w < pending.length) accept(pending[w].t, pending[w++].b)
  } else if (kind === 1) {
    const heap = new Heap()
    let seq = 0
    all.forEach((b, i) => heap.push([b.t, seq++, i, 1]))
    const readAt: Record<string, { v: number }> = {}
    while (heap.size) {
      const [t, , i, phase] = heap.pop()
      const b = all[i]
      const key = String(i)
      if (phase > 0) {
        // Read the price and version; decide; schedule the write.
        if (t >= end) res.late++
        else if (b.amount <= price) res.tooLow++
        else {
          readAt[key] = { v: version }
          heap.push([t + RW_GAP, seq++, i, -phase])
        }
      } else {
        const tries = -phase
        if (t >= end) res.late++
        else if (readAt[key].v === version) accept(t, b)
        else {
          res.conflicts++
          if (tries >= TRIES) res.gaveUp++
          else {
            res.retries++
            heap.push([t, seq++, i, tries + 1])
          }
        }
      }
    }
  } else {
    let free = 0
    for (const b of all) {
      const start = Math.max(b.t, free)
      free = start + OWNER_MS
      res.waitMax = Math.max(res.waitMax, free - b.t)
      if (b.t >= end) res.late++
      else if (b.amount <= price) res.tooLow++
      else accept(b.t, b)
    }
  }
  res.finalPrice = price
  res.winner = winner
  res.end = end
  res.extensions = extensions
  return res
}

const simulator: Simulator = {
  fields: [
    { id: 'strategy', label: 'How a bid is accepted', options: STRATEGIES },
    { id: 'close', label: 'How the auction ends', options: CLOSES },
    { id: 'price', label: 'What the winner pays', options: PRICES },
  ],
  defaults: { strategy: STRATEGIES[2], close: CLOSES[1], price: PRICES[1] },
  run(values) {
    const strategy = STRATEGIES.includes(values.strategy) ? values.strategy : STRATEGIES[2]
    const close = CLOSES.includes(values.close) ? values.close : CLOSES[1]
    const price = PRICES.includes(values.price) ? values.price : PRICES[1]
    const kind = STRATEGIES.indexOf(strategy)
    const soft = close === CLOSES[1]
    const proxy = price === PRICES[1]
    const all = bids()
    const run = replay(kind, soft)
    const ref = replay(2, soft) // what a correct auction does with the same bids
    const lastFive = all.filter((b) => b.t >= 55_000 && b.t < 60_000).length
    const after = all.filter((b) => b.t >= 60_000).length

    // Proxy price: every bid is a hidden maximum; the price is the second-highest maximum plus one step.
    const best: Record<number, number> = {}
    for (const b of all) if (b.t < ref.end) best[b.who] = Math.max(best[b.who] ?? 0, b.amount)
    const maxes = Object.values(best).sort((a, b) => b - a)
    const top = maxes[0]
    const proxyPrice = Math.min(top, maxes[1] + STEP)
    const wrongWinner = run.finalPrice !== ref.finalPrice || run.winner !== ref.winner

    const acc = ref.acceptedTimes
    const windows = new Set(acc.map((t) => Math.floor(t / BATCH_MS))).size

    const steps: Trace['steps'] = []
    steps.push({
      text: `One rare guitar, start price ${usd(START)}, each bid at least ${usd(STEP)} higher, close at ${sec(CLOSE)} on the server clock. ${fmt(N)} bids come from ${BIDDERS} bidders: ${fmt(lastFive)} (${Math.round((lastFive / N) * 100)}%) in the last 5 seconds and ${fmt(after)} after the bell, from slow phones. The page and photos come from the CDN and Edge Cache; every bid goes through the Auction API to the Bid Router, which sends all bids for one auction to one place by auction id.`,
      nodes: [L.client, L.edge, L.api, L.router],
      data: `bids: ${fmt(N)}\nin the last 5 s: ${fmt(lastFive)}  (about ${Math.round(lastFive / 5)} a second)\nafter the bell: ${fmt(after)}\nauction id 88 → shard ${88 % 8} of 8 (88 mod 8)`,
    })

    const how = [
      `The server reads the top bid, checks "is this bid higher?", and writes it ${RW_GAP} ms later. Nothing stops two bids reading the same top bid. A $2,100 bid and a $2,090 bid both pass the check; whichever write lands last wins, even if it is lower.`,
      `The row holds a version number. A bid reads (top, version 41), then writes with WHERE version = 41. If another bid wrote first, the version is 42 and the write changes nothing: the bidder reads again and retries, at most ${TRIES} tries, ${RW_GAP} ms each.`,
      `The Auction Owner is the only writer for this auction. Bids wait in a line in the order they arrive; each takes about ${OWNER_MS} ms (one comparison and one log write), which is ${fmt(1000 / OWNER_MS)} bids a second. It gives each accepted bid the next number in the auction's own sequence.`,
    ][kind]
    steps.push({
      text: how,
      nodes: kind === 2 ? [L.router, L.owner, L.log] : [L.api, L.db],
      data:
        kind === 0
          ? `t = 0 ms    A reads top = 2,080, bids 2,100 (ok)\nt = 6 ms    B reads top = 2,080, bids 2,090 (ok)\nt = 20 ms   A writes 2,100\nt = 26 ms   B writes 2,090   ← the price goes DOWN`
          : kind === 1
            ? `UPDATE auctions SET high_amount = 2100, high_bidder = 17, version = version + 1\n WHERE id = 88 AND version = 41;   -- 0 rows → someone wrote first, read again\ncapacity: a retry is ${RW_GAP} ms, at most ${TRIES} tries`
            : `seq 5021  bid 2,080  bidder 31  accepted\nseq 5022  bid 2,100  bidder 17  accepted\nseq 5023  bid 2,090  bidder 44  rejected: must be above 2,100\ncapacity: 1000 ms ÷ ${OWNER_MS} ms = ${fmt(1000 / OWNER_MS)} bids a second`,
    })

    steps.push({
      text:
        kind === 0
          ? `${fmt(run.accepted)} bids were accepted, and ${fmt(run.backwards)} of them made the price go down, so watchers saw the price fall. ${wrongWinner ? `The auction ends at ${usd(run.finalPrice)}, but a correct auction with the same bids ends at ${usd(ref.finalPrice)}: the page shows the wrong winner (bidder ${run.winner}, not bidder ${ref.winner}), and a higher bid was silently lost.` : `Here the last write happened to be the top bid, so the end is ${usd(run.finalPrice)}, the same as a correct auction. That is luck: a different order of the last two writes gives the wrong winner.`}`
          : kind === 1
            ? `${fmt(run.conflicts)} writes lost the race, ${fmt(run.retries)} bidders tried again, and ${fmt(run.gaveUp)} gave up after ${TRIES} tries and saw "busy, try again". The price never went down (${fmt(run.backwards)} backwards writes). ${wrongWinner ? `But one of the bids that gave up was the top one, so the auction ends at ${usd(run.finalPrice)} instead of ${usd(ref.finalPrice)}.` : `The final price, ${usd(run.finalPrice)}, equals the correct one.`}`
            : `${fmt(run.accepted)} bids accepted, ${fmt(run.tooLow)} refused as too low (the bidder saw an old price), ${fmt(run.late)} refused as after the close. Nothing went backwards, nothing was retried, and the longest wait in the line was ${run.waitMax.toFixed(1)} ms. The winner is bidder ${run.winner} at ${usd(run.finalPrice)}.`,
      nodes: kind === 2 ? [L.owner, L.log, L.client] : [L.api, L.db, L.client],
      data: `accepted: ${fmt(run.accepted)}\ntoo low: ${fmt(run.tooLow)}\nafter the close: ${fmt(run.late)}\nprice went backwards: ${fmt(run.backwards)}\nconflicts: ${fmt(run.conflicts)}   gave up: ${fmt(run.gaveUp)}\nfinal price: ${usd(run.finalPrice)}   correct: ${usd(ref.finalPrice)}`,
    })

    const fixedRun = replay(kind, false)
    steps.push({
      text: soft
        ? `Soft close: a bid in the last ${SOFT / 1000} seconds pushes the end to ${SOFT / 1000} seconds after it. The end moved ${fmt(run.extensions)} times, from ${sec(CLOSE)} to ${sec(run.end)}. The Close Timer is rewritten each time, in the same step as the bid, so a bid can't be accepted after the timer fired. Bidders who were slow (${fmt(after)} bids after ${sec(CLOSE)}) still got a chance: ${fmt(fixedRun.late - run.late)} more bids were counted than with a fixed end.`
        : `Fixed end: the Close Timer fires at ${sec(CLOSE)} by the server clock, and any later bid is refused (${fmt(run.late)} here). The last ${fmt(lastFive)} bids came in 5 seconds, so the winner is whoever bid last: sniping. Nobody had time to answer.`,
      nodes: [L.owner, L.timer],
      data: `original end: ${sec(CLOSE)}\nend now: ${sec(run.end)}\nextensions: ${fmt(run.extensions)}\nrefused after the end: ${fmt(run.late)}`,
    })

    steps.push({
      text: proxy
        ? `Proxy bidding: each bid is a secret maximum, and the system bids for you only as much as needed. The top maximum is ${usd(top)} (bidder ${Object.entries(best).find(([, v]) => v === top)![0]}), the second is ${usd(maxes[1])}, so the price is ${usd(maxes[1])} + ${usd(STEP)} = ${usd(proxyPrice)}. The winner pays ${usd(top - proxyPrice)} less than the maximum they typed.`
        : `Plain bids: the winner pays the amount they typed, ${usd(top)}. The second-highest bid was ${usd(maxes[1])}, so ${usd(Math.max(0, top - maxes[1] - STEP))} more than needed was paid. A bidder who types a big number to "win for sure" pays all of it.`,
      nodes: [L.owner, L.db],
      data: `highest maximum: ${usd(top)}\nsecond-highest: ${usd(maxes[1])}\nwinner pays: ${usd(proxy ? proxyPrice : top)}`,
    })

    steps.push({
      text: `Each accepted bid must reach ${fmt(WATCHERS)} watchers through the Update Gateway. ${fmt(ref.accepted)} accepted bids × ${fmt(WATCHERS)} watchers = ${shortNumber(ref.accepted * WATCHERS)} messages if each is pushed alone. The gateway instead sends the newest price at most every ${BATCH_MS} ms: ${fmt(windows)} windows had a bid, so ${shortNumber(windows * WATCHERS)} messages. At the end the Close Timer tells the Auction DB (Postgres) the winner, the Payment Service charges them, and the Notification Service tells the seller and the losing bidders.`,
      nodes: [L.owner, L.push, L.client, L.timer, L.db, L.pay, L.notify],
      data: `accepted bids: ${fmt(ref.accepted)}\nwithout batching: ${fmt(ref.accepted)} × ${fmt(WATCHERS)} = ${fmt(ref.accepted * WATCHERS)}\nwith ${BATCH_MS} ms batches: ${fmt(windows)} × ${fmt(WATCHERS)} = ${fmt(windows * WATCHERS)}\nwinner: bidder ${ref.winner}, ${usd(proxy ? proxyPrice : ref.finalPrice)}`,
    })

    return {
      input: `${strategy.split(' (')[0]} · ${soft ? 'soft close' : 'fixed end'} · ${proxy ? 'proxy bidding' : 'plain bids'}`,
      steps,
    }
  },
}

export const onlineAuction: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'online-auction',
  title: 'Online Auction (eBay-style Bidding)',
  blurb: 'Accept only the highest bid when thousands arrive in the last seconds: one writer per auction, soft close, proxy bidding and live price updates',
  guides: ['primer-availability-vs-consistency', 'primer-asynchronism', 'shortlong-polling-sse-websocket'],
  takeaways: [
    'The core rule is that the price only goes up. Read the top bid and write the new one in two steps and a lower bid can overwrite a higher one.',
    'Give each auction one writer: send every bid for an auction to the same place by auction id, and bids become a simple line.',
    'A versioned row also works, but a hot auction makes bidders collide and retry; the top bid can be lost if it gives up.',
    'Use the server clock for the end and a per-auction sequence number for order. Phone clocks can be wrong by seconds.',
    'Soft close (a late bid adds time) stops sniping; proxy bidding makes the winner pay the second-highest maximum plus one step.',
    'Live updates are notices, not the truth: batch them every 250 ms and let the page re-read the price from the server.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'read', label: 'Watching (many, cheap)' },
      { id: 'write', label: 'Bidding (few, exact)' },
      { id: 'after', label: 'After the bell' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'edge', label: L.edge, shape: 'cloud', color: 'blue', group: 'read' },
      { id: 'push', label: L.push, shape: 'rectangle', color: 'violet', group: 'read' },
      { id: 'search', label: L.search, shape: 'rectangle', color: 'green', group: 'read' },
      { id: 'api', label: L.api, shape: 'rectangle', color: 'violet', group: 'write' },
      { id: 'router', label: L.router, shape: 'rectangle', color: 'violet', group: 'write' },
      { id: 'owner', label: L.owner, shape: 'rectangle', color: 'orange', group: 'write' },
      { id: 'log', label: L.log, shape: 'rectangle', color: 'yellow', group: 'write' },
      { id: 'db', label: L.db, shape: 'rectangle', color: 'green', group: 'write' },
      { id: 'timer', label: L.timer, shape: 'rectangle', color: 'orange', group: 'after' },
      { id: 'pay', label: L.pay, shape: 'rectangle', color: 'violet', group: 'after' },
      { id: 'notify', label: L.notify, shape: 'rectangle', color: 'orange', group: 'after' },
    ],
    edges: [
      { from: 'client', to: 'edge', label: 'item page, photos', dashed: false },
      { from: 'client', to: 'search', label: 'search auctions', dashed: true },
      { from: 'client', to: 'api', label: 'POST /auctions/88/bids', dashed: false },
      { from: 'api', to: 'router', label: 'hash(auction id)', dashed: false },
      { from: 'router', to: 'owner', label: 'all bids for one auction', dashed: false },
      { from: 'owner', to: 'log', label: 'accepted bid, next seq', dashed: false },
      { from: 'log', to: 'db', label: 'save bids, top bid', dashed: false },
      { from: 'owner', to: 'push', label: 'new top bid', dashed: false },
      { from: 'push', to: 'client', label: 'price every 250 ms', dashed: false },
      { from: 'owner', to: 'timer', label: 'set or extend the end', dashed: false },
      { from: 'timer', to: 'owner', label: 'close: stop bids', dashed: true },
      { from: 'timer', to: 'db', label: 'winner, status closed', dashed: false },
      { from: 'timer', to: 'pay', label: 'charge the winner', dashed: false },
      { from: 'pay', to: 'notify', label: 'paid or failed', dashed: false },
      { from: 'db', to: 'search', label: 'listing changes', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'users',
        name: 'users',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'payment_method_id', type: 'text', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'auctions',
        name: 'auctions',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'seller_id', type: 'bigint', pk: false, fk: 'users.id', nullable: false, unique: false },
          { name: 'title', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'start_price', type: 'numeric(12,2)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'min_increment', type: 'numeric(12,2)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'reserve_price', type: 'numeric(12,2)', pk: false, fk: null, nullable: true, unique: false },
          { name: 'ends_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'high_amount', type: 'numeric(12,2)', pk: false, fk: null, nullable: true, unique: false },
          { name: 'high_bidder_id', type: 'bigint', pk: false, fk: 'users.id', nullable: true, unique: false },
          { name: 'last_seq', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(status, ends_at): the timer finds auctions that end soon'],
      },
      {
        id: 'bids',
        name: 'bids',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'auction_id', type: 'bigint', pk: false, fk: 'auctions.id', nullable: false, unique: false },
          { name: 'seq', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'bidder_id', type: 'bigint', pk: false, fk: 'users.id', nullable: false, unique: false },
          { name: 'amount', type: 'numeric(12,2)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'idempotency_key', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'placed_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['UNIQUE (auction_id, seq): one bid per place in the line', 'UNIQUE (auction_id, idempotency_key): a retried tap is not a second bid'],
      },
    ],
    relations: [
      { from: 'auctions', to: 'users', kind: 'one-to-many', label: 'sold by' },
      { from: 'bids', to: 'auctions', kind: 'one-to-many', label: 'placed on' },
      { from: 'bids', to: 'users', kind: 'one-to-many', label: 'placed by' },
    ],
  },
  explanation: {
    title: 'Online Auction (eBay-style Bidding)',
    summary:
      'An online auction lets many people bid on one item until a deadline; the highest bid wins. Speed matters less than being exactly right: the price must only go up, each bid must be in a clear order, and exactly one winner must be chosen at the end. The design sends every bid for one auction to a single writer, closes by the server clock with an optional soft close, and pushes price updates to watchers in small batches.',
    sections: [
      {
        heading: 'Overview',
        body: 'A seller lists a rare guitar at $100. Bidders raise the price, and at the deadline the highest bidder wins and pays. Most auctions are quiet. A few are very hot, and the last few seconds are the busiest: many bidders wait until the end to bid (this is called **sniping**).\n\nThree things can go wrong. Two bids arrive together and a lower one overwrites a higher one. The deadline is decided by phone clocks, so the same bid is on time for one person and late for another. Or the system says "you won" to two people.\n\nSo the system does three jobs: put bids in one clear order, end the auction once by the server clock, and tell watchers about the new price without overloading anything.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- List an item with a start price, a minimum step and an end time.\n- Accept a bid only if it is higher than the top bid by at least the step.\n- Show the top bid and the bid history live to everyone watching.\n- End the auction once, pick one winner and charge them.\n\nHow well it must work:\n- Never accept two conflicting bids: the price only goes up.\n- A bid the user was told is accepted must never be lost.\n- Answer a bid in well under a second, even in the last seconds of a hot auction.\n- Keep browsing and search working while a hot auction runs.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Bids a day: 5 million new listings × 3 bids each = 15 million bids a day. 15 million ÷ 86,400 seconds ≈ 174 bids a second on average. Peak at 10× the average ≈ 1,740 a second over all auctions.\n- One hot auction: 70% of 1,200 bids in the last 5 seconds = 840 ÷ 5 = 168 bids a second on one item. Spread across auctions this is easy; on one item it is a race.\n- One writer: about 0.2 ms a bid, so 1000 ÷ 0.2 = 5k bids a second per auction. The hot auction needs 168, about 3% of that.\n- Versioned row: each try takes 20 ms, so at 168 bids a second about 168 × 0.02 ≈ 3.4 bids are in flight at once, and most collide.\n- Watchers: a hot auction has 20k watchers. 626 accepted bids pushed one by one = 12.52 million messages; one push every 250 ms is at most 4 a second × 20k = 80k messages a second, and in the simulator 158 busy windows × 20k = 3.16 million.',
      },
      {
        heading: 'Step by step',
        body: '1. Bidders and Watchers (browser and app) load the item page and photos from the CDN and Edge Cache. Only the live price comes from the servers.\n2. A bid is sent as POST /auctions/88/bids to the Auction API with an idempotency key (a unique id for this tap, so a retry is not a second bid). The API checks the user is signed in and has a payment method.\n3. The Auction API hands the bid to the Bid Router (by auction id). It hashes the auction id, so every bid for auction 88 goes to the same Auction Owner.\n4. The Auction Owner (one writer per auction) holds the top bid in memory. It checks the time by the server clock, checks the bid is above the top bid by the step, and gives an accepted bid the next sequence number.\n5. It appends the accepted bid to the Bid Log (Kafka) before answering "accepted". A consumer saves bids and the top bid into the Auction DB (Postgres).\n6. The Auction Owner sends the new top bid to the Update Gateway (WebSocket or SSE), which pushes the newest price to watchers at most every 250 ms.\n7. If the bid came in the last 10 seconds, the Auction Owner tells the Close Timer to move the end (soft close).\n8. At the end, the Close Timer tells the Auction Owner to stop taking bids, writes the winner into the Auction DB (Postgres) and starts the Payment Service. The Notification Service tells the seller and the bidders.',
      },
      {
        heading: 'Components',
        body: '- Bidders and Watchers (browser and app): show the item, send bids with an idempotency key and listen for price updates.\n- CDN and Edge Cache: serves the item page and photos so the crowd never touches the bidding servers.\n- Auction API: checks the user, the payment method and the request, then passes the bid on.\n- Bid Router (by auction id): sends all bids for one auction to the same owner by hashing its id.\n- Auction Owner (one writer per auction): keeps the top bid in memory and is the only place that accepts bids for that auction.\n- Bid Log (Kafka): a durable list of accepted bids in order; the owner can be rebuilt from it.\n- Auction DB (Postgres): stores auctions, bids and winners for history, disputes and search.\n- Update Gateway (WebSocket or SSE): holds the open connections of watchers and sends price updates.\n- Close Timer: ends each auction once at its end time, moves the end on a soft close and starts the winner flow.\n- Payment Service: charges the winner and handles a failed card.\n- Search Index (Elasticsearch): lets people find auctions by words, category and time left.\n- Notification Service: emails or pushes "you were outbid", "you won" and "you sold".',
      },
      {
        heading: 'Key decisions',
        body: '- One writer or a versioned row. A versioned row is simple and needs no router, but a hot auction makes bidders collide and retry. One writer per auction has no collisions and a clear order; the cost is a router and a way to move an auction when its owner dies.\n- No distributed lock per bid. A lock adds a network call to every bid and still needs a timeout when its holder dies. A single owner is a lock that is never released.\n- Order by sequence number, not by client time. A phone clock can be off by seconds; the owner\'s own counter cannot.\n- Fixed or soft close. A soft close is fairer to bidders and better for the seller; the cost is that an auction has no exact end time.\n- Plain or proxy bidding. Proxy bidding needs a stored secret maximum and a small rule, but bidders stop refreshing the page to raise by $5.\n- Push or poll for price. Push feels live; a poll every second is simpler. Either way the page re-reads the price from the server, so a missed push is never a wrong price.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Many auctions: shard by auction id over many owners; a hot auction still sits on one owner, which handles 5k bids a second.\n- The owner crashes: a standby takes the auction, reads the Bid Log to the last accepted sequence number, and starts again. Bidders whose bid had no answer retry with the same idempotency key.\n- Two owners at once (a network split): give each owner a lease (a time-limited right to own the auction) with a fencing number, and make the Bid Log refuse writes from an old number.\n- 20k watchers: push from a separate gateway fleet; one gateway holds about 50k connections. Batch at 250 ms.\n- Payment fails: keep the runner-up bid; offer the item to the second-highest bidder, at their bid, for a set time.\n- Shill bidding (a seller bidding on their own item): block the seller and linked accounts and flag patterns.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Two people bid at the same moment. How do you pick one, and how do you keep the price from going down?\n- Why not a distributed lock on every bid?\n- What does the server clock do that the phone clock cannot?\n- How do you stop sniping in the last second?\n- What happens if the owner dies after accepting a bid and before the answer reaches the bidder?\n- How do you push updates to 20k watchers without sending 20k messages for every bid?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'The owner accepts or refuses a bid',
        language: 'javascript',
        source: `// One owner per auction, so this runs for one bid at a time. No lock needed.
function placeBid(auction, bid, now) {
  const seen = auction.keys.get(bid.key)
  if (seen) return seen // a retry of the same tap: same answer

  let result
  if (now >= auction.endsAt) result = { ok: false, reason: 'closed' }
  else if (bid.amount < auction.top + auction.step) result = { ok: false, reason: 'too low', top: auction.top }
  else {
    auction.top = bid.amount
    auction.winner = bid.bidder
    auction.seq += 1
    if (now >= auction.endsAt - 10_000) auction.endsAt = now + 10_000 // soft close
    result = { ok: true, seq: auction.seq, endsAt: auction.endsAt }
  }
  auction.keys.set(bid.key, result)
  return result
}`,
        versions: [
          {
            language: 'java',
            source: `// One owner per auction, so this runs for one bid at a time. No lock needed.
Result placeBid(Auction a, Bid bid, long now) {
  Result seen = a.keys.get(bid.key());
  if (seen != null) return seen; // a retry of the same tap: same answer

  Result result;
  if (now >= a.endsAt) result = Result.refused("closed");
  else if (bid.amount() < a.top + a.step) result = Result.refused("too low");
  else {
    a.top = bid.amount();
    a.winner = bid.bidder();
    a.seq++;
    if (now >= a.endsAt - 10_000) a.endsAt = now + 10_000; // soft close
    result = Result.accepted(a.seq, a.endsAt);
  }
  a.keys.put(bid.key(), result);
  return result;
}`,
          },
          {
            language: 'python',
            source: `# One owner per auction, so this runs for one bid at a time. No lock needed.
def place_bid(a, bid, now):
    if bid.key in a.keys:
        return a.keys[bid.key]  # a retry of the same tap: same answer
    if now >= a.ends_at:
        result = {"ok": False, "reason": "closed"}
    elif bid.amount < a.top + a.step:
        result = {"ok": False, "reason": "too low", "top": a.top}
    else:
        a.top, a.winner, a.seq = bid.amount, bid.bidder, a.seq + 1
        if now >= a.ends_at - 10_000:
            a.ends_at = now + 10_000  # soft close
        result = {"ok": True, "seq": a.seq, "endsAt": a.ends_at}
    a.keys[bid.key] = result
    return result`,
          },
        ],
      },
      {
        title: 'Versioned row in SQL',
        language: 'sql',
        source: `-- Write the new top bid only if nobody wrote since we read it (version 41).
-- 1 row changed = accepted. 0 rows = someone was first: read again and retry.
UPDATE auctions
   SET high_amount = 2100, high_bidder_id = 17, last_seq = last_seq + 1, version = version + 1
 WHERE id = 88 AND version = 41 AND status = 'open' AND 2100 >= high_amount + min_increment;`,
      },
      {
        title: 'Proxy bidding: the price from secret maximums',
        language: 'javascript',
        source: `// Each bidder gave a maximum. The top bidder pays the second-highest maximum plus one step,
// never more than their own maximum.
function proxyPrice(maxes, step) {
  const sorted = [...maxes].sort((a, b) => b - a)
  if (sorted.length === 1) return null // one bidder: the start price stands
  return Math.min(sorted[0], sorted[1] + step)
}
// proxyPrice([3000, 2700, 2100], 5) === 2705`,
        versions: [
          {
            language: 'python',
            source: `def proxy_price(maxes, step):
    s = sorted(maxes, reverse=True)
    if len(s) == 1:
        return None  # one bidder: the start price stands
    return min(s[0], s[1] + step)

# proxy_price([3000, 2700, 2100], 5) == 2705`,
          },
        ],
      },
    ],
    related: ['Flash sale', 'Ticket booking', 'Distributed locking', 'WebSocket scaling', 'Leader election', 'Idempotent payments'],
  },
  simulator,
}
