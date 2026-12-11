import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator runs a small city in the browser from fixed seeds: a 10 km ×
// 10 km grid, 6 restaurants, orders placed in the first 12 minutes, food that takes 10 to 20
// minutes to cook, and couriers who ride 0.4 km a minute (24 km/h) along city blocks (distance =
// |Δx| + |Δy|). Time moves in 10-second ticks. A courier carries one order at a time and waits
// where he drops it off. Nothing here is a real company's algorithm.

const REST: [number, number][] = [[2, 3], [7, 2], [4, 6], [8, 7], [1, 8], [5, 4]]
const SPEED = 0.4
const TICK = 1 / 6

const ORDERS = ['36 orders in 12 minutes (lunch rush)', '18 orders in 12 minutes (quiet)']
const COURIERS = ['8', '12', '20']
const STRATEGIES = ['Nearest free courier, the moment the order is placed', 'Best pairs, matched every 30 seconds', 'Just in time: send a courier so they arrive as the food is ready']
const DECLINES = ['Couriers accept every offer', '3 in 10 offers are declined']

const L = {
  customer: 'Customer App',
  gateway: 'API Gateway',
  orders: 'Order Service',
  db: 'Orders DB (PostgreSQL)',
  pay: 'Payment Service',
  rest: 'Restaurant Tablet',
  events: 'Order Events (Kafka)',
  dispatch: 'Dispatch Service',
  courier: 'Courier App',
  loc: 'Location Service',
  index: 'Courier Location Index (Redis)',
  track: 'Tracking Gateway (WebSocket)',
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type P = [number, number]
const dist = (a: P, b: P) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])
const clock = (min: number) => {
  const s = Math.round(min * 60)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const m1 = (x: number) => x.toFixed(1)

interface Order {
  id: number
  rest: number
  at: P
  cust: P
  placed: number
  ready: number
  declined: Set<number>
  block: number
  done: boolean
  arrive: number
  pick: number
  del: number
  assigned: number
  courier: number
  firstDist: number
}

function simulate(n: number, c: number, strategy: string, decline: number) {
  const r = rng(11)
  const orders: Order[] = []
  for (let i = 0; i < n; i++) {
    const rest = Math.floor(r() * REST.length)
    const placed = Math.round(r() * 12 * 6) / 6
    orders.push({
      id: i, rest, at: REST[rest], cust: [+(r() * 10).toFixed(1), +(r() * 10).toFixed(1)], placed,
      ready: placed + 10 + Math.round(r() * 10), declined: new Set(), block: 0, done: false,
      arrive: 0, pick: 0, del: 0, assigned: 0, courier: -1, firstDist: 0,
    })
  }
  orders.sort((a, b) => a.placed - b.placed || a.id - b.id)
  orders.forEach((o, i) => (o.id = i)) // number them in the order they arrive
  const couriers = Array.from({ length: c }, (_, id) => ({ id, pos: [+(r() * 10).toFixed(1), +(r() * 10).toFixed(1)] as P, free: 0, busy: false }))
  const dr = rng(5)
  let offers = 0
  let declines = 0
  const immediate = strategy === STRATEGIES[0]
  const jit = strategy === STRATEGIES[2]
  for (let now = 0; orders.some((o) => !o.done) && now < 400; now = Math.round((now + TICK) * 6) / 6) {
    for (const x of couriers) if (x.busy && x.free <= now + 1e-9) x.busy = false
    const pend = orders.filter((o) => !o.done && o.placed <= now && o.block <= now)
    const batchTick = immediate || Math.abs(now / 0.5 - Math.round(now / 0.5)) < 1e-6
    if (!batchTick || !pend.length) continue
    let cand = pend
    if (jit) {
      cand = pend.filter((o) => {
        const free = couriers.filter((x) => !x.busy && !o.declined.has(x.id))
        if (!free.length) return true
        const eta = Math.min(...free.map((x) => dist(x.pos, o.at))) / SPEED
        return now + eta >= o.ready - 0.5
      })
    }
    const pairs: [number, Order, (typeof couriers)[number]][] = []
    for (const o of cand) for (const x of couriers) if (!x.busy && !o.declined.has(x.id)) pairs.push([dist(x.pos, o.at), o, x])
    pairs.sort((a, b) => a[0] - b[0] || a[1].id - b[1].id || a[2].id - b[2].id)
    const usedO = new Set<number>()
    const usedC = new Set<number>()
    for (const [d, o, x] of pairs) {
      if (usedO.has(o.id) || usedC.has(x.id)) continue
      usedO.add(o.id)
      usedC.add(x.id)
      offers++
      if (dr() < decline) {
        declines++
        o.declined.add(x.id)
        o.block = now + 0.5
        continue
      }
      x.busy = true
      o.arrive = now + d / SPEED
      o.pick = Math.max(o.arrive, o.ready)
      o.del = o.pick + dist(o.at, o.cust) / SPEED
      o.assigned = now
      o.courier = x.id
      o.firstDist = d
      x.free = o.del
      x.pos = o.cust
      o.done = true
    }
  }
  const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / (a.length || 1)
  const totals = orders.map((o) => o.del - o.placed).sort((a, b) => a - b)
  return {
    orders,
    offers,
    declines,
    avgTotal: avg(totals),
    p90: totals[Math.ceil(totals.length * 0.9) - 1],
    courierWait: avg(orders.map((o) => Math.max(0, o.ready - o.arrive))),
    foodWait: avg(orders.map((o) => Math.max(0, o.arrive - o.ready))),
  }
}

const simulator: Simulator = {
  fields: [
    { id: 'orders', label: 'How many orders', options: ORDERS },
    { id: 'couriers', label: 'Couriers on shift', options: COURIERS },
    { id: 'strategy', label: 'How a courier is chosen', options: STRATEGIES },
    { id: 'decline', label: 'Courier answers', options: DECLINES },
  ],
  defaults: { orders: ORDERS[1], couriers: '8', strategy: STRATEGIES[0], decline: DECLINES[0] },
  run(values) {
    const orders = ORDERS.includes(values.orders) ? values.orders : ORDERS[1]
    const n = orders === ORDERS[0] ? 36 : 18
    const c = COURIERS.includes(values.couriers) ? Number(values.couriers) : 8
    const strategy = STRATEGIES.includes(values.strategy) ? values.strategy : STRATEGIES[0]
    const dec = values.decline === DECLINES[1] ? 0.3 : 0
    const s = simulate(n, c, strategy, dec)
    const o = s.orders[0]
    const late = s.orders.reduce((a, b) => (b.arrive - b.ready > a.arrive - a.ready ? b : a))
    const lines = (x: Order) => `order #${x.id + 1}  placed ${clock(x.placed)}  food ready ${clock(x.ready)}  courier at the restaurant ${clock(x.arrive)}`
    const steps: Trace['steps'] = []

    steps.push({
      text: `A customer taps "Place order". The Customer App calls the API Gateway, which sends it to the Order Service. The Order Service saves the order as PLACED in the Orders DB (PostgreSQL) and asks the Payment Service to authorise the card, which holds the money without taking it yet. Order #1 here is for restaurant ${o.rest + 1}, placed at ${clock(o.placed)}. In this run ${n} orders arrive in the first 12 minutes and ${c} couriers are on shift.`,
      nodes: [L.customer, L.gateway, L.orders, L.db, L.pay],
      data: `POST /orders  Idempotency-Key: 7f3c…\n{"restaurant": ${o.rest + 1}, "items": [{"sku": "paneer-wrap", "qty": 2}], "total": 31000}\n→ 201 {"id": "ord_1", "state": "PLACED"}\nauthorise card → hold of ₹310 (31000 paise)`,
    })

    steps.push({
      text: `The Order Service sends the order to the Restaurant Tablet. The kitchen accepts it and says how long it will take. Here the food will be ready at ${clock(o.ready)}, which is ${Math.round(o.ready - o.placed)} minutes after the order. The Order Service moves the order to ACCEPTED and writes an OrderAccepted event to Order Events (Kafka). Dispatch is not called directly, so a slow Dispatch Service never blocks the customer's checkout.`,
      nodes: [L.orders, L.rest, L.db, L.events],
      data: `PLACED → ACCEPTED (prep ${Math.round(o.ready - o.placed)} min)\nevent: {"type": "OrderAccepted", "order": "ord_1", "readyAt": "${clock(o.ready)}", "pickup": [${o.at.join(', ')}], "dropoff": [${o.cust.join(', ')}]}`,
    })

    const idx = s.orders.length
    steps.push({
      text: `Every courier's phone sends its position every 4 seconds to the Location Service, which writes it into the Courier Location Index (Redis). Redis keeps couriers in a geo index, so "who is near this restaurant?" is a lookup of a few nearby grid cells, not a scan of all ${c} couriers. With ${c} couriers online, ${Math.round(c / 4 * 10) / 10} writes a second arrive in this city.`,
      nodes: [L.courier, L.loc, L.index],
      data: `GEOADD couriers 77.2090 28.6139 courier:7   (every 4 s)\nGEOSEARCH couriers FROMLONLAT … BYRADIUS 2 km ASC COUNT 10`,
    })

    steps.push({
      text: `The Dispatch Service reads OrderAccepted and picks a courier. The rule here: "${strategy}". ${strategy === STRATEGIES[0] ? 'It takes the nearest free courier at once. Easy and fast, but it often sends the courier long before the food is ready.' : strategy === STRATEGIES[1] ? 'It collects the orders waiting, then pairs orders and free couriers by shortest distance across all of them, not one order at a time.' : 'It waits until the nearest free courier\'s ride time equals the time left until the food is ready, then sends them. The courier arrives as the bag is handed over, instead of waiting at the counter.'} Order #${o.id + 1}'s courier was ${m1(o.firstDist)} km from the restaurant, a ${m1(o.firstDist / SPEED)}-minute ride, and was sent at ${clock(o.assigned)}.`,
      nodes: [L.events, L.dispatch, L.index],
      data: `${lines(o)}\n${lines(late)}\nsent at ${clock(o.assigned)} for #${o.id + 1}, ${clock(late.assigned)} for #${late.id + 1}`,
    })

    steps.push({
      text: `The Dispatch Service pushes an offer to the Courier App: pickup, drop-off, pay, and 30 seconds to answer. ${dec ? `Here 3 in 10 offers are declined: ${s.declines} of ${s.offers} offers. A declined order waits 30 seconds, then goes to the next-nearest courier, so every decline adds half a minute to that order.` : 'Here every courier accepts, so each order needs one offer.'} When a courier accepts, the Dispatch Service tells the Order Service, which writes the courier on the order. One order has at most one courier: the write is a conditional update (set courier only if none yet), so two offers can never both win.`,
      nodes: [L.dispatch, L.courier, L.orders],
      data: `offers sent: ${s.offers}, declined: ${s.declines}\nUPDATE orders SET courier_id = ${o.courier}, state = 'ASSIGNED'\n  WHERE id = 'ord_1' AND courier_id IS NULL;  -- 1 row = we won`,
    })

    steps.push({
      text: `The courier rides to the restaurant, then to the customer. Their pings go from the Location Service to the Tracking Gateway (WebSocket), which keeps an open connection to the Customer App and pushes each new position to the map. The Customer App does not poll. The Order Service keeps the state moving: ASSIGNED, PICKED_UP, DELIVERED, each change written to Order Events (Kafka).`,
      nodes: [L.courier, L.loc, L.track, L.customer, L.orders],
      data: `ASSIGNED → PICKED_UP (${clock(o.pick)}) → DELIVERED (${clock(o.del)})\nws push: {"order": "ord_1", "lat": 28.6150, "lng": 77.2101, "etaMin": ${Math.max(1, Math.round(o.del - o.pick))}}`,
    })

    steps.push({
      text: `The scoreboard for all ${n} orders. Average time from tapping "Place order" to delivery: ${m1(s.avgTotal)} minutes; the slowest 1 in 10 took ${m1(s.p90)} or more. Couriers waited at the restaurant for the food ${m1(s.courierWait)} minutes on average (their time, wasted). Food waited for a courier ${m1(s.foodWait)} minutes on average (it cools, and the customer is angrier). The two are a trade: sending couriers early cuts the food's wait and grows the courier's; sending late does the opposite, and with too few couriers lateness grows for everyone.`,
      nodes: [L.orders, L.db, L.customer],
      data: `avg placed → delivered: ${m1(s.avgTotal)} min   slowest 1 in 10: ${m1(s.p90)} min\ncourier waits for food: ${m1(s.courierWait)} min   food waits for courier: ${m1(s.foodWait)} min\nlongest food wait: ${m1(late.arrive - late.ready)} min (order #${late.id + 1})\n${idx} orders, ${c} couriers, ${s.offers} offers, ${s.declines} declined`,
    })

    return {
      input: `${n} orders · ${c} couriers · ${strategy.split(':')[0].split(',')[0]}${dec ? ' · declines' : ''}`,
      steps,
    }
  },
}

export const foodDelivery: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'food-delivery',
  title: 'Food Delivery (Order, Dispatch and Live Tracking)',
  blurb: 'A three-sided marketplace: the order state machine, finding a courier near a kitchen, timing pickup to the food, and live tracking',
  guides: ['proximity-service', 'shortlong-polling-sse-websocket', 'scale-search-engine-at-doordash', 'scale-real-time-predictions-at-doordash'],
  takeaways: [
    'A delivery app joins three sides: a customer who wants food, a kitchen that cooks it, and a courier who carries it. Every design choice balances all three.',
    'Model the order as a state machine (PLACED, ACCEPTED, ASSIGNED, PICKED_UP, DELIVERED, CANCELLED) and change state with conditional updates, so two events can never both win.',
    'Find nearby couriers with a geo index kept in memory (Redis), fed by a ping every few seconds, not by scanning every courier.',
    'Sending the nearest courier at once wastes courier time: send them so they arrive when the food is ready, using the kitchen\'s prep time and the ride time.',
    'Offers get declined and ignored: set a timeout, try the next courier, and make "one order, one courier" a conditional write.',
    'Live tracking is a push: a WebSocket from a Tracking Gateway, fed by the courier\'s pings, never the customer app polling the database.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'order', label: 'Ordering' },
      { id: 'logistics', label: 'Logistics' },
      { id: 'live', label: 'Live location' },
    ],
    nodes: [
      { id: 'customer', label: L.customer, shape: 'ellipse', color: 'blue', group: null },
      { id: 'gateway', label: L.gateway, shape: 'rectangle', color: 'violet', group: 'order' },
      { id: 'orders', label: L.orders, shape: 'rectangle', color: 'violet', group: 'order' },
      { id: 'db', label: L.db, shape: 'rectangle', color: 'green', group: 'order' },
      { id: 'pay', label: L.pay, shape: 'rectangle', color: 'violet', group: 'order' },
      { id: 'rest', label: L.rest, shape: 'ellipse', color: 'blue', group: null },
      { id: 'events', label: L.events, shape: 'rectangle', color: 'yellow', group: 'logistics' },
      { id: 'dispatch', label: L.dispatch, shape: 'rectangle', color: 'orange', group: 'logistics' },
      { id: 'courier', label: L.courier, shape: 'ellipse', color: 'blue', group: null },
      { id: 'loc', label: L.loc, shape: 'rectangle', color: 'violet', group: 'live' },
      { id: 'index', label: L.index, shape: 'rectangle', color: 'red', group: 'live' },
      { id: 'track', label: L.track, shape: 'rectangle', color: 'violet', group: 'live' },
    ],
    edges: [
      { from: 'customer', to: 'gateway', label: 'place order, track', dashed: false },
      { from: 'gateway', to: 'orders', label: 'POST /orders', dashed: false },
      { from: 'orders', to: 'db', label: 'state: PLACED', dashed: false },
      { from: 'orders', to: 'pay', label: 'authorise card', dashed: false },
      { from: 'orders', to: 'rest', label: 'new order', dashed: false },
      { from: 'rest', to: 'orders', label: 'accept + prep time', dashed: false },
      { from: 'orders', to: 'events', label: 'OrderAccepted', dashed: false },
      { from: 'events', to: 'dispatch', label: 'find a courier', dashed: false },
      { from: 'dispatch', to: 'index', label: 'couriers near the kitchen', dashed: false },
      { from: 'dispatch', to: 'courier', label: 'offer (push)', dashed: false },
      { from: 'courier', to: 'dispatch', label: 'accept / decline', dashed: true },
      { from: 'dispatch', to: 'orders', label: 'courier assigned', dashed: false },
      { from: 'courier', to: 'orders', label: 'picked up, delivered', dashed: false },
      { from: 'courier', to: 'loc', label: 'GPS ping every 4 s', dashed: false },
      { from: 'loc', to: 'index', label: 'GEOADD', dashed: false },
      { from: 'loc', to: 'track', label: 'new position', dashed: false },
      { from: 'track', to: 'customer', label: 'live map', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'orders',
        name: 'orders',
        columns: [
          { name: 'id', type: 'uuid', pk: true, fk: null, nullable: false, unique: false },
          { name: 'customer_id', type: 'uuid', pk: false, fk: null, nullable: false, unique: false },
          { name: 'restaurant_id', type: 'uuid', pk: false, fk: 'restaurants.id', nullable: false, unique: false },
          { name: 'courier_id', type: 'uuid', pk: false, fk: 'couriers.id', nullable: true, unique: false },
          { name: 'state', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'total_paise', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'ready_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
          { name: 'idempotency_key', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'placed_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(customer_id, placed_at DESC): order history', '(state) WHERE state IN (\'ACCEPTED\', \'ASSIGNED\'): open orders'],
      },
      {
        id: 'order_events',
        name: 'order_events',
        columns: [
          { name: 'order_id', type: 'uuid', pk: true, fk: 'orders.id', nullable: false, unique: false },
          { name: 'seq', type: 'int', pk: true, fk: null, nullable: false, unique: false },
          { name: 'type', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'restaurants',
        name: 'restaurants',
        columns: [
          { name: 'id', type: 'uuid', pk: true, fk: null, nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'lat', type: 'double precision', pk: false, fk: null, nullable: false, unique: false },
          { name: 'lng', type: 'double precision', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'couriers',
        name: 'couriers',
        columns: [
          { name: 'id', type: 'uuid', pk: true, fk: null, nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [
      { from: 'restaurants', to: 'orders', kind: 'one-to-many', label: 'cooks' },
      { from: 'couriers', to: 'orders', kind: 'one-to-many', label: 'carries' },
      { from: 'orders', to: 'order_events', kind: 'one-to-many', label: 'has history' },
    ],
  },
  explanation: {
    title: 'Food Delivery (Order, Dispatch and Live Tracking)',
    summary:
      'A food delivery app is a three-sided marketplace: customers order, restaurants cook, couriers carry. The order is a state machine saved in a database. When a kitchen accepts it, an event reaches a Dispatch Service that finds free couriers near the kitchen in a geo index, chooses one, and sends an offer that can be declined. Couriers send their position every few seconds, and a WebSocket gateway pushes it to the customer\'s map. The hard part is timing: a courier who arrives too early wastes time, and one who arrives late lets the food go cold.',
    sections: [
      {
        heading: 'Overview',
        body: 'Three people use the app at once. A customer orders. A restaurant cooks and hands over a bag. A courier picks it up and rides it to the customer. The system must keep all three informed and fair.\n\nThe simulator runs a small city: 6 restaurants, orders placed in 12 minutes, food that takes 10 to 20 minutes. With 18 orders and 8 couriers, sending the nearest courier the moment each order is placed gave an average of 40.3 minutes from tap to door. The slowest 1 in 10 orders took 62.8 minutes or more, couriers waited 2.5 minutes for the food and food waited 12.3 minutes for a courier. Switching to "just in time" cut the average to 39.3 minutes, the slowest 1 in 10 to 54.8, and couriers\' waiting to 0.1. With 20 couriers, just in time cut courier waiting from 8.1 minutes to 0.2 but added 1.1 minutes to the average (28.2 to 29.3). In the lunch rush with 12 couriers it was slower overall (52.0 vs 46.1 minutes), because when couriers are scarce you cannot afford to hold them back.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Customers browse restaurants near them, order, pay and watch the order on a map.\n- Restaurants accept or reject an order and say how long it will take.\n- Couriers get offers, accept or decline, and are guided to the restaurant and the customer.\n- Every order ends in DELIVERED or CANCELLED, never in limbo.\n\nHow well it must do it:\n- Never charge twice, and never give one order to two couriers.\n- Show the courier\'s position within a few seconds.\n- Keep working at the dinner peak, about 3 times the average.\n- A dead Dispatch Service must not stop people placing orders.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Orders: 2 million a day ÷ 86,400 s = about 23 a second. A dinner peak of 3× is about 69 a second.\n- Order events: about 8 per order (placed, accepted, assigned, picked up, delivered, and so on) × 2 million = 16 million a day, about 185 a second.\n- Couriers online at the peak: say 200k. One position ping every 4 s means 200k ÷ 4 = 50k writes a second. That is the biggest load in the system, and it is why pings go to Redis and not to PostgreSQL.\n- Ping size: about 40 bytes (courier id, latitude, longitude, time) × 50k = about 2 MB a second.\n- Location index: 200k couriers × about 50 bytes = about 10 MB. It fits in one Redis server\'s memory, and it is split by city for load and for failure.\n- Simulator, 8 couriers in one city: 8 ÷ 4 = 2 writes a second.',
      },
      {
        heading: 'Step by step',
        body: '1. The Customer App sends POST /orders to the API Gateway, which passes it to the Order Service.\n2. The Order Service saves the order as PLACED in the Orders DB (PostgreSQL) and asks the Payment Service to authorise the card.\n3. The Order Service sends the order to the Restaurant Tablet. The kitchen accepts and gives a prep time.\n4. The Order Service marks it ACCEPTED and writes OrderAccepted to Order Events (Kafka).\n5. The Dispatch Service reads the event and asks the Courier Location Index (Redis) for free couriers near the kitchen.\n6. It chooses one and sends an offer to the Courier App. On accept, the Order Service records the courier and the state ASSIGNED.\n7. The Courier App sends a ping every 4 seconds to the Location Service, which updates the Courier Location Index (Redis) and the Tracking Gateway (WebSocket).\n8. The Tracking Gateway (WebSocket) pushes the position to the Customer App. The courier\'s taps for picked up and delivered move the order on.',
      },
      {
        heading: 'Components',
        body: '- Customer App: browse, order, pay, watch the courier.\n- API Gateway: one entry point; checks the login and passes requests on.\n- Order Service: owns the order and its state machine.\n- Orders DB (PostgreSQL): the source of truth for orders; a transaction per state change.\n- Payment Service: authorises the card at order time and captures the money at delivery.\n- Restaurant Tablet: where the kitchen accepts, rejects and sets the prep time.\n- Order Events (Kafka): a log of order events that Dispatch, notifications and analytics each read.\n- Dispatch Service: decides which courier gets which order and when.\n- Courier App: shows offers, sends GPS pings, and records pickup and delivery.\n- Location Service: receives pings and fans them out.\n- Courier Location Index (Redis): couriers\' latest positions in a geo index, for "who is near here?".\n- Tracking Gateway (WebSocket): holds open connections to customers and pushes positions.',
      },
      {
        heading: 'Key decisions',
        body: '- Order as a state machine. Each change is a conditional update (`WHERE state = \'ACCEPTED\'`), so a late or repeated event does nothing. One order, one courier is `WHERE courier_id IS NULL`.\n- Dispatch by event, not by call. The Order Service writes to Kafka and returns. If Dispatch is down, orders still land and are matched when it comes back.\n- Nearest at once or just in time. Nearest at once is simple. Just in time sends the courier when ride time equals time left until the food is ready. It needs a good prep time, and it needs spare couriers.\n- Batch matching. Collect orders for 30 seconds and pair them with couriers together, so one courier is not given the good order while another order has no one. In the simulator, batching changed little (46.4 vs 46.1 minutes in the lunch rush with 12 couriers); real systems batch to also stack two orders on one courier.\n- Declines and timeouts. An offer has about 30 seconds. After a decline or timeout, offer to the next courier and remember who declined. With 3 in 10 declined, 18 orders needed 10 declines.\n- Push, not poll, for tracking. A WebSocket carries a few bytes per ping. Polling every 2 seconds from every customer would be a read storm.',
      },
      {
        heading: 'Scaling and failure',
        body: '- More orders: shard the Orders DB by city or by order id; orders rarely cross cities.\n- Pings: split the Courier Location Index by city (or by geohash prefix). A geohash is a short text code for a map cell; a 6-character one is about 1.2 km × 0.6 km. Search the courier\'s cell and its neighbours.\n- A dead Dispatch worker: an offer that gets no answer in 30 seconds times out and goes to the next courier. An order stuck in ACCEPTED too long is picked up by a sweeper job.\n- A courier phone loses signal: their last ping gets old. Drop couriers whose ping is older than 30 seconds from the index.\n- Kitchen is late or never accepts: time out the order and refund the hold.\n- Duplicate taps: the Idempotency-Key on POST /orders makes a second tap return the first order.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How do you stop two couriers being given the same order?\n- What if no couriers are free at the dinner peak?\n- How do you decide when to send the courier, and what if the prep time is wrong?\n- How would you show an estimated arrival time?\n- How do you track 200k couriers without melting the database?\n- How would you stack two orders on one courier?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Claim an order for one courier',
        language: 'javascript',
        source: `// The database decides the winner. Only one UPDATE can change a row that still has no courier.
async function assign(db, orderId, courierId) {
  const { rowCount } = await db.query(
    \`UPDATE orders SET courier_id = $2, state = 'ASSIGNED'
      WHERE id = $1 AND courier_id IS NULL AND state = 'ACCEPTED'\`,
    [orderId, courierId],
  )
  return rowCount === 1 // false: someone else got it first, try the next courier
}`,
        versions: [
          {
            language: 'java',
            source: `boolean assign(Connection db, String orderId, String courierId) throws SQLException {
  var sql = "UPDATE orders SET courier_id = ?, state = 'ASSIGNED' "
          + "WHERE id = ? AND courier_id IS NULL AND state = 'ACCEPTED'";
  try (var st = db.prepareStatement(sql)) {
    st.setString(1, courierId);
    st.setString(2, orderId);
    return st.executeUpdate() == 1; // false: someone else got it first
  }
}`,
          },
          {
            language: 'python',
            source: `def assign(db, order_id, courier_id):
    cur = db.execute(
        "UPDATE orders SET courier_id = %s, state = 'ASSIGNED' "
        "WHERE id = %s AND courier_id IS NULL AND state = 'ACCEPTED'",
        (courier_id, order_id),
    )
    return cur.rowcount == 1  # False: someone else got it first`,
          },
        ],
      },
      {
        title: 'Offer to couriers, nearest first, with a timeout',
        language: 'javascript',
        source: `// Ask Redis for free couriers near the kitchen (nearest first), offer one at a time.
async function dispatch(order, redis, offer) {
  const tried = new Set()
  for (let round = 0; round < 5; round++) {
    const near = await redis.geosearch('couriers', { longitude: order.lng, latitude: order.lat },
      { radius: 3, unit: 'km' }, 'ASC', { COUNT: 10 })
    const next = near.find((id) => !tried.has(id) && isFree(id))
    if (!next) break
    tried.add(next)
    if (await offer(next, order, 30_000)) return next // accepted within 30 s
  }
  return null // no courier: widen the radius, raise the pay, or tell the customer
}`,
      },
      {
        title: 'Send the courier just in time',
        language: 'javascript',
        source: `// Leave when ride time is about equal to the time left until the food is ready.
function sendAt(order, courier, ridersKmPerMin = 0.4) {
  const rideMin = manhattanKm(courier, order.restaurant) / ridersKmPerMin
  return order.readyAt - rideMin - 0.5 // 30 s of slack
}
const due = (order, courier, now) => now >= sendAt(order, courier)`,
      },
    ],
    related: ['Uber surge pricing', 'Proximity service', 'Ticket booking', 'Kafka', 'WebSocket scaling'],
  },
  simulator,
}
