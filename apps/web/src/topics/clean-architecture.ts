import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// One feature, "cancel an order", written two ways: a classic layered app (controller → service →
// repository, where the service imports the database code) and a clean / hexagonal app (the domain
// and use cases in the middle, ports as interfaces, adapters outside). The order is ₹480.
// The rule: a placed order gets a full refund; once the kitchen is preparing it, 50% (the food is
// already being made); once it is out for delivery it can't be cancelled.

const AMOUNT = 480
const STYLES = ['Layered (controller → service → repository)', 'Clean / hexagonal (ports and adapters)']
const PLACES = ['In the Order entity (rich model)', 'In the service (anemic model)', 'In the controller']
const STATUSES = ['placed', 'preparing', 'out for delivery']
const CHANGES = ['Nothing: just cancel', 'Also cancel from a Kafka consumer', 'Move from Postgres to DynamoDB', 'Unit-test the cancel rule']

export function refund(status: string) {
  if (status === 'placed') return { ok: true, amount: AMOUNT, why: 'nothing cooked yet: full refund' }
  if (status === 'preparing') return { ok: true, amount: AMOUNT / 2, why: 'the kitchen has started: 50% refund' }
  return { ok: false, amount: 0, why: 'already out for delivery: can\'t cancel' }
}

const simulator: Simulator = {
  fields: [
    { id: 'style', label: 'Architecture', options: STYLES },
    { id: 'place', label: 'Where the cancel rule lives', options: PLACES },
    { id: 'status', label: 'Order status', options: STATUSES },
    { id: 'change', label: 'Then', options: CHANGES },
  ],
  defaults: { style: STYLES[1], place: PLACES[0], status: STATUSES[1], change: CHANGES[2] },
  run(values) {
    const hex = values.style === STYLES[1]
    const place = Math.max(0, PLACES.indexOf(values.place))
    const status = STATUSES.includes(values.status) ? values.status : 'preparing'
    const change = Math.max(0, CHANGES.indexOf(values.change))
    const r = refund(status)
    const steps: Trace['steps'] = []

    steps.push({
      text: `The Client sends a request to cancel order 91 (₹${AMOUNT}, status "${status}"). The HTTP Controller turns the HTTP request into a plain call: it reads the order id and the user, and knows nothing about refunds.`,
      nodes: ['Client', 'HTTP Controller'],
      data: `POST /orders/91/cancel\nAuthorization: Bearer …\n→ controller: cancelOrder({ orderId: 91, userId: 7 })`,
    })

    steps.push(hex
      ? {
          text: `The controller calls the Use Case (CancelOrder): the application's own step "cancel an order". The use case doesn't know about HTTP or SQL. It loads the order through the Repository Port, an interface the application defines ("give me order 91"). At start-up the Postgres Adapter was plugged into that port.`,
          nodes: ['HTTP Controller', 'Use Case (CancelOrder)', 'Repository Port', 'Postgres Adapter', 'Orders Database'],
          data: `interface OrderRepository { byId(id), save(order) }        // port: in the core\nclass PostgresOrderRepository implements OrderRepository  // adapter: outside\nnew CancelOrder(new PostgresOrderRepository(pool), new StripeRefunds(key))  // wiring`,
        }
      : {
          text: `The controller calls OrderService.cancel(), the Use Case (CancelOrder) as a service class. The service imports OrderRepository, which is the Postgres code itself, so the business layer depends on the database layer below it. That is the classic layered rule: each layer calls only the one below.`,
          nodes: ['HTTP Controller', 'Use Case (CancelOrder)', 'Postgres Adapter', 'Orders Database'],
          data: `controller  → service  → repository → database\nimport { pool } from '../db/pool'   // inside the service: a database detail in the business layer`,
        })

    const ruleNode = place === 0 ? 'Order (domain entity)' : place === 1 ? 'Use Case (CancelOrder)' : 'HTTP Controller'
    steps.push({
      text: place === 0
        ? `The rule lives in the Order (domain entity): order.cancel() checks the status and works out the refund. Any caller (HTTP, a queue, a script) goes through the same method, so the rule can't be skipped. ${r.ok ? `Status "${status}": ${r.why}, ₹${r.amount}.` : `Status "${status}": ${r.why}; cancel() throws and nothing changes.`}`
        : place === 1
          ? `The rule lives in the service. The Order is just a bag of fields (an anemic model): anything can set order.status = 'cancelled' without the check. It works while every change goes through this service. ${r.ok ? `Status "${status}": ₹${r.amount}.` : `Status "${status}": rejected.`}`
          : `The rule lives in the controller. It works for this one HTTP route, but the rule is now tied to HTTP: another entry point must copy it, and copies drift apart. ${r.ok ? `Status "${status}": ₹${r.amount}.` : `Status "${status}": rejected.`}`,
      nodes: [ruleNode],
      data: `status: ${status}\n${r.ok ? `refund: ₹${r.amount} (${r.why})\nstatus → cancelled` : `error: ${r.why}`}`,
    })

    if (r.ok) {
      steps.push({
        text: hex
          ? `The use case asks the Payment Port to refund ₹${r.amount}; the Stripe Adapter turns that into the provider's API call. Then it saves the order and records a Domain Event (OrderCancelled) for others (the kitchen, the courier app) to react to.`
          : `The service calls the Stripe client library directly to refund ₹${r.amount}, saves the order with SQL, and calls the kitchen service. The business code now imports Stripe, SQL and HTTP clients.`,
        nodes: hex
          ? ['Payment Port', 'Stripe Adapter', 'Payment Provider', 'Domain Event (OrderCancelled)']
          : ['Use Case (CancelOrder)', 'Stripe Adapter', 'Payment Provider', 'Orders Database'],
        data: hex
          ? `payments.refund({ orderId: 91, amount: ${r.amount * 100} })   // paise, through the port\norders.save(order)\nevents.publish({ type: 'OrderCancelled', orderId: 91, refund: ${r.amount} })`
          : `await stripe.refunds.create({ payment_intent: 'pi_…', amount: ${r.amount * 100} })\nawait pool.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [91])`,
      })
    }

    if (change === 1) {
      const copies = place === 2
      steps.push({
        text: `A second way in: the support team's tool sends "cancel" messages on Kafka. ${hex ? 'In a hexagonal app that is one more driving adapter, a Kafka Consumer that calls the same Use Case (CancelOrder).' : 'A consumer calls the same service.'} ${copies ? 'But the rule is in the HTTP controller, so the consumer must copy it, and the two copies will drift.' : place === 1 ? 'The rule comes along, because it is in the service.' : 'The rule comes along for free, because it is in the entity.'}`,
        nodes: ['Kafka Consumer', 'Use Case (CancelOrder)', copies ? 'HTTP Controller' : ruleNode],
        data: `new file: adapters/kafka/cancel-consumer.ts\nrule copied: ${copies ? 'yes ✕' : 'no ✓'}`,
      })
    } else if (change === 2) {
      steps.push(hex
        ? {
            text: `Move orders to DynamoDB. Write a DynamoDB adapter that implements the same Repository Port and change one line of wiring. The Use Case (CancelOrder), the Order (domain entity) and the tests of the rule don't change, because none of them ever imported Postgres. Dependencies point inward: outer code knows the core, the core knows nothing outside.`,
            nodes: ['Repository Port', 'Postgres Adapter', 'Dependency points inward?'],
            data: `+ adapters/dynamo/DynamoOrderRepository.ts   (implements OrderRepository)\n~ main.ts: new CancelOrder(new DynamoOrderRepository(client), …)\n  domain/ and application/: 0 files changed`,
          }
        : {
            text: `Move orders to DynamoDB. The service imports the Postgres repository and the pool, and its code uses SQL rows, so the service changes along with the repository, and so does every other service that imports them. The dependency points down from business code to the database, so a database change ripples up.`,
            nodes: ['Use Case (CancelOrder)', 'Postgres Adapter', 'Dependency points inward?'],
            data: `~ repositories/OrderRepository.ts   (rewritten)\n~ services/OrderService.ts         (SQL rows, transactions)\n~ every other service using the pool\nfix: put an interface between them (dependency inversion)`,
          })
    } else if (change === 3) {
      steps.push({
        text: hex || place === 0
          ? `Test the rule with no database, no Stripe and no server: ${place === 0 ? 'call order.cancel() on an Order in each status' : 'give the use case the In-Memory Fake (tests) for each port'}. The tests run in milliseconds, in memory, and cover all three statuses.`
          : `To test the rule you must start the service, which imports the database pool and the Stripe client. You need a test database or heavy mocking of modules, so these tests are slow and few.`,
        nodes: hex || place === 0 ? ['In-Memory Fake (tests)', 'Use Case (CancelOrder)', 'Order (domain entity)'] : ['Use Case (CancelOrder)', 'Orders Database'],
        data: STATUSES.map((s) => { const x = refund(s); return `${s.padEnd(17)} → ${x.ok ? `refund ₹${x.amount}` : 'rejected'}` }).join('\n'),
      })
    }

    return { input: `${hex ? 'Hexagonal' : 'Layered'} · rule ${place === 0 ? 'in the entity' : place === 1 ? 'in the service' : 'in the controller'} · ${status} · ${CHANGES[change]}`, steps }
  },
}

export const cleanArchitecture: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'clean-architecture',
  title: 'Layered, Clean and Hexagonal Architecture',
  blurb: 'Where code goes inside one service: layers, ports and adapters, the dependency rule, and domain-driven design',
  guides: [],
  takeaways: [
    'Layered architecture splits code into presentation, business and data layers, each calling only the one below; simple, but business code ends up depending on the database.',
    'Clean and hexagonal architecture put the business rules in the middle and make everything else (web, database, payment provider) a plug-in at the edge.',
    'The dependency rule: source code dependencies point inward. The core defines interfaces (ports) and the outside implements them (adapters).',
    'Then you can swap the database, add a new entry point or test the rules in memory without touching the core.',
    'Domain-driven design names the business\'s concepts in the code, groups them into aggregates that protect their own rules, and splits a large system into bounded contexts.',
    'It is extra structure: worth it for complex, long-lived business rules, not for a small CRUD app.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'in', label: 'Driving adapters (ways in)' },
      { id: 'core', label: 'Core: application and domain' },
      { id: 'out', label: 'Driven adapters (ways out)' },
    ],
    nodes: [
      { id: 'client', label: 'Client', shape: 'ellipse', color: 'blue', group: null },
      { id: 'http', label: 'HTTP Controller', shape: 'rectangle', color: 'violet', group: 'in' },
      { id: 'kafka', label: 'Kafka Consumer', shape: 'rectangle', color: 'yellow', group: 'in' },
      { id: 'uc', label: 'Use Case (CancelOrder)', shape: 'rectangle', color: 'violet', group: 'core' },
      { id: 'order', label: 'Order (domain entity)', shape: 'rectangle', color: 'violet', group: 'core' },
      { id: 'event', label: 'Domain Event (OrderCancelled)', shape: 'rectangle', color: 'yellow', group: 'core' },
      { id: 'repoPort', label: 'Repository Port', shape: 'rectangle', color: 'violet', group: 'core' },
      { id: 'payPort', label: 'Payment Port', shape: 'rectangle', color: 'violet', group: 'core' },
      { id: 'rule', label: 'Dependency points inward?', shape: 'diamond', color: 'violet', group: 'core' },
      { id: 'pg', label: 'Postgres Adapter', shape: 'rectangle', color: 'orange', group: 'out' },
      { id: 'stripe', label: 'Stripe Adapter', shape: 'rectangle', color: 'orange', group: 'out' },
      { id: 'fake', label: 'In-Memory Fake (tests)', shape: 'rectangle', color: 'orange', group: 'out' },
      { id: 'db', label: 'Orders Database', shape: 'rectangle', color: 'green', group: null },
      { id: 'psp', label: 'Payment Provider', shape: 'cloud', color: 'blue', group: null },
    ],
    edges: [
      { from: 'client', to: 'http', label: 'POST /orders/91/cancel', dashed: false },
      { from: 'http', to: 'uc', label: 'calls', dashed: false },
      { from: 'kafka', to: 'uc', label: 'calls', dashed: false },
      { from: 'uc', to: 'order', label: 'order.cancel()', dashed: false },
      { from: 'order', to: 'event', label: 'raises', dashed: false },
      { from: 'uc', to: 'repoPort', label: 'byId, save', dashed: false },
      { from: 'uc', to: 'payPort', label: 'refund', dashed: false },
      { from: 'pg', to: 'repoPort', label: 'implements', dashed: true },
      { from: 'stripe', to: 'payPort', label: 'implements', dashed: true },
      { from: 'fake', to: 'repoPort', label: 'implements (tests)', dashed: true },
      { from: 'pg', to: 'db', label: 'SQL', dashed: false },
      { from: 'stripe', to: 'psp', label: 'HTTPS', dashed: false },
      { from: 'repoPort', to: 'rule', label: 'check imports', dashed: true },
    ],
  },
  database: null,
  explanation: {
    title: 'Layered, Clean and Hexagonal Architecture',
    summary:
      'These are ways to arrange the code inside one application or service. Layered architecture stacks presentation, business and data layers, each calling the one below. Clean and hexagonal architecture turn that around: business rules sit in the middle and know nothing about the web framework, the database or the payment provider; those are adapters plugged into interfaces (ports) the core defines. The result: you can change the database, add an entry point or test the rules in memory without touching the core. Domain-driven design (DDD) is about what goes in that core: the business\'s own words, aggregates that guard their rules, and bounded contexts.',
    sections: [
      {
        heading: 'Overview',
        body: 'The example: a food-delivery service cancels order 91 (₹480). A placed order gets a full refund, a preparing one 50%, and one out for delivery can\'t be cancelled.\n\n- **Layered**: controller → service → repository, and the service imports the database code.\n- **Clean / hexagonal**: controller and Kafka consumer → use case → Order entity, with the repository and payments as ports implemented by adapters.\n\nThe simulator moves the rule between the entity, the service and the controller, and then adds a Kafka consumer, swaps Postgres for DynamoDB, or tests the rule.',
      },
      {
        heading: 'Requirements',
        body: '- Business rules in one place, enforced on every path.\n- Change the database or a provider without rewriting the rules.\n- Add new ways in (HTTP, a queue, the command line) without copying logic.\n- Test the rules fast, without a database or network.\n- Keep the structure light enough that simple features stay simple.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Not about load: these patterns cost a few extra interfaces and files, not CPU.\n- Swapping the database (hexagonal): 1 new adapter + 1 line of wiring; 0 files in the core.\n- Swapping the database (layered, service imports the repository): the repository, the services that use it, and their tests.\n- Refunds for ₹480: placed ₹480, preparing ₹240, out for delivery rejected.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client calls the HTTP Controller (or a message reaches the Kafka Consumer).\n2. The adapter calls the Use Case (CancelOrder).\n3. The use case loads the order through the Repository Port, implemented by the Postgres Adapter on the Orders Database.\n4. Order (domain entity) applies the rule and raises a Domain Event (OrderCancelled).\n5. The use case refunds through the Payment Port, implemented by the Stripe Adapter calling the Payment Provider.\n6. Tests plug the In-Memory Fake (tests) into the same ports.\n7. Dependency points inward? checks that the core imports nothing from the adapters.',
      },
      {
        heading: 'Components',
        body: '- Client: the app or support tool asking to cancel.\n- HTTP Controller: a driving adapter that turns HTTP into a use case call.\n- Kafka Consumer: another driving adapter, for messages.\n- Use Case (CancelOrder): the application step; coordinates loading, the rule, the refund and saving.\n- Order (domain entity): holds the order\'s data and its rules, such as when it can be cancelled.\n- Domain Event (OrderCancelled): a record that something happened, for others to react to.\n- Repository Port: the interface the core needs for loading and saving orders.\n- Payment Port: the interface the core needs for refunds.\n- Dependency points inward?: the rule that core code never imports adapter code.\n- Postgres Adapter: implements the Repository Port with SQL.\n- Stripe Adapter: implements the Payment Port with the provider\'s API.\n- In-Memory Fake (tests): implements the ports with arrays, for fast tests.\n- Orders Database: where orders are stored.\n- Payment Provider: the outside payment service.',
      },
      {
        heading: 'Key decisions',
        body: '- Put invariants (rules that must always hold) in entities, not controllers.\n- Define ports in the core, in the core\'s words ("refund", not "stripe.refunds.create").\n- Keep frameworks at the edge: no database-mapping annotations or HTTP types in the domain if you can avoid it.\n- One use case per business action, thin, coordinating entities and ports.\n- Use the full structure where rules are complex; a simple CRUD service can stay layered.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Too many layers for simple features: mapping DTO → command → entity → row for a field rename. Keep CRUD paths short.\n- An anemic model: entities with only getters and setters, rules scattered across services.\n- Leaky ports: an interface that returns SQL rows or Stripe objects isn\'t a port.\n- Boundaries erode without checks: enforce import rules in CI.\n- Aggregates too large: one aggregate per transaction; reference others by id.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- What is the dependency rule?\n- Hexagonal vs layered: what is the real difference?\n- What is a port and what is an adapter?\n- Entity vs value object? What is an aggregate?\n- What is a bounded context, and how does it relate to microservices?\n- When is all this overkill?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'The core: an entity with its rule, and a use case with ports',
        language: 'javascript',
        source: `// domain/order.js: no imports from web, database or Stripe
export class Order {
  constructor({ id, amount, status }) { Object.assign(this, { id, amount, status }) }
  cancel() {
    if (this.status === 'out for delivery' || this.status === 'delivered')
      throw new Error('Too late to cancel')                 // the rule, enforced on every path
    const refund = this.status === 'placed' ? this.amount : this.amount / 2
    this.status = 'cancelled'
    return { refund, event: { type: 'OrderCancelled', orderId: this.id, refund } }
  }
}

// application/cancel-order.js: the use case depends only on ports (anything with these methods)
export class CancelOrder {
  constructor({ orders, payments, events }) { Object.assign(this, { orders, payments, events }) }
  async run({ orderId }) {
    const order = await this.orders.byId(orderId)            // Repository Port
    const { refund, event } = order.cancel()
    await this.payments.refund({ orderId, amount: refund })  // Payment Port
    await this.orders.save(order)
    await this.events.publish(event)
    return { refund }
  }
}`,
        versions: [
          {
            language: 'java',
            source: `// domain: plain Java, no Spring or JPA imports
public final class Order {
  private final long id; private final Money amount; private Status status;
  public Order(long id, Money amount, Status status) { this.id = id; this.amount = amount; this.status = status; }

  public Cancellation cancel() {
    if (status == Status.OUT_FOR_DELIVERY || status == Status.DELIVERED)
      throw new IllegalStateException("Too late to cancel");
    Money refund = status == Status.PLACED ? amount : amount.half();
    status = Status.CANCELLED;
    return new Cancellation(refund, new OrderCancelled(id, refund));
  }
}

// application: ports are interfaces owned by the core
public interface OrderRepository { Order byId(long id); void save(Order order); }
public interface Payments { void refund(long orderId, Money amount); }

public final class CancelOrder {
  private final OrderRepository orders; private final Payments payments; private final Events events;
  public CancelOrder(OrderRepository o, Payments p, Events e) { orders = o; payments = p; events = e; }

  public Money run(long orderId) {
    Order order = orders.byId(orderId);
    Cancellation c = order.cancel();
    payments.refund(orderId, c.refund());
    orders.save(order);
    events.publish(c.event());
    return c.refund();
  }
}`,
          },
        ],
      },
      {
        title: 'Adapters outside, and the wiring',
        language: 'javascript',
        source: `// adapters/postgres-orders.js: implements the Repository Port with SQL
import { Order } from '../domain/order.js'
export class PostgresOrders {
  constructor(pool) { this.pool = pool }
  async byId(id) {
    const { rows: [r] } = await this.pool.query('SELECT id, amount, status FROM orders WHERE id = $1', [id])
    return new Order({ id: r.id, amount: Number(r.amount), status: r.status })   // row → entity
  }
  async save(o) { await this.pool.query('UPDATE orders SET status = $2 WHERE id = $1', [o.id, o.status]) }
}

// adapters/http.js: a driving adapter
app.post('/orders/:id/cancel', async (req, res) => {
  try { res.json(await cancelOrder.run({ orderId: Number(req.params.id) })) }
  catch (e) { res.status(409).json({ error: e.message }) }
})

// main.js: the only place that knows every concrete class
const cancelOrder = new CancelOrder({
  orders: new PostgresOrders(pool),     // swap for new DynamoOrders(client): nothing else changes
  payments: new StripePayments(process.env.STRIPE_KEY),
  events: new KafkaEvents(producer),
})`,
        versions: [
          {
            language: 'java',
            source: `// adapter: implements the port with Spring's JdbcClient
@Repository
class PostgresOrders implements OrderRepository {
  private final JdbcClient jdbc;
  PostgresOrders(JdbcClient jdbc) { this.jdbc = jdbc; }
  public Order byId(long id) {
    return jdbc.sql("SELECT id, amount, status FROM orders WHERE id = ?").param(id)
      .query((rs, n) -> new Order(rs.getLong("id"), Money.of(rs.getBigDecimal("amount")),
                                  Status.valueOf(rs.getString("status")))).single();
  }
  public void save(Order o) { jdbc.sql("UPDATE orders SET status = ? WHERE id = ?").params(o.status().name(), o.id()).update(); }
}

// driving adapter
@RestController
class CancelController {
  private final CancelOrder cancelOrder;
  CancelController(CancelOrder c) { cancelOrder = c; }
  @PostMapping("/orders/{id}/cancel") Money cancel(@PathVariable long id) { return cancelOrder.run(id); }
}

// wiring
@Configuration
class Wiring {
  @Bean CancelOrder cancelOrder(OrderRepository o, Payments p, Events e) { return new CancelOrder(o, p, e); }
}`,
          },
        ],
      },
      {
        title: 'Testing the rule in memory',
        language: 'javascript',
        source: `import test from 'node:test'
import assert from 'node:assert/strict'

// In-memory fakes implement the same ports: no database, no Stripe, no network
const fakeOrders = (order) => ({ byId: async () => order, save: async (o) => (order = o) })
const fakePayments = () => { const calls = []; return { calls, refund: async (r) => calls.push(r) } }
const noEvents = { publish: async () => {} }

test('a preparing order gets half its ₹480 back', async () => {
  const payments = fakePayments()
  const uc = new CancelOrder({ orders: fakeOrders(new Order({ id: 91, amount: 480, status: 'preparing' })), payments, events: noEvents })
  assert.deepEqual(await uc.run({ orderId: 91 }), { refund: 240 })
  assert.deepEqual(payments.calls, [{ orderId: 91, amount: 240 }])
})

test('an order out for delivery cannot be cancelled', () => {
  assert.throws(() => new Order({ id: 92, amount: 480, status: 'out for delivery' }).cancel(), /Too late/)
})`,
      },
    ],
    related: ['Monolith vs microservices', 'Saga and transactional outbox', 'Event sourcing and CQRS'],
  },
  simulator,
}
