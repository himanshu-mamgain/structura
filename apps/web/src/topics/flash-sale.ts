import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator replays 20,000 clicks (1/25 of a real 500k) on 100 units in
// 10 seconds, 80% of them in the first 2 seconds, from a fixed seed. Times are in milliseconds.
// Three ways to take stock are replayed on the same clicks: a read-then-write on a database row
// (each request reads, thinks for 20 ms, then writes read − 1), a row lock (one request at a time,
// 5 ms each, a click waits at most 2 s), and an atomic Redis counter (0.02 ms a command).

const N = 20_000
const STOCK = 100
const GATE = 1000 // the waiting room lets in 10 × the stock
const GATE_GAP = 10 // ms between two admitted clicks: 100 a second
const READ_WRITE_GAP = 20 // ms between a read and its write in the naive code
const LOCK_MS = 5
const LOCK_WAIT_MAX = 2000
const REDIS_MS = 0.02
const INSERT_MS = 5 // one order row written by the worker
const PAY_RATE = 0.3 // share of holders who never pay, when switched on

const L = {
  client: 'Shoppers (browser and app)',
  edge: 'CDN and Edge Cache',
  gate: 'Waiting Room (admits 10× the stock)',
  api: 'Order API',
  stock: 'Stock Counter (Redis, Lua script)',
  queue: 'Order Queue (Kafka)',
  worker: 'Order Workers',
  db: 'Orders DB (Postgres)',
  pay: 'Payment Service',
  expiry: 'Hold Expiry Timer',
}

const STRATEGIES = [
  'Read stock, then write stock − 1 (no lock)',
  'Database row lock (SELECT … FOR UPDATE)',
  'Atomic Redis counter, then a queue',
]
const GATES = ['No waiting room', 'Waiting room: first 1,000 clicks, 100 a second']
const HOLDS = ['Everyone pays', '30% never pay, holds expire after 10 min', '30% never pay, holds never expire']

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

let clicks: number[] | undefined
function arrivals(): number[] {
  if (!clicks) {
    const r = rng(11)
    clicks = Array.from({ length: N }, () => (r() < 0.8 ? r() * 2000 : 2000 + r() * 8000)).sort((a, b) => a - b)
  }
  return clicks
}

const fmt = (n: number) => n.toLocaleString('en-US')
const ms = (x: number) => (x < 1 ? x.toFixed(2) : x < 10 ? x.toFixed(1) : Math.round(x).toString()) + ' ms'

const simulator: Simulator = {
  fields: [
    { id: 'strategy', label: 'How the stock is taken', options: STRATEGIES },
    { id: 'gate', label: 'Waiting room in front', options: GATES },
    { id: 'holds', label: 'Shoppers who got a unit', options: HOLDS },
  ],
  defaults: { strategy: STRATEGIES[2], gate: GATES[1], holds: HOLDS[1] },
  run(values) {
    const strategy = STRATEGIES.includes(values.strategy) ? values.strategy : STRATEGIES[2]
    const gateOn = (GATES.includes(values.gate) ? values.gate : GATES[1]) === GATES[1]
    const holds = HOLDS.includes(values.holds) ? values.holds : HOLDS[1]
    const kind = STRATEGIES.indexOf(strategy) // 0 naive, 1 row lock, 2 redis
    const all = arrivals()
    const first2s = all.filter((t) => t < 2000).length

    // 1. The waiting room: the first GATE clicks get in, one every 10 ms at most; the rest are told at the edge.
    const toApi = gateOn ? all.slice(0, GATE).map((t, i) => Math.max(t, i * GATE_GAP)) : all
    const turnedAway = N - toApi.length
    const lastAdmit = toApi[toApi.length - 1]

    // 2. Taking stock.
    let sold = 0 // units promised
    let soldOutAt = 0
    let timedOut = 0
    let soldOutReplies = 0
    let waitSum = 0
    let waitMax = 0
    let served = 0
    let counterEnd = STOCK
    if (kind === 0) {
      let stored = STOCK
      const writes: { t: number; v: number }[] = []
      let w = 0
      for (const t of toApi) {
        while (w < writes.length && writes[w].t <= t) stored = writes[w++].v
        if (stored > 0) {
          sold++
          if (sold === STOCK + 1) soldOutAt = t
          writes.push({ t: t + READ_WRITE_GAP, v: stored - 1 })
        } else soldOutReplies++
      }
      while (w < writes.length) stored = writes[w++].v
      counterEnd = stored
      served = toApi.length
    } else {
      const service = kind === 1 ? LOCK_MS : REDIS_MS
      let free = 0
      let left = STOCK
      for (const t of toApi) {
        const start = Math.max(t, free)
        if (start - t > LOCK_WAIT_MAX) {
          timedOut++
          continue
        }
        free = start + service
        served++
        waitSum += free - t
        waitMax = Math.max(waitMax, free - t)
        if (left > 0) {
          left--
          sold++
          if (left === 0) soldOutAt = free
        } else soldOutReplies++
      }
      counterEnd = left
    }
    const oversold = Math.max(0, sold - STOCK)

    // 3. Orders written. With a queue, the worker drains it after the last sale; without, each request wrote its own row.
    const drain = kind === 2 ? sold * INSERT_MS : 0

    // 4. Payment and holds: each unit-holder pays or walks away. Walkers' units come back after 10 minutes (if allowed).
    const r2 = rng(23)
    const walkers = holds === HOLDS[0] ? 0 : Array.from({ length: sold }, () => r2() < PAY_RATE).filter(Boolean).length
    const paid = sold - walkers
    const expires = holds === HOLDS[1]
    const resold = expires && kind !== 0 ? Math.min(walkers, soldOutReplies + timedOut) : 0
    const finalPaid = paid + resold
    const ghost = !expires && kind !== 0 ? walkers : 0

    const steps: Trace['steps'] = []
    steps.push({
      text: `The sale opens. ${shortNumber(N)} clicks arrive in 10 seconds for ${STOCK} units, and ${fmt(first2s)} of them (${Math.round((first2s / N) * 100)}%) land in the first 2 seconds. The page itself comes from the CDN and Edge Cache, so it costs the origin nothing. ${
        gateOn
          ? `The Waiting Room lets in the first ${fmt(GATE)} clicks, one every ${GATE_GAP} ms (100 a second), and tells the other ${fmt(turnedAway)} at the edge that it is sold out or to try later. (A real room draws at random among the first seconds' clicks so speed alone doesn't win; this simulator takes the first ${fmt(GATE)}.)`
          : `There is no waiting room, so every click goes on to the Order API.`
      }`,
      nodes: gateOn ? [L.client, L.edge, L.gate, L.api] : [L.client, L.edge, L.api],
      data: `clicks: ${fmt(N)} (about ${Math.round(first2s / 2000)} a millisecond in the first 2 s)\nreach the Order API: ${fmt(toApi.length)}\nanswered at the edge: ${fmt(turnedAway)}${gateOn ? `\nlast one admitted at ${Math.round(lastAdmit)} ms` : ''}`,
    })

    const how = [
      `The code reads the stock, thinks for ${READ_WRITE_GAP} ms (checks the user, builds the order), then writes "stock − 1". Nothing stops two requests reading the same number. Both see 3, both write 2, and two orders exist for one unit.`,
      `The Order API runs SELECT stock … FOR UPDATE on the one product row. The database lets one request in at a time, ${LOCK_MS} ms each, which is ${fmt(1000 / LOCK_MS)} requests a second. A click that waits more than ${LOCK_WAIT_MAX / 1000} seconds gives up.`,
      `The Order API runs one Lua script on the Stock Counter: if the counter is above 0, subtract 1 and answer "yours", otherwise answer "sold out". Redis runs one script at a time, so there is no gap between the check and the subtract. One command takes about ${REDIS_MS} ms, which is ${fmt(1000 / REDIS_MS)} a second.`,
    ][kind]
    steps.push({
      text: `${how}`,
      nodes: kind === 2 ? [L.api, L.stock] : [L.api, L.db],
      data:
        kind === 0
          ? `t = 0 ms     A reads stock = 3\nt = 8 ms     B reads stock = 3   (A has not written yet)\nt = 20 ms    A writes stock = 2, order for A\nt = 28 ms    B writes stock = 2, order for B\n→ 2 orders, the counter fell by 1`
          : kind === 1
            ? `BEGIN; SELECT stock FROM products WHERE id = 7 FOR UPDATE;\nUPDATE products SET stock = stock - 1 WHERE id = 7; COMMIT;\ncapacity: 1000 ms ÷ ${LOCK_MS} ms = ${fmt(1000 / LOCK_MS)} a second`
            : `EVAL "local s = tonumber(redis.call('GET', KEYS[1]))\n  if s > 0 then redis.call('DECR', KEYS[1]) return 1 end return 0" 1 stock:7\ncapacity: 1000 ms ÷ ${REDIS_MS} ms = ${fmt(1000 / REDIS_MS)} a second`,
    })

    steps.push({
      text:
        kind === 0
          ? `${fmt(sold)} orders were created for ${STOCK} units: ${fmt(oversold)} too many. The first extra order appeared at ${Math.round(soldOutAt)} ms. The counter itself ends at ${counterEnd}${counterEnd === 0 ? ', so the page looks sold out and fine' : ', because writes overwrote each other, so the page may say "' + counterEnd + ' left" after the stock is gone'}, yet ${fmt(sold)} orders exist. ${gateOn ? 'The waiting room cut the clicks to 1,000 but did not fix the race: it only needs two requests close together.' : ''}`
          : `${fmt(served)} clicks were served and ${fmt(timedOut)} timed out. Exactly ${sold} got a unit, and the ${STOCK}th sale was at ${ms(soldOutAt)}. ${fmt(soldOutReplies)} got "sold out" at once. ${
              kind === 1
                ? `Average wait of the served ones: ${ms(waitSum / Math.max(1, served))}, longest ${ms(waitMax)}. ${timedOut > 0 ? 'The lock is correct but slow, and the database was busy with this one row for the whole sale.' : 'The waiting room kept the line short, so the lock was enough.'}`
                : `Average wait: ${ms(waitSum / Math.max(1, served))}. Redis answered everything fast and never sold a unit twice.${gateOn ? '' : ' With no waiting room, whoever clicked in the first ' + Math.ceil(soldOutAt) + ' ms won: that is speed, not fairness.'}`
            }`,
      nodes: kind === 2 ? [L.api, L.stock, L.client] : [L.api, L.db, L.client],
      data: `units for sale: ${STOCK}\nunits promised:  ${fmt(sold)}${oversold ? `   ← oversold by ${fmt(oversold)}` : ''}\nsold-out replies: ${fmt(soldOutReplies)}\ntimed out: ${fmt(timedOut)}\ncounter at the end: ${counterEnd}`,
    })

    steps.push({
      text:
        kind === 2
          ? `The Order API puts each winner on the Order Queue (Kafka) and answers "202 Accepted, order 8841" straight away. The Order Workers write the rows into the Orders DB (Postgres), ${INSERT_MS} ms each, with a unique rule on (user, sale) so a retried event can't make two orders. ${fmt(sold)} orders take ${fmt(drain)} ms to drain. The shopper's page polls the order status.`
          : `Each request writes its own order row into the Orders DB (Postgres) while it holds its connection, so the sale's traffic and the order writes compete for the same database. There is no queue to smooth the burst.`,
      nodes: kind === 2 ? [L.api, L.queue, L.worker, L.db] : [L.api, L.db],
      data:
        kind === 2
          ? `202 {"order": 8841, "status": "pending"}\nINSERT INTO orders (user_id, sale_id, status) VALUES (518, 7, 'held')\n  ON CONFLICT (user_id, sale_id) DO NOTHING;\ndrain: ${fmt(sold)} × ${INSERT_MS} ms = ${fmt(drain)} ms`
          : `INSERT INTO orders (user_id, sale_id, status) VALUES (518, 7, 'held');\norders written: ${fmt(sold)}`,
    })

    steps.push({
      text:
        holds === HOLDS[0]
          ? `Each winner has 10 minutes to pay at the Payment Service. In this run everyone pays, so ${fmt(sold)} orders become paid${kind === 0 ? `. But the stock was ${STOCK}: you must cancel and refund ${fmt(oversold)} paid orders, and apologise` : ''}.`
          : `Each winner has 10 minutes to pay at the Payment Service. In this run ${fmt(walkers)} of ${fmt(sold)} never pay (30% is a normal rate), so ${fmt(paid)} orders are paid.${kind === 0 ? ` That is still ${fmt(Math.max(0, paid - STOCK))} more than the stock: refunds and apologies.` : ''}`,
      nodes: [L.api, L.pay, L.db],
      data: `held: ${fmt(sold)}\npaid: ${fmt(paid)}\nnever paid: ${fmt(walkers)}`,
    })

    steps.push({
      text:
        holds === HOLDS[0]
          ? `Nothing is left to expire: every unit that was held is paid for.`
          : expires
            ? kind === 0
              ? `The Hold Expiry Timer cancels the ${fmt(walkers)} unpaid orders after 10 minutes. That does not undo the oversell: ${fmt(paid)} paid orders are still more than ${STOCK} units.`
              : `After 10 minutes the Hold Expiry Timer finds ${fmt(walkers)} unpaid holds in the Orders DB, cancels them and adds ${fmt(walkers)} back to the Stock Counter. Shoppers who got "sold out" and kept the page open can now buy: ${fmt(resold)} more units are paid. Final: ${fmt(finalPaid)} of ${STOCK} units sold.`
            : `With no expiry, ${fmt(walkers)} units stay "held" forever. The shelf is not empty and nobody can buy those units: ${fmt(ghost)} units of stock are lost until someone fixes it by hand. Final: ${fmt(finalPaid)} of ${STOCK} units sold.`,
      nodes: [L.expiry, L.db, L.stock],
      data: `${kind === 0 ? 'the counter cannot be trusted, so nothing is added back' : expires ? `SELECT id FROM orders WHERE status = 'held' AND held_at < now() - interval '10 minutes';\nINCR stock:7  × ${fmt(walkers)}` : holds === HOLDS[0] ? 'no unpaid holds' : 'no expiry job'}\nunits paid at the end: ${fmt(finalPaid)} of ${STOCK}${ghost ? `\nunits stuck in unpaid holds: ${fmt(ghost)}` : ''}`,
    })

    return {
      input: `${strategy.split(' (')[0]} · ${gateOn ? 'waiting room' : 'no waiting room'} · ${holds === HOLDS[0] ? 'all pay' : expires ? '30% never pay, expire' : '30% never pay, no expiry'}`,
      steps,
    }
  },
}

export const flashSale: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'flash-sale',
  title: 'Flash Sale: Selling 100 Units to 500k Shoppers',
  blurb: 'Sell a tiny stock to a huge crowd without overselling: an atomic counter, a waiting room, a queue and holds that expire',
  guides: ['primer-cache', 'primer-asynchronism', 'primer-availability-vs-consistency'],
  takeaways: [
    'The danger is a race: two requests read the same stock and both sell the last unit. The check and the subtract must be one atomic step.',
    'A database row lock is correct but handles only about 200 requests a second per hot row; one Redis Lua script handles tens of thousands.',
    'A waiting room that admits about 10× the stock protects everything behind it and keeps the crowd from fighting over a few units.',
    'Put the winners on a queue and answer "accepted" at once; workers write the orders at a pace the database can keep.',
    'A unit that is held but not paid for must come back: give each hold a 10-minute timer, or unpaid orders hide stock forever.',
    'Redis is fast but can lose a write; keep the database as the record of truth and check it against the counter after the sale.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'front', label: 'Front door' },
      { id: 'hot', label: 'Hot path (milliseconds)' },
      { id: 'safe', label: 'Safe path (seconds to minutes)' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'edge', label: L.edge, shape: 'cloud', color: 'blue', group: 'front' },
      { id: 'gate', label: L.gate, shape: 'rectangle', color: 'violet', group: 'front' },
      { id: 'api', label: L.api, shape: 'rectangle', color: 'violet', group: 'hot' },
      { id: 'stock', label: L.stock, shape: 'rectangle', color: 'red', group: 'hot' },
      { id: 'queue', label: L.queue, shape: 'rectangle', color: 'yellow', group: 'safe' },
      { id: 'worker', label: L.worker, shape: 'rectangle', color: 'orange', group: 'safe' },
      { id: 'db', label: L.db, shape: 'rectangle', color: 'green', group: 'safe' },
      { id: 'pay', label: L.pay, shape: 'rectangle', color: 'violet', group: 'safe' },
      { id: 'expiry', label: L.expiry, shape: 'rectangle', color: 'orange', group: 'safe' },
    ],
    edges: [
      { from: 'client', to: 'edge', label: 'sale page, countdown', dashed: false },
      { from: 'edge', to: 'gate', label: 'POST /sales/7/enter', dashed: false },
      { from: 'gate', to: 'api', label: 'admitted, with a token', dashed: false },
      { from: 'api', to: 'stock', label: 'Lua: DECR if above 0', dashed: false },
      { from: 'api', to: 'queue', label: 'order event for each winner', dashed: false },
      { from: 'queue', to: 'worker', label: 'one event at a time', dashed: false },
      { from: 'worker', to: 'db', label: 'INSERT order (held)', dashed: false },
      { from: 'api', to: 'client', label: '202 Accepted, order id', dashed: false },
      { from: 'client', to: 'pay', label: 'pay within 10 minutes', dashed: false },
      { from: 'pay', to: 'db', label: 'order becomes paid', dashed: false },
      { from: 'db', to: 'expiry', label: 'holds older than 10 min', dashed: true },
      { from: 'expiry', to: 'stock', label: 'INCR the unit back', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'sales',
        name: 'sales',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'product_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'stock_total', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'starts_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'per_user_limit', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(starts_at): the sales that open soon'],
      },
      {
        id: 'orders',
        name: 'orders',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'sale_id', type: 'bigint', pk: false, fk: 'sales.id', nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'held_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'paid_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['UNIQUE (sale_id, user_id): one order per shopper, and a retried event cannot make two', '(status, held_at): the expiry job finds old holds'],
      },
    ],
    relations: [{ from: 'orders', to: 'sales', kind: 'one-to-many', label: 'for' }],
  },
  explanation: {
    title: 'Flash Sale: Selling 100 Units to 500k Shoppers',
    summary:
      'A flash sale sells a very small stock to a very large crowd in a few seconds. The hard part is not speed, it is correctness: never sell a unit twice. The design is an atomic counter in Redis that answers "yours" or "sold out" in microseconds, a waiting room in front that shapes the crowd, a queue that carries winners to the database at a safe pace, and a timer that gives back units nobody paid for.',
    sections: [
      {
        heading: 'Overview',
        body: 'A shop sells 100 limited-edition sneakers at 12:00. 500k people open the page at 11:59 and press "Buy" the moment it unlocks. Most arrive in the first 2 seconds. The page must stay up, and exactly 100 people may get a pair.\n\nTwo things go wrong in a simple build. First, the database collapses under the crowd, so everyone sees errors. Second, two requests read "1 left" at the same moment and both sell it: this is **overselling**, and it means an apology and a refund to someone who thought they had won.\n\nSo the system does three jobs: keep the crowd away from the database, take stock in one atomic step, and make sure every unit that is held ends up sold or returned.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Never sell more units than exist, even for one extra unit.\n- Give each shopper at most one unit (a per-user limit).\n- Answer "yours" or "sold out" in well under a second.\n- Hold a won unit for 10 minutes while the shopper pays, then give it back.\n\nHow well it must work:\n- Survive 500k clicks, about 200k a second at the peak.\n- Stay fair: speed alone should not decide who wins.\n- Keep the rest of the shop working while the sale runs.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Crowd: 500k shoppers. If 80% click in the first 2 seconds, that is 400k ÷ 2 s = 200k clicks a second.\n- One database row under a lock: each request holds it for 5 ms, so 1000 ms ÷ 5 ms = 200 requests a second. 200k ÷ 200 = 1,000 times too many.\n- One Redis script: about 0.02 ms, so 1000 ms ÷ 0.02 ms = 50k a second per core. So 200k clicks a second must be cut by the CDN and the waiting room long before they reach it.\n- Waiting room: admit 10× the stock = 1,000 shoppers, at 100 a second. That takes 10 seconds and the counter sells out in the first one.\n- Orders: 100 winners × 5 ms per insert = 0.5 seconds of worker time. The database sees 100 writes, not 500k.\n- Unpaid holds: if 30% never pay, 30 units come back after 10 minutes.',
      },
      {
        heading: 'Step by step',
        body: '1. Shoppers (browser and app) load the sale page from the CDN and Edge Cache. It is static and cached, so the crowd never reaches the origin servers. A countdown unlocks the Buy button at 12:00.\n2. The click goes through the CDN and Edge Cache to the Waiting Room (admits 10× the stock), which lets in only about 1,000 shoppers, 100 a second, and answers the rest at the edge.\n3. An admitted shopper reaches the Order API with a signed token. The API checks the token, the shopper and the per-user limit.\n4. The Order API runs a Lua script on the Stock Counter (Redis, Lua script): if the counter is above 0, subtract 1 and answer "yours"; otherwise answer "sold out". The check and the subtract are one step.\n5. For each winner, the Order API writes an event to the Order Queue (Kafka) and answers "202 Accepted" with an order id.\n6. The Order Workers read the queue and insert each order, status held, into the Orders DB (Postgres). A unique rule on (sale, user) makes a repeated event harmless.\n7. The shopper has 10 minutes to pay. The Payment Service charges the card and marks the order paid in the Orders DB (Postgres).\n8. The Hold Expiry Timer finds held orders older than 10 minutes in the Orders DB (Postgres), cancels them and adds each unit back to the Stock Counter (Redis, Lua script).',
      },
      {
        heading: 'Components',
        body: '- Shoppers (browser and app): open the sale page, press Buy and poll the order status.\n- CDN and Edge Cache: serves the static page and the "sold out" answer close to the shopper, so the crowd never touches the origin.\n- Waiting Room (admits 10× the stock): lets a limited number of shoppers through, one slice at a time, and holds the rest.\n- Order API: checks the token and the per-user limit, then asks the counter for a unit.\n- Stock Counter (Redis, Lua script): holds the units left and takes one in a single atomic step.\n- Order Queue (Kafka): carries each winner to the database so the burst does not hit it.\n- Order Workers: read the queue and write the orders at a steady pace.\n- Orders DB (Postgres): the record of truth for who holds or paid for a unit.\n- Payment Service: charges the card within the 10-minute hold and marks the order paid.\n- Hold Expiry Timer: gives back the units whose hold ran out without a payment.',
      },
      {
        heading: 'Key decisions',
        body: '- Where the count lives. A database row is simplest and exact, but about 200 a second. Redis is 100 to 250 times faster; the cost is a second store to keep in line with the database.\n- Lock or atomic script. A lock holds a connection while it waits. A Lua script has no waiting: it runs, answers and is done.\n- Fairness. First-come-first-served favours the fastest phone and the nearest data centre. A random draw among the first seconds\' clicks is fairer.\n- Hold or sell at once. A hold lets people pay at their own pace but needs an expiry. Charging in the click is simpler but fails when the card fails.\n- Which side wins in a crash. If Redis loses the counter, rebuild it from the Orders DB: units − orders that are held or paid.',
      },
      {
        heading: 'Scaling and failure',
        body: '- A bigger stock (10k units): split the counter into 10 keys of 1,000 so more than one Redis core takes part. A shopper is mapped to a key by hash; if that key is empty, try the next.\n- Redis restarts: rebuild the counter from the database (total − held − paid) before reopening the sale. Never let two counters sell the same unit.\n- A worker crashes: the queue keeps the event; the unique rule makes a repeat safe.\n- The Payment Service is slow: the hold already gives the shopper time. Do not extend it silently, or the expiry job and the payment can race.\n- Bots: put rate limits, a challenge and a per-user limit in front. One account, one unit.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How do you stop two people buying the last unit? (Atomic check-and-subtract.)\n- Why not just use a database lock? (200 a second per row.)\n- What happens when Redis dies in the middle of the sale?\n- How do you make it fair, and how do you stop bots?\n- What if a shopper never pays? How long do you hold the unit?\n- How would you sell 100k units across 10 warehouses?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Take one unit atomically in Redis',
        language: 'javascript',
        source: `// One Lua script = one step. Redis runs nothing else while it runs, so there is no gap
// between "is there stock?" and "take one". It also stops a shopper buying twice.
const TAKE = \`
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then return -1 end -- already bought
local s = tonumber(redis.call('GET', KEYS[1]))
if s == nil or s <= 0 then return 0 end -- sold out
redis.call('DECR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
return 1\`

// KEYS[1] = stock counter, KEYS[2] = set of buyers, ARGV[1] = user id.
async function tryBuy(redis, saleId, userId) {
  const r = await redis.eval(TAKE, 2, \`stock:\${saleId}\`, \`buyers:\${saleId}\`, String(userId))
  return r === 1 ? 'yours' : r === -1 ? 'already bought' : 'sold out'
}`,
        versions: [
          {
            language: 'java',
            source: `// One Lua script = one step. Redis runs nothing else while it runs.
static final String TAKE = """
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then return -1 end
local s = tonumber(redis.call('GET', KEYS[1]))
if s == nil or s <= 0 then return 0 end
redis.call('DECR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
return 1""";

String tryBuy(Jedis redis, long saleId, long userId) {
  Object r = redis.eval(TAKE, List.of("stock:" + saleId, "buyers:" + saleId), List.of(String.valueOf(userId)));
  long code = (Long) r;
  return code == 1 ? "yours" : code == -1 ? "already bought" : "sold out";
}`,
          },
          {
            language: 'python',
            source: `# One Lua script = one step. Redis runs nothing else while it runs.
TAKE = """
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then return -1 end
local s = tonumber(redis.call('GET', KEYS[1]))
if s == nil or s <= 0 then return 0 end
redis.call('DECR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
return 1"""

def try_buy(r, sale_id, user_id):
    code = r.eval(TAKE, 2, f"stock:{sale_id}", f"buyers:{sale_id}", str(user_id))
    return {1: "yours", -1: "already bought"}.get(code, "sold out")`,
          },
        ],
      },
      {
        title: 'The same race, with and without an atomic step',
        language: 'javascript',
        source: `// Broken: the stock is read, then written later. Two requests can read the same value.
async function buyBroken(db, id) {
  const { stock } = await db.one('SELECT stock FROM products WHERE id = $1', [id])
  if (stock <= 0) return 'sold out'
  await db.none('INSERT INTO orders (product_id) VALUES ($1)', [id])
  await db.none('UPDATE products SET stock = $2 WHERE id = $1', [id, stock - 1]) // lost update
  return 'yours'
}

// Fixed: one statement checks and subtracts. The database locks the row for that statement.
async function buyFixed(db, id) {
  const row = await db.oneOrNone('UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0 RETURNING stock', [id])
  return row ? 'yours' : 'sold out'
}`,
      },
      {
        title: 'Give back units nobody paid for',
        language: 'javascript',
        source: `// Run every 30 seconds. A held order older than 10 minutes becomes cancelled, and its unit goes back.
async function expireHolds(db, redis) {
  const rows = await db.any(\`
    UPDATE orders SET status = 'cancelled'
    WHERE status = 'held' AND held_at < now() - interval '10 minutes'
    RETURNING sale_id, user_id\`)
  for (const { sale_id, user_id } of rows) {
    await redis.incr(\`stock:\${sale_id}\`)
    await redis.srem(\`buyers:\${sale_id}\`, user_id) // let the shopper try again
  }
  return rows.length
}`,
      },
    ],
    related: ['Rate limiter', 'Distributed counter', 'Ticket booking', 'Message queue', 'Redis basics', 'Idempotent payments'],
  },
  simulator,
}
