import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// One online shop (catalog, orders, payments) built three ways. Assumptions, stated so the numbers
// can be checked:
//   normal traffic 1,000 requests a second: 90% browsing the catalog, 10% checking out
//   a monolith instance handles 500 requests a second in 2 GB; a service instance 1,000 a second in 0.5 GB
//   every service runs at least 2 instances, so one can fail
//   each part is up 99.9% of the time; a call over the network inside a data centre adds about 1 ms
//   one deploy of the whole monolith takes 30 minutes; teams are about 8 people

const NORMAL = 1000
const BROWSE = 0.9
const CHECKOUT = 100 // the other 10% of 1,000
const MONO_RPS = 500
const MONO_GB = 2
const SVC_RPS = 1000
const SVC_GB = 0.5
const MIN = 2
const UP = 0.999
const HOP_MS = 1
const DEPLOY_MIN = 30
const TEAM = 8

const STYLES = ['Monolith', 'Modular monolith', 'Microservices']
const TEAMS = ['5 engineers', '40 engineers', '200 engineers']
const SCENARIOS = ['A normal checkout', 'Big sale: browsing ×10', 'A memory leak in payments', 'Change a field orders and payments share']

const minutesDown = (availability: number) => (1 - availability) * 30 * 24 * 60 // in a 30-day month

export function capacity(style: number, browseFactor: number) {
  const browse = NORMAL * BROWSE * browseFactor
  const checkout = CHECKOUT
  if (style < 2) {
    const n = Math.max(MIN, Math.ceil((browse + checkout) / MONO_RPS))
    return { total: browse + checkout, lines: [`monolith × ${n} (${MONO_GB} GB each) = ${n * MONO_GB} GB`], gb: n * MONO_GB }
  }
  const catalog = Math.max(MIN, Math.ceil(browse / SVC_RPS))
  const orders = Math.max(MIN, Math.ceil(checkout / SVC_RPS))
  const payments = Math.max(MIN, Math.ceil(checkout / SVC_RPS))
  const n = catalog + orders + payments
  return {
    total: browse + checkout,
    lines: [`catalog × ${catalog}`, `orders × ${orders}`, `payments × ${payments}`, `${n} instances × ${SVC_GB} GB = ${n * SVC_GB} GB`],
    gb: n * SVC_GB,
  }
}

const simulator: Simulator = {
  fields: [
    { id: 'style', label: 'Architecture', options: STYLES },
    { id: 'team', label: 'Team size', options: TEAMS },
    { id: 'scenario', label: 'What happens', options: SCENARIOS },
  ],
  defaults: { style: STYLES[2], team: TEAMS[1], scenario: SCENARIOS[1] },
  run(values) {
    const style = Math.max(0, STYLES.indexOf(values.style))
    const people = Number((TEAMS.includes(values.team) ? values.team : TEAMS[1]).split(' ')[0])
    const scenario = Math.max(0, SCENARIOS.indexOf(values.scenario))
    const mono = style < 2
    const teams = Math.max(1, Math.round(people / TEAM))
    const steps: Trace['steps'] = []

    steps.push({
      text: mono
        ? `The Shopper's Mobile App calls the Mobile BFF, a small backend made for that app, through the API Gateway. Behind it is one Monolith App: one codebase, one build, one process, ${style === 1 ? 'split inside into modules that may only call each other through their public functions' : 'where any code can call any other code'}. All of it uses one Shared Database.`
        : `The Shopper's Mobile App calls the Mobile BFF, a small backend made for that app, through the API Gateway. Behind it are three Microservices, each a separate program with its own team, its own deploys and its own database: the Catalog Service, the Order Service and the Payment Service.`,
      nodes: mono
        ? ['Shopper', 'Mobile App', 'Mobile BFF', 'API Gateway', 'Monolith App', 'Shared Database']
        : ['Shopper', 'Mobile App', 'Mobile BFF', 'API Gateway', 'Catalog Service', 'Order Service', 'Payment Service'],
      data: mono
        ? `shop/\n  catalog/   ${style === 1 ? 'public: findProduct(), reserveStock()' : 'any file imports any other'}\n  orders/    ${style === 1 ? 'public: placeOrder()' : ''}\n  payments/  ${style === 1 ? 'public: charge()' : ''}\n→ one build: shop.jar (or one Node app), one database`
        : `catalog-service  → catalog DB   (team A)\norder-service    → orders DB    (team B)\npayment-service  → payments DB  (team C)\ntalk over HTTP or gRPC, and events on Kafka`,
    })

    if (scenario === 0) {
      if (mono) {
        steps.push({
          text: `Checkout: the Orders Module calls the Catalog Module to reserve stock and the Payments Module to charge, as plain function calls inside one process (nanoseconds each). All three write in one database transaction: either everything is saved or nothing is.`,
          nodes: ['Monolith App', 'Orders Module', 'Catalog Module', 'Payments Module', 'Shared Database'],
          data: `BEGIN;\n  UPDATE stock SET reserved = reserved + 1 WHERE sku = 'MUG-01';\n  INSERT INTO orders (id, status) VALUES (91, 'paid');\n  INSERT INTO payments (order_id, amount) VALUES (91, 499);\nCOMMIT;   -- all or nothing`,
        })
        steps.push({
          text: `Checkout depends on one program being up. At 99.9% that is about ${minutesDown(UP).toFixed(0)} minutes down a month. No network hops between parts, no partial failures to handle.`,
          nodes: ['Monolith App'],
          data: `availability: 99.9% → ${minutesDown(UP).toFixed(1)} min down in 30 days\nextra latency between parts: ~0 ms`,
        })
      } else {
        const chain = UP ** 3
        steps.push({
          text: `Checkout: the Order Service calls the Catalog Service to reserve stock and the Payment Service to charge, over the network (about ${HOP_MS} ms a call). Each writes its own database, so there is no transaction across them: if the charge fails after stock was reserved, the Order Service must undo the reservation itself (a saga).`,
          nodes: ['Order Service', 'Catalog Service', 'Payment Service', 'Catalog DB', 'Orders DB', 'Payments DB'],
          data: `POST catalog/reservations  {sku:"MUG-01"}   → 201   (+${HOP_MS} ms)\nPOST payments/charges      {order:91, ₹499}  → 402 declined\nDELETE catalog/reservations/77               → undo  (compensation)`,
        })
        steps.push({
          text: `Checkout now needs the gateway, the Order Service and the Payment Service all up at once: 0.999 × 0.999 × 0.999 = ${(chain * 100).toFixed(2)}%, about ${minutesDown(chain).toFixed(0)} minutes down a month, three times the monolith's. You win it back with retries, timeouts and an Event Bus (Kafka) so parts can catch up later instead of failing together.`,
          nodes: ['API Gateway', 'Order Service', 'Payment Service', 'Event Bus (Kafka)'],
          data: `3 parts in a row: ${(chain * 100).toFixed(2)}% → ${minutesDown(chain).toFixed(1)} min down in 30 days\n1 part:            99.90% → ${minutesDown(UP).toFixed(1)} min`,
        })
      }
    } else if (scenario === 1) {
      const normal = capacity(style, 1)
      const sale = capacity(style, 10)
      steps.push({
        text: `A sale makes browsing 10 times busier: ${(NORMAL * BROWSE).toLocaleString('en-US')} → ${(NORMAL * BROWSE * 10).toLocaleString('en-US')} requests a second, while checkout stays at ${CHECKOUT}. Total: ${sale.total.toLocaleString('en-US')} a second.`,
        nodes: ['Shopper', 'API Gateway'],
        data: `browse   ${NORMAL * BROWSE} → ${NORMAL * BROWSE * 10} /s\ncheckout ${CHECKOUT} → ${CHECKOUT} /s`,
      })
      steps.push(mono
        ? {
            text: `A monolith scales as one piece: to handle more browsing you run more copies of everything, payments code included. ${sale.total.toLocaleString('en-US')} ÷ ${MONO_RPS} = ${Math.ceil(sale.total / MONO_RPS)} copies of ${MONO_GB} GB: ${sale.gb} GB, up from ${normal.gb} GB. Simple, and often fine, but the Shared Database now takes every request.`,
            nodes: ['Monolith App', 'Shared Database'],
            data: `normal: ${normal.lines.join(', ')}\nsale:   ${sale.lines.join(', ')}`,
          }
        : {
            text: `Only the Catalog Service needs more copies. ${(NORMAL * BROWSE * 10).toLocaleString('en-US')} ÷ ${SVC_RPS.toLocaleString('en-US')} = ${Math.ceil((NORMAL * BROWSE * 10) / SVC_RPS)} catalog instances; orders and payments stay at ${MIN} each. ${sale.gb} GB in all, up from ${normal.gb} GB, and the Catalog DB takes the load without touching the Orders DB.`,
            nodes: ['Catalog Service', 'Catalog DB', 'Order Service', 'Payment Service'],
            data: `normal: ${normal.lines.join(', ')}\nsale:   ${sale.lines.join(', ')}\nmonolith would need: ${capacity(0, 10).lines[0]}`,
          })
    } else if (scenario === 2) {
      steps.push(mono
        ? {
            text: `A bug in the payments code leaks memory. Payments runs inside the same process as everything else, so when that process runs out of memory, it dies, and browsing and orders die with it. Every copy runs the same code, so they all fail the same way. The whole shop is down until a fix is deployed.${style === 1 ? ' Modules keep code tidy; they don\'t keep a crash in.' : ''}`,
            nodes: ['Monolith App', 'Payments Module', 'Catalog Module', 'Orders Module'],
            data: `payments leaks 50 MB a minute → process at 2 GB → killed (out of memory)\nbrowse: ✕   orders: ✕   payments: ✕`,
          }
        : {
            text: `The leak is in the Payment Service, a separate process. Its instances restart over and over, but the Catalog Service and Order Service run on. Shoppers can still browse and place orders; the Order Service saves them as "awaiting payment" and the Event Bus (Kafka) holds the payment requests until payments is fixed.`,
            nodes: ['Payment Service', 'Catalog Service', 'Order Service', 'Event Bus (Kafka)'],
            data: `payment-service: restarting (out of memory)\nbrowse: ✓   orders: ✓ (status "awaiting payment")   payments: ✕\nKafka topic payments.requested: requests wait here until payments is back`,
          })
    } else {
      steps.push(mono
        ? {
            text: `Orders and payments both read the order status, and you rename "paid" to "captured". In ${style === 1 ? 'a modular monolith the status is part of the orders module\'s public interface, so the change is visible and reviewed, but it' : 'a monolith it'} is one commit: the compiler or tests find every use, and one deploy ships it with the database migration.`,
            nodes: ['Orders Module', 'Payments Module', 'Shared Database'],
            data: `1 pull request: rename in orders/, payments/, and the migration\n1 deploy (${DEPLOY_MIN} min)\nUPDATE orders SET status = 'captured' WHERE status = 'paid';`,
          }
        : {
            text: `The Payment Service reads the status from Order Service events, and other teams may read them too. You can't change both at once, so you expand, then contract: 1) Order Service sends both "paid" and "captured"; 2) every reader moves to "captured"; 3) Order Service stops sending "paid". Three deploys by two teams, over days.`,
            nodes: ['Order Service', 'Event Bus (Kafka)', 'Payment Service'],
            data: `v1 event: { "status": "paid" }\nv2 event: { "status": "paid", "state": "captured" }   ← expand\n... all readers use "state" ...\nv3 event: { "state": "captured" }                      ← contract`,
          })
    }

    const deploysADay = Math.floor((8 * 60) / DEPLOY_MIN)
    steps.push(mono
      ? {
          text: `With ${people} engineers (about ${teams} team${teams > 1 ? 's' : ''}), everyone ships through one build. A ${DEPLOY_MIN}-minute deploy allows at most ${deploysADay} deploys in an 8-hour day${teams > deploysADay ? `, fewer than the ${teams} teams who want one, so changes queue up and get bundled into risky releases` : ', which is plenty'}.${people <= 40 ? ' At this size a monolith is usually the faster choice.' : ''}`,
          nodes: ['Monolith App'],
          data: `teams: ${teams} · deploy slots a day: ${deploysADay}\n${style === 1 ? 'module boundaries checked in CI (e.g. no import from orders/internal)' : 'boundaries: by convention only'}`,
        }
      : {
          text: `With ${people} engineers (about ${teams} team${teams > 1 ? 's' : ''}), each team owns and deploys its service whenever it is ready. ${people <= 5 ? `But 5 people now run 3 services, 3 databases, a gateway and Kafka: more pipelines, dashboards and on-call than product work. Start with a modular monolith.` : `That independence is what microservices buy: the cost is the network, the extra operations work and consistency across databases.`}`,
          nodes: ['Catalog Service', 'Order Service', 'Payment Service'],
          data: `teams: ${teams} · each deploys on its own\nper service: a pipeline, dashboards, alerts, on-call, a database`,
        })

    return { input: `${STYLES[style]} · ${people} engineers · ${SCENARIOS[scenario]}`, steps }
  },
}

export const monolithMicroservices: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'monolith-microservices',
  title: 'Monolith vs Microservices',
  blurb: 'One app or many services: monoliths, modular monoliths, SOA, microservices and backends for frontends, and when each one pays off',
  guides: [],
  takeaways: [
    'A monolith is one deployable program; a microservice architecture is many small programs, each owning one business area and its own database.',
    'A modular monolith keeps one deployable but splits the code into modules with public interfaces: most of the clarity of services without the network.',
    'Microservices let teams deploy and scale parts on their own, and keep one part\'s crash from taking the rest down.',
    'They cost network calls, partial failures, no transactions across databases, and much more operations work: three parts in a row at 99.9% are up only 99.7% together.',
    'Start with a (modular) monolith; split out a service when one part needs to scale, deploy, fail or be owned separately.',
    'A backend for frontend (BFF) is a small backend per client app, shaping data for that app so the phone doesn\'t call five services.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'mono', label: 'Monolith: one deployable' },
      { id: 'micro', label: 'Microservices: one deployable each' },
    ],
    nodes: [
      { id: 'shopper', label: 'Shopper', shape: 'ellipse', color: 'blue', group: null },
      { id: 'app', label: 'Mobile App', shape: 'rectangle', color: 'blue', group: null },
      { id: 'bff', label: 'Mobile BFF', shape: 'rectangle', color: 'violet', group: null },
      { id: 'gw', label: 'API Gateway', shape: 'rectangle', color: 'violet', group: null },
      { id: 'mono', label: 'Monolith App', shape: 'rectangle', color: 'violet', group: 'mono' },
      { id: 'mcat', label: 'Catalog Module', shape: 'rectangle', color: 'violet', group: 'mono' },
      { id: 'mord', label: 'Orders Module', shape: 'rectangle', color: 'violet', group: 'mono' },
      { id: 'mpay', label: 'Payments Module', shape: 'rectangle', color: 'violet', group: 'mono' },
      { id: 'mdb', label: 'Shared Database', shape: 'rectangle', color: 'green', group: 'mono' },
      { id: 'cat', label: 'Catalog Service', shape: 'rectangle', color: 'violet', group: 'micro' },
      { id: 'ord', label: 'Order Service', shape: 'rectangle', color: 'violet', group: 'micro' },
      { id: 'pay', label: 'Payment Service', shape: 'rectangle', color: 'violet', group: 'micro' },
      { id: 'catdb', label: 'Catalog DB', shape: 'rectangle', color: 'green', group: 'micro' },
      { id: 'orddb', label: 'Orders DB', shape: 'rectangle', color: 'green', group: 'micro' },
      { id: 'paydb', label: 'Payments DB', shape: 'rectangle', color: 'green', group: 'micro' },
      { id: 'bus', label: 'Event Bus (Kafka)', shape: 'rectangle', color: 'yellow', group: 'micro' },
    ],
    edges: [
      { from: 'shopper', to: 'app', label: 'taps', dashed: false },
      { from: 'app', to: 'bff', label: 'one call per screen', dashed: false },
      { from: 'bff', to: 'gw', label: 'HTTPS', dashed: false },
      { from: 'gw', to: 'mono', label: 'option A', dashed: false },
      { from: 'mono', to: 'mcat', label: 'function call', dashed: false },
      { from: 'mono', to: 'mord', label: 'function call', dashed: false },
      { from: 'mono', to: 'mpay', label: 'function call', dashed: false },
      { from: 'mord', to: 'mdb', label: 'one transaction', dashed: false },
      { from: 'mcat', to: 'mdb', label: 'SQL', dashed: false },
      { from: 'mpay', to: 'mdb', label: 'SQL', dashed: false },
      { from: 'gw', to: 'cat', label: 'option B', dashed: false },
      { from: 'gw', to: 'ord', label: 'option B', dashed: false },
      { from: 'ord', to: 'cat', label: 'HTTP: reserve stock', dashed: false },
      { from: 'ord', to: 'pay', label: 'HTTP: charge', dashed: false },
      { from: 'cat', to: 'catdb', label: 'owns', dashed: false },
      { from: 'ord', to: 'orddb', label: 'owns', dashed: false },
      { from: 'pay', to: 'paydb', label: 'owns', dashed: false },
      { from: 'ord', to: 'bus', label: 'OrderPlaced', dashed: true },
      { from: 'bus', to: 'pay', label: 'events', dashed: true },
    ],
  },
  database: null,
  explanation: {
    title: 'Monolith vs Microservices',
    summary:
      'A monolith is one program: one codebase, one build, one deploy, usually one database. It is the simplest way to start, and parts call each other as plain functions inside one transaction. Microservices split the system into small programs, each owning one business area and its own data, deployed and scaled on its own. That buys team independence, separate scaling and crash isolation, and costs network calls, partial failures, consistency across databases and a lot of operations work. A modular monolith sits in between: one deployable with strict modules inside. Service-oriented architecture (SOA) is the older, enterprise version of services, often joined by a central bus.',
    sections: [
      {
        heading: 'Overview',
        body: 'The example: an online shop with a catalog, orders and payments, used through a mobile app.\n\n- **Monolith**: all three in one program and one database.\n- **Modular monolith**: still one program, but catalog, orders and payments are modules that only use each other\'s public functions.\n- **Microservices**: three programs, three databases, talking over HTTP and Kafka.\n\nThe simulator runs a checkout, a 10× sale, a memory leak and a shared-field change for each, with team sizes of 5, 40 and 200.',
      },
      {
        heading: 'Requirements',
        body: '- Ship changes often without breaking other teams.\n- Scale the busy part (browsing) without paying for the rest.\n- Keep one part\'s failure from taking down everything.\n- Keep an order, its stock and its payment consistent.\n- Keep operations work (deploys, monitoring, on-call) manageable for the team you have.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Normal: 1k requests a second, 90% browsing, 10% checkout.\n- Monolith: 500 a second per 2 GB copy → 2 copies (4 GB). A sale (browsing ×10, 9.1k a second) needs 19 copies: 38 GB.\n- Microservices: 1k a second per 0.5 GB instance, at least 2 each → 6 instances (3 GB). The sale needs 9 catalog + 2 + 2 = 13 instances: 6.5 GB.\n- Availability: one part at 99.9% is down about 43 minutes a month; three in a row (0.999³ = 99.7%) about 130 minutes.',
      },
      {
        heading: 'Step by step',
        body: '1. The Shopper uses the Mobile App, which calls the Mobile BFF.\n2. The Mobile BFF calls the API Gateway, which routes to the backend.\n3. Monolith: the Monolith App runs the Catalog Module, Orders Module and Payments Module in one process, with one transaction on the Shared Database.\n4. Microservices: the Order Service calls the Catalog Service and Payment Service over the network.\n5. Each service owns its database: Catalog DB, Orders DB, Payments DB.\n6. The Event Bus (Kafka) carries events like OrderPlaced so services can react later.',
      },
      {
        heading: 'Components',
        body: '- Shopper: the customer.\n- Mobile App: the phone app.\n- Mobile BFF: a backend for frontend, made for the mobile app; it combines calls and shapes data for small screens.\n- API Gateway: one entry point that routes, authenticates and rate-limits.\n- Monolith App: the whole shop as one deployable program.\n- Catalog Module: products and stock, inside the monolith.\n- Orders Module: carts and orders, inside the monolith.\n- Payments Module: charges and refunds, inside the monolith.\n- Shared Database: one database for every module.\n- Catalog Service: products and stock as its own program.\n- Order Service: orders as its own program; runs the checkout steps.\n- Payment Service: charges as its own program.\n- Catalog DB: owned by the Catalog Service only.\n- Orders DB: owned by the Order Service only.\n- Payments DB: owned by the Payment Service only.\n- Event Bus (Kafka): carries events between services.',
      },
      {
        heading: 'Key decisions',
        body: '- Start as a monolith, ideally modular. Split when a part needs its own scaling, deploys, failure isolation or team.\n- Split by business capability (catalog, orders), never by technical layer (a "database service").\n- One database per service: no service reads another\'s tables.\n- Synchronous HTTP or gRPC for questions that need an answer now; events for "this happened".\n- A BFF per client type when apps need very different data.',
      },
      {
        heading: 'Scaling and failure',
        body: '- A distributed monolith: services that must deploy together or share a database. All the costs, none of the benefits.\n- Chains of synchronous calls multiply failure: use timeouts, retries with backoff, circuit breakers.\n- No transaction across services: use sagas and the outbox pattern.\n- Debugging across services needs request IDs and distributed tracing.\n- A monolith with a hot database: add caching, read replicas, then split the busiest part out.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- When would you not use microservices?\n- How do you split a monolith, and in what order?\n- How do you keep data consistent across services?\n- What is a distributed monolith?\n- SOA vs microservices?\n- Why a BFF instead of one API for every client?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'A modular monolith: modules with public interfaces',
        language: 'javascript',
        source: `// shop/catalog/index.js: the ONLY file other modules may import from catalog
export { findProduct, reserveStock } from './internal/stock.js'

// shop/orders/index.js
import { reserveStock } from '../catalog/index.js'      // ✓ public interface
// import { stockTable } from '../catalog/internal/db.js'  ✗ blocked by the lint rule below
import { charge } from '../payments/index.js'

export async function placeOrder(db, { userId, sku, amount }) {
  return db.transaction(async (tx) => {                   // one database, one transaction
    await reserveStock(tx, sku)
    const order = await tx.insert('orders', { userId, sku, status: 'pending' })
    await charge(tx, { orderId: order.id, amount })
    return tx.update('orders', order.id, { status: 'paid' })
  })
}

// eslint.config.js: make the boundary a rule, not a habit
// 'no-restricted-imports': ['error', { patterns: ['*/catalog/internal/*', '*/payments/internal/*'] }]`,
        versions: [
          {
            language: 'java',
            source: `// Spring Modulith: each top-level package is a module; only its root package is public.
// com.shop.catalog         (public: CatalogApi)
// com.shop.catalog.internal (hidden from other modules)
package com.shop.orders;

import com.shop.catalog.CatalogApi;      // ✓ allowed
import com.shop.payments.PaymentsApi;    // ✓ allowed
import org.springframework.transaction.annotation.Transactional;

@Service
class OrderService {
  private final CatalogApi catalog;
  private final PaymentsApi payments;
  OrderService(CatalogApi c, PaymentsApi p) { catalog = c; payments = p; }

  @Transactional                         // one database transaction for all three
  Order place(String sku, long amount) {
    catalog.reserveStock(sku);
    var order = orders.save(new Order(sku, "pending"));
    payments.charge(order.id(), amount);
    return order.markPaid();
  }
}

// A test fails the build if any module reaches into another's internals:
// ApplicationModules.of(ShopApplication.class).verify();`,
          },
        ],
      },
      {
        title: 'The same checkout across microservices',
        language: 'javascript',
        source: `// order-service: the steps are network calls, and each can fail on its own.
const CATALOG = 'http://catalog-service', PAYMENTS = 'http://payment-service'
const call = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(2000) })  // never wait forever

export async function placeOrder({ userId, sku, amount }) {
  const order = await ordersDb.insert({ userId, sku, status: 'pending' })   // our own database only
  const hold = await call(\`\${CATALOG}/reservations\`, { sku, orderId: order.id })
  if (!hold.ok) return ordersDb.update(order.id, { status: 'out_of_stock' })
  const paid = await call(\`\${PAYMENTS}/charges\`, { orderId: order.id, amount })
  if (!paid.ok) {
    const { id } = await hold.json()
    await fetch(\`\${CATALOG}/reservations/\${id}\`, { method: 'DELETE' })    // compensate: undo the hold
    return ordersDb.update(order.id, { status: 'payment_failed' })
  }
  await ordersDb.update(order.id, { status: 'paid' })
  await outbox.add('OrderPlaced', { orderId: order.id })                     // published to Kafka later
}`,
        versions: [
          {
            language: 'java',
            source: `@Service
class OrderService {
  private final RestClient catalog = RestClient.create("http://catalog-service");
  private final RestClient payments = RestClient.create("http://payment-service");

  Order place(String sku, long amount) {
    Order order = orders.save(new Order(sku, "pending"));          // our database only
    Reservation hold;
    try {
      hold = catalog.post().uri("/reservations").body(Map.of("sku", sku, "orderId", order.id()))
                    .retrieve().body(Reservation.class);
    } catch (RestClientException e) { return orders.save(order.withStatus("out_of_stock")); }
    try {
      payments.post().uri("/charges").body(Map.of("orderId", order.id(), "amount", amount))
              .retrieve().toBodilessEntity();
    } catch (RestClientException e) {
      catalog.delete().uri("/reservations/{id}", hold.id()).retrieve().toBodilessEntity(); // compensate
      return orders.save(order.withStatus("payment_failed"));
    }
    outbox.add("OrderPlaced", order.id());
    return orders.save(order.withStatus("paid"));
  }
}`,
          },
        ],
      },
      {
        title: 'A backend for frontend: one call per screen',
        language: 'javascript',
        source: `// mobile-bff: the order screen needs data from three services.
// The phone makes ONE call on a slow network; the BFF makes three fast ones in the data centre.
app.get('/screens/order/:id', async (req, res) => {
  const order = await get(\`http://order-service/orders/\${req.params.id}\`)
  const [product, payment] = await Promise.all([
    get(\`http://catalog-service/products/\${order.sku}\`),
    get(\`http://payment-service/payments?orderId=\${order.id}\`),
  ])
  res.json({                         // only what this screen shows, shaped for it
    title: product.name,
    thumb: product.images.small,     // the web BFF would send images.large
    status: order.status,
    paid: payment.amount / 100,
  })
})`,
        versions: [
          {
            language: 'java',
            source: `@RestController
class OrderScreen {
  @GetMapping("/screens/order/{id}")
  Map<String, Object> order(@PathVariable long id) throws Exception {
    Order order = orders.get(id);
    var product = CompletableFuture.supplyAsync(() -> catalog.product(order.sku()));
    var payment = CompletableFuture.supplyAsync(() -> payments.forOrder(order.id()));
    return Map.of(
      "title", product.get().name(),
      "thumb", product.get().images().small(),
      "status", order.status(),
      "paid", payment.get().amount() / 100.0);
  }
}`,
          },
        ],
      },
    ],
    related: ['Saga and transactional outbox', 'API gateway', 'Service discovery'],
  },
  simulator,
}
