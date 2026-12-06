import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// The simulator follows one checkout across four services, each with its own database:
// order 5001, customer 77, 2 × "System Design Interview" book at ₹1,499 = ₹2,998.
// It runs the saga as an orchestrator or by choreography, makes a chosen step fail and shows the
// compensations, crashes the Order Service between commit and publish (with and without an outbox),
// and delivers a message twice (with and without an inbox table). Retries use backoff of 1 s, 2 s, 4 s.

const ORDER = 5001
const AMOUNT = 2998 // 2 × ₹1,499
const QTY = 2
const STOCK = 7
const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

const STYLES = ['Orchestration (one coordinator)', 'Choreography (services react to events)']
const FAILS = ['Nothing fails', 'Payment declined', 'Out of stock', 'Shipping down (times out)']
const OUTBOX = ['Outbox on', 'No outbox: crash right after the commit']
const DUPES = ['Each message once', 'PaymentRequested delivered twice']
const INBOX = ['Inbox table on (dedupe by message id)', 'No inbox']

const simulator: Simulator = {
  fields: [
    { id: 'style', label: 'Saga style', options: STYLES },
    { id: 'fail', label: 'What fails', options: FAILS },
    { id: 'outbox', label: 'Publishing events', options: OUTBOX },
    { id: 'dupe', label: 'Message broker', options: DUPES },
    { id: 'inbox', label: 'Payment Service', options: INBOX },
  ],
  defaults: { style: STYLES[0], fail: FAILS[1], outbox: OUTBOX[0], dupe: DUPES[0], inbox: INBOX[0] },
  run(values) {
    const orchestrated = values.style !== STYLES[1]
    const fail = FAILS.includes(values.fail) ? values.fail : FAILS[0]
    const outbox = values.outbox !== OUTBOX[1]
    const twice = values.dupe === DUPES[1]
    const inbox = values.inbox !== INBOX[1]
    const steps: Trace['steps'] = []
    const coordinator = orchestrated ? 'Saga Orchestrator' : 'Message Broker (Kafka)'
    let stock = STOCK
    let charged = 0
    const undo: string[] = []

    steps.push({
      text: `The Customer App places order ${ORDER}: 2 copies of a ₹1,499 book. The Order Service writes the order as PENDING. ${outbox ? 'In the same database transaction it writes an OrderCreated row to the outbox table, so the order and its event are saved together or not at all.' : 'It commits the order, then tries to publish OrderCreated to Kafka as a second, separate step.'}`,
      nodes: ['Customer App', 'Order Service', 'Orders DB (orders + outbox)'],
      data: outbox
        ? `BEGIN;\nINSERT INTO orders (id, customer_id, total, status) VALUES (${ORDER}, 77, 2998.00, 'PENDING');\nINSERT INTO outbox (id, topic, payload) VALUES ('evt-81', 'orders', '{"type":"OrderCreated","orderId":${ORDER},"total":2998}');\nCOMMIT;`
        : `INSERT INTO orders (id, customer_id, total, status) VALUES (${ORDER}, 77, 2998.00, 'PENDING');  -- committed\nkafka.send('orders', { type: 'OrderCreated', orderId: ${ORDER} })  -- not yet`,
    })

    if (!outbox) {
      steps.push({
        text: `The Order Service crashes after the commit and before the publish. The order is saved, but OrderCreated never reaches the Message Broker (Kafka). Nothing starts the saga: stock isn't reserved, nobody is charged, and order ${ORDER} sits in PENDING for ever. This is the dual-write problem: two writes to two systems can't be made atomic. Turn the outbox on to fix it.`,
        nodes: ['Order Service', 'Orders DB (orders + outbox)', 'Message Broker (Kafka)'],
        data: `orders: { id: ${ORDER}, status: 'PENDING' }   ← stuck\nKafka topic "orders": (no OrderCreated)\nInventory, Payment, Shipping: never heard of it`,
      })
      return { input: `${orchestrated ? 'orchestration' : 'choreography'} · no outbox → event lost, order stuck`, steps }
    }

    steps.push({
      text: 'The Outbox Relay polls the outbox about every 500 ms, publishes OrderCreated to the Message Broker (Kafka), and marks the row as sent. If the Order Service crashed after its commit, nothing is lost: the row is still in the outbox, and the relay sends it when it next polls.',
      nodes: ['Outbox Relay', 'Orders DB (orders + outbox)', 'Message Broker (Kafka)'],
      data: `SELECT id, topic, payload FROM outbox WHERE sent_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED;\n→ kafka.send('orders', evt-81)   ✓ acked\nUPDATE outbox SET sent_at = now() WHERE id = 'evt-81';`,
    })

    // Step 1: stock.
    if (fail === FAILS[2]) {
      steps.push({
        text: `${orchestrated ? 'The Saga Orchestrator asks the Inventory Service to reserve 2 copies.' : 'The Inventory Service reads OrderCreated and tries to reserve 2 copies.'} Only 1 is left, so the reservation fails. Nothing was done yet, so there is nothing to undo: the order is simply cancelled.`,
        nodes: [coordinator, 'Inventory Service', 'Inventory DB'],
        data: `stock for BOOK-42: 1, asked for 2 → ReserveStock FAILED\n${orchestrated ? 'saga_instances' : 'event'}: ${orchestrated ? `{ order: ${ORDER}, step: 'reserve_stock', status: 'FAILED' }` : `StockReservationFailed { orderId: ${ORDER} }`}`,
      })
      steps.push({
        text: `The Order Service marks order ${ORDER} CANCELLED and the Customer App shows "Out of stock". No compensations ran, because the first step failed.`,
        nodes: ['Order Service', 'Orders DB (orders + outbox)', 'Customer App'],
        data: `UPDATE orders SET status = 'CANCELLED', reason = 'out_of_stock' WHERE id = ${ORDER};`,
      })
      return { input: `${orchestrated ? 'orchestration' : 'choreography'} · out of stock → cancelled at step 1, nothing to undo`, steps }
    }
    stock -= QTY
    undo.unshift(`release 2 copies (stock ${stock} → ${STOCK})`)
    steps.push({
      text: `${orchestrated ? 'The Saga Orchestrator records step 1 and tells the Inventory Service to reserve 2 copies.' : 'The Inventory Service reads OrderCreated from the Message Broker (Kafka) and reserves 2 copies.'} It's a local transaction in the Inventory DB: stock goes from ${STOCK} to ${stock}. ${orchestrated ? 'It replies StockReserved.' : 'It publishes StockReserved through its own outbox.'}`,
      nodes: [coordinator, 'Inventory Service', 'Inventory DB'],
      data: `UPDATE stock SET available = available - 2 WHERE sku = 'BOOK-42' AND available >= 2;  -- ${STOCK} → ${stock}\nINSERT INTO reservations (order_id, sku, qty) VALUES (${ORDER}, 'BOOK-42', 2);\n→ StockReserved { orderId: ${ORDER} }`,
    })

    // Step 2: payment, possibly delivered twice.
    const deliveries = twice ? 2 : 1
    for (let n = 1; n <= deliveries; n++) {
      if (n === 2 && inbox) {
        steps.push({
          text: `The Message Broker (Kafka) delivers PaymentRequested again: a consumer restarted before committing its position, so the message comes back. That's normal, because brokers deliver at least once. The Payment Service checks its inbox table, finds message msg-202 already processed, and skips it. The customer is charged once.`,
          nodes: ['Message Broker (Kafka)', 'Payment Service', 'Payments DB (+ processed messages)'],
          data: `INSERT INTO processed_messages (message_id) VALUES ('msg-202') ON CONFLICT DO NOTHING;\n→ 0 rows inserted: already done, skip\ncharged so far: ${rupees(charged)}`,
        })
        continue
      }
      if (fail === FAILS[1]) {
        steps.push({
          text: `${orchestrated ? 'The Saga Orchestrator asks the Payment Service to charge ₹2,998.' : 'The Payment Service reads StockReserved and charges ₹2,998.'} The bank declines the card. The payment step fails, so the saga must undo what already happened.`,
          nodes: [coordinator, 'Payment Service', 'Payments DB (+ processed messages)'],
          data: `charge(customer 77, ₹2,998) → DECLINED (insufficient_funds)\n→ PaymentFailed { orderId: ${ORDER} }`,
        })
        break
      }
      charged += AMOUNT
      steps.push({
        text: n === 1
          ? `${orchestrated ? 'The Saga Orchestrator asks the Payment Service to charge ₹2,998.' : 'The Payment Service reads StockReserved and charges ₹2,998.'} The charge, ${inbox ? 'and a row in processed_messages for message msg-202, are written in one local transaction' : 'with no record of which message caused it, is written'} in the Payments DB.`
          : `The Message Broker (Kafka) delivers PaymentRequested again, and with no inbox table the Payment Service can't tell it's a repeat. It charges again: the customer now pays ${rupees(charged)} for a ${rupees(AMOUNT)} order. An inbox table (or an idempotency key) stops this.`,
        nodes: [coordinator, 'Payment Service', 'Payments DB (+ processed messages)'],
        data: n === 1
          ? `BEGIN;\n${inbox ? "INSERT INTO processed_messages (message_id) VALUES ('msg-202');\n" : ''}INSERT INTO payments (order_id, amount, status) VALUES (${ORDER}, 2998.00, 'CAPTURED');\nCOMMIT;\n→ PaymentCharged { orderId: ${ORDER}, paymentId: 'pay-9' }`
          : `INSERT INTO payments (order_id, amount, status) VALUES (${ORDER}, 2998.00, 'CAPTURED');  -- again\ncharged so far: ${rupees(charged)}  ✗ double charge`,
      })
    }

    const compensate = (reason: string) => {
      steps.push({
        text: `${orchestrated ? 'The Saga Orchestrator sees the failure and runs the compensations in reverse order.' : 'Each service that already did its part reads the failure event and undoes its own work.'} A compensation is a new local transaction that undoes an earlier one: ${undo.join(', then ')}. Nothing is rolled back in the database sense: everything already committed, so it is undone by new writes.`,
        nodes: [coordinator, ...(charged ? ['Payment Service'] : []), 'Inventory Service', 'Inventory DB'],
        data: `${charged ? `refund(pay-9, ${rupees(charged)})  ✓\n` : ''}UPDATE stock SET available = available + 2 WHERE sku = 'BOOK-42';  -- ${stock} → ${STOCK}\nDELETE FROM reservations WHERE order_id = ${ORDER};`,
      })
      steps.push({
        text: `Finally the Order Service marks order ${ORDER} CANCELLED (${reason}). The system is consistent again: no stock held, ${charged ? 'money refunded' : 'no money taken'}. For a short time it wasn't: the stock was reserved while the payment was still being tried. That window is the price of a saga.`,
        nodes: ['Order Service', 'Orders DB (orders + outbox)', 'Customer App'],
        data: `UPDATE orders SET status = 'CANCELLED', reason = '${reason}' WHERE id = ${ORDER};\nstock BOOK-42: ${STOCK} · charged: ₹0 net`,
      })
    }

    if (fail === FAILS[1]) {
      compensate('payment_declined')
      return { input: `${orchestrated ? 'orchestration' : 'choreography'} · payment declined → stock released, order cancelled`, steps }
    }
    undo.unshift(`refund ${rupees(charged)}`)

    // Step 3: shipping.
    if (fail === FAILS[3]) {
      steps.push({
        text: `${orchestrated ? 'The Saga Orchestrator asks the Shipping Service to create a shipment.' : 'The Shipping Service reads PaymentCharged and tries to create a shipment.'} It times out. Retries with backoff wait 1 s, 2 s and 4 s (7 s in all), and all three time out too. The step is marked failed.`,
        nodes: [coordinator, 'Shipping Service', 'Step failed?'],
        data: 'createShipment(order 5001) → timeout after 5 s\nretry 1 after 1 s → timeout\nretry 2 after 2 s → timeout\nretry 3 after 4 s → timeout   → ShipmentFailed',
      })
      compensate('shipping_unavailable')
      return { input: `${orchestrated ? 'orchestration' : 'choreography'} · shipping down → refund ${rupees(charged)}, release stock, cancel`, steps }
    }

    steps.push({
      text: `${orchestrated ? 'The Saga Orchestrator asks the Shipping Service for a shipment.' : 'The Shipping Service reads PaymentCharged and books a courier.'} It succeeds, and every step of the saga is done.`,
      nodes: [coordinator, 'Shipping Service', 'Step failed?'],
      data: `createShipment(order ${ORDER}) → { shipmentId: 'shp-33', courier: 'Delhivery', eta: '2 days' }\n→ ShipmentCreated { orderId: ${ORDER} }`,
    })
    steps.push({
      text: `The Order Service marks order ${ORDER} APPROVED and the Customer App shows the delivery date. ${charged > AMOUNT ? `But the customer was charged ${rupees(charged)}, twice the price: the duplicate message wasn't caught. Turn the inbox on.` : `One order, 2 copies reserved, ${rupees(AMOUNT)} charged once.`}`,
      nodes: ['Order Service', 'Orders DB (orders + outbox)', 'Customer App'],
      data: `UPDATE orders SET status = 'APPROVED' WHERE id = ${ORDER};\nstock BOOK-42: ${stock} · charged: ${rupees(charged)}${charged > AMOUNT ? '  ✗' : '  ✓'}`,
    })
    return {
      input: `${orchestrated ? 'orchestration' : 'choreography'} · all steps succeed${twice ? (inbox ? ' · duplicate skipped by the inbox' : ` · duplicate charged: ${rupees(charged)}`) : ''}`,
      steps,
    }
  },
}

export const sagaOutbox: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'saga-outbox',
  title: 'Saga Pattern and Transactional Outbox',
  blurb: 'Keep an order consistent across services with local transactions, compensations and an outbox',
  guides: ['orchestration-vs-choreography-microservices', 'scale-life-beyond-distributed-transactions', 'scale-payment-transaction-management-in-microservices-at-mercari'],
  takeaways: [
    'A saga replaces one big transaction across services with a chain of local transactions, each with a compensation that undoes it.',
    'Compensations run in reverse order and are new writes, such as a refund or a stock release, not a database rollback.',
    'Orchestration puts the steps in one coordinator; choreography lets each service react to events. Orchestration is easier to follow once there are more than three or four steps.',
    'Writing to your database and publishing an event are two writes that can\'t be atomic; the transactional outbox saves the event in the same transaction, and a relay publishes it.',
    'Brokers deliver at least once, so every consumer must be idempotent: an inbox table of processed message ids skips repeats.',
    'A saga is eventually consistent: for a short time stock can be held for an order that will fail. Design the states (PENDING, CANCELLED) so users see that honestly.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'orders', label: 'Order Service' },
      { id: 'saga', label: 'Saga' },
      { id: 'services', label: 'Participants' },
    ],
    nodes: [
      { id: 'client', label: 'Customer App', shape: 'ellipse', color: 'blue', group: null },
      { id: 'order', label: 'Order Service', shape: 'rectangle', color: 'violet', group: 'orders' },
      { id: 'orderdb', label: 'Orders DB (orders + outbox)', shape: 'rectangle', color: 'green', group: 'orders' },
      { id: 'relay', label: 'Outbox Relay', shape: 'rectangle', color: 'orange', group: 'orders' },
      { id: 'broker', label: 'Message Broker (Kafka)', shape: 'rectangle', color: 'yellow', group: 'saga' },
      { id: 'orch', label: 'Saga Orchestrator', shape: 'rectangle', color: 'violet', group: 'saga' },
      { id: 'failed', label: 'Step failed?', shape: 'diamond', color: 'violet', group: 'saga' },
      { id: 'inv', label: 'Inventory Service', shape: 'rectangle', color: 'violet', group: 'services' },
      { id: 'invdb', label: 'Inventory DB', shape: 'rectangle', color: 'green', group: 'services' },
      { id: 'pay', label: 'Payment Service', shape: 'rectangle', color: 'violet', group: 'services' },
      { id: 'paydb', label: 'Payments DB (+ processed messages)', shape: 'rectangle', color: 'green', group: 'services' },
      { id: 'ship', label: 'Shipping Service', shape: 'rectangle', color: 'violet', group: 'services' },
    ],
    edges: [
      { from: 'client', to: 'order', label: 'POST /orders', dashed: false },
      { from: 'order', to: 'orderdb', label: 'order + outbox row, one transaction', dashed: false },
      { from: 'relay', to: 'orderdb', label: 'poll unsent rows', dashed: false },
      { from: 'relay', to: 'broker', label: 'publish OrderCreated', dashed: false },
      { from: 'broker', to: 'orch', label: 'OrderCreated', dashed: false },
      { from: 'orch', to: 'inv', label: '1. reserve stock', dashed: false },
      { from: 'inv', to: 'invdb', label: 'local transaction', dashed: false },
      { from: 'orch', to: 'pay', label: '2. charge', dashed: false },
      { from: 'pay', to: 'paydb', label: 'charge + message id', dashed: false },
      { from: 'orch', to: 'ship', label: '3. create shipment', dashed: false },
      { from: 'orch', to: 'failed', label: 'each reply', dashed: false },
      { from: 'failed', to: 'pay', label: 'yes: refund', dashed: true },
      { from: 'failed', to: 'inv', label: 'yes: release stock', dashed: true },
      { from: 'failed', to: 'order', label: 'approve or cancel', dashed: false },
      { from: 'broker', to: 'inv', label: 'choreography: events', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'orders',
        name: 'orders',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'customer_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'total', type: 'numeric(10,2)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'reason', type: 'text', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(status): finds orders stuck in PENDING'],
      },
      {
        id: 'outbox',
        name: 'outbox',
        columns: [
          { name: 'id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'topic', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'payload', type: 'jsonb', pk: false, fk: null, nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'sent_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(id) WHERE sent_at IS NULL: the relay reads only unsent rows'],
      },
      {
        id: 'saga_instances',
        name: 'saga_instances',
        columns: [
          { name: 'order_id', type: 'bigint', pk: true, fk: 'orders.id', nullable: false, unique: false },
          { name: 'step', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'updated_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'processed_messages',
        name: 'processed_messages',
        columns: [
          { name: 'message_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'processed_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [{ from: 'orders', to: 'saga_instances', kind: 'one-to-one', label: 'tracked by' }],
  },
  explanation: {
    title: 'Saga Pattern and Transactional Outbox',
    summary:
      'When each service owns its own database, one order can\'t be a single transaction: the stock, the payment and the shipment live in different databases. A saga splits the order into local transactions, one per service, each with a compensation that undoes it (a refund, a stock release). If a later step fails, the compensations run in reverse. A transactional outbox makes each step\'s event safe to publish: the event is saved in the same transaction as the data, and a relay sends it on, so a crash never loses it. Because brokers deliver at least once, consumers keep an inbox of processed message ids so a repeat does nothing.',
    sections: [
      {
        heading: 'Overview',
        body: 'Order 5001 needs three services to agree: Inventory reserves 2 copies of a book, Payment charges ₹2,998, Shipping books a courier. In one database you would wrap all three in BEGIN … COMMIT. Here they are three databases, so there is no single transaction to roll back.\n\nA saga runs them one after another, each as its own local transaction. If Payment is declined, the saga runs a compensation for each step that already succeeded, newest first: release the 2 copies, then cancel the order.\n\nTwo more problems come with it. Saving the order and publishing the event that starts the saga are two writes to two systems: the transactional outbox makes them one. And the broker may deliver a message twice: the inbox table makes the second delivery do nothing.\n\nTry the simulator: make Payment fail, switch the outbox off, or deliver a message twice.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Place an order that reserves stock, charges the customer and books a shipment, across three services.\n- If any step fails, leave no stock held and no money taken.\n- Never lose the event that starts the next step, even if a service crashes.\n- Never charge twice when a message is delivered twice.\n\nHow well:\n- Each service stays up when another is down (no locks held across services).\n- Every order ends APPROVED or CANCELLED within a few seconds, never stuck in PENDING.',
      },
      {
        heading: 'Capacity estimates',
        body: '- 10k orders a minute ≈ 167 orders a second. Each order writes about 4 outbox rows (OrderCreated, StockReserved, PaymentCharged, ShipmentCreated) ≈ 667 rows a second.\n- A relay polling every 500 ms reads about 334 rows a poll at that rate: one indexed query of LIMIT 500 keeps up, and each event waits on average about 250 ms (half the poll interval) before it is sent.\n- Outbox rows kept for 7 days: 667 × 86,400 s × 7 ≈ 403 million rows, so delete sent rows daily (or keep them a day) to keep the table small.\n- Retries: 3 tries with backoff of 1 s, 2 s and 4 s add up to 7 s before a step is declared failed and compensation starts.',
      },
      {
        heading: 'Step by step',
        body: '1. The Customer App posts the order to the Order Service.\n2. The Order Service writes the order (PENDING) and an OrderCreated row into the Orders DB (orders + outbox), in one transaction.\n3. The Outbox Relay reads unsent rows and publishes them to the Message Broker (Kafka), then marks them sent.\n4. The Saga Orchestrator starts the saga: it asks the Inventory Service to reserve stock in the Inventory DB.\n5. It asks the Payment Service to charge; the Payments DB (+ processed messages) records the charge and the message id together.\n6. It asks the Shipping Service for a shipment.\n7. Step failed? If yes, the orchestrator runs the compensations in reverse (refund, release stock) and cancels the order; if not, it approves the order.',
      },
      {
        heading: 'Components',
        body: '- Customer App: places the order and shows its status (PENDING, then APPROVED or CANCELLED).\n- Order Service: owns orders; starts the saga and finishes it.\n- Orders DB (orders + outbox): the orders table and the outbox table, written in one transaction.\n- Outbox Relay: polls unsent outbox rows, publishes them, and marks them sent.\n- Message Broker (Kafka): carries events and commands between services, at least once.\n- Saga Orchestrator: remembers which step each order is at, sends the next command, and runs compensations on failure.\n- Step failed?: the orchestrator\'s decision after each reply: next step, or compensate.\n- Inventory Service: reserves and releases stock.\n- Inventory DB: stock and reservations.\n- Payment Service: charges and refunds.\n- Payments DB (+ processed messages): payments, and the ids of messages already handled (the inbox).\n- Shipping Service: books the courier; the last step, so it needs no compensation.',
      },
      {
        heading: 'Key decisions',
        body: '- Orchestration or choreography: an orchestrator keeps the whole flow in one place (easy to read, test and change); choreography has no coordinator but the flow is spread across services. Choose orchestration beyond 3 or 4 steps.\n- Order the steps so the hardest-to-undo comes last: reserve stock (easy to release) before charging (a refund takes days to reach the card), and charge before shipping (you can\'t un-ship).\n- Make every step and compensation idempotent, keyed by order id or message id.\n- Outbox relay: poll the table (simple) or read the database\'s change log with Debezium (lower delay, more to run).\n- Show honest states: PENDING while the saga runs, not "confirmed".',
      },
      {
        heading: 'Scaling and failure',
        body: '- Orchestrator crash: it saves each step in saga_instances before acting, so a restarted orchestrator carries on from the last saved step.\n- A compensation fails (the refund API is down): retry it with backoff; it must eventually succeed, so alert a person after N tries.\n- Two orders for the last copy: each reservation is a local transaction with available >= 2, so only one wins; the other saga compensates.\n- Run several relays with FOR UPDATE SKIP LOCKED, so each row is sent by one of them.\n- Order is per key: publish with the order id as the Kafka key, so one order\'s events stay in order.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why not two-phase commit?\n- Payment succeeded but shipping failed: walk me through it.\n- Orchestration or choreography for this flow?\n- How do you publish an event without losing it if the service crashes?\n- A message arrives twice: what stops a double charge?\n- What does the customer see while the saga is running?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'The outbox: write and relay (SQL)',
        language: 'sql',
        source: `-- 1. In the Order Service: the order and its event in ONE transaction.
BEGIN;
INSERT INTO orders (id, customer_id, total, status) VALUES (5001, 77, 2998.00, 'PENDING');
INSERT INTO outbox (id, topic, payload)
VALUES ('evt-81', 'orders', '{"type":"OrderCreated","orderId":5001,"total":2998}');
COMMIT;

-- 2. In the relay, every 500 ms: claim unsent rows (SKIP LOCKED lets several relays share the work).
BEGIN;
SELECT id, topic, payload FROM outbox
WHERE sent_at IS NULL
ORDER BY created_at
LIMIT 100
FOR UPDATE SKIP LOCKED;
-- … publish each row to Kafka and wait for the ack …
UPDATE outbox SET sent_at = now() WHERE id = ANY($1);
COMMIT;

-- 3. In every consumer: skip a message it has already handled (the inbox).
INSERT INTO processed_messages (message_id) VALUES ('msg-202') ON CONFLICT DO NOTHING;
-- 0 rows inserted → a repeat: do nothing. 1 row → do the work in this same transaction.`,
      },
      {
        title: 'A saga orchestrator with compensations',
        language: 'javascript',
        source: `// Each step has an action and a compensation. On failure, undo the finished steps in reverse.
const steps = [
  { name: 'reserve_stock', run: (o) => inventory.reserve(o.id, o.sku, o.qty), undo: (o) => inventory.release(o.id) },
  { name: 'charge',        run: (o) => payments.charge(o.id, o.total),        undo: (o) => payments.refund(o.id) },
  { name: 'ship',          run: (o) => shipping.create(o.id),                  undo: null }, // last step: never undone
]

async function runSaga(order) {
  const done = []
  for (const step of steps) {
    await sagaLog.save(order.id, step.name, 'STARTED') // a restarted orchestrator resumes from here
    try {
      await withRetry(() => step.run(order), [1000, 2000, 4000])
      done.push(step)
    } catch (err) {
      for (const finished of done.reverse()) {
        await withRetry(() => finished.undo(order), [1000, 2000, 4000, 8000]) // compensations must succeed
      }
      await orders.setStatus(order.id, 'CANCELLED', step.name + '_failed')
      return 'CANCELLED'
    }
  }
  await orders.setStatus(order.id, 'APPROVED')
  return 'APPROVED'
}

async function withRetry(fn, waits) {
  for (let i = 0; ; i++) {
    try { return await fn() } catch (e) {
      if (i === waits.length || e.permanent) throw e // a declined card won't succeed on retry
      await new Promise((r) => setTimeout(r, waits[i]))
    }
  }
}`,
        versions: [
          {
            language: 'java',
            source: `// Each step has an action and a compensation. On failure, undo the finished steps in reverse.
record Step(String name, Consumer<Order> run, Consumer<Order> undo) {}

class OrderSaga {
  private final List<Step> steps = List.of(
      new Step("reserve_stock", o -> inventory.reserve(o.id(), o.sku(), o.qty()), o -> inventory.release(o.id())),
      new Step("charge", o -> payments.charge(o.id(), o.total()), o -> payments.refund(o.id())),
      new Step("ship", o -> shipping.create(o.id()), null)); // last step: never undone

  String run(Order order) {
    Deque<Step> done = new ArrayDeque<>();
    for (Step step : steps) {
      sagaLog.save(order.id(), step.name(), "STARTED"); // a restarted orchestrator resumes from here
      try {
        retry(() -> step.run().accept(order), List.of(1000L, 2000L, 4000L));
        done.push(step);
      } catch (RuntimeException e) {
        while (!done.isEmpty()) {
          Step finished = done.pop(); // newest first
          retry(() -> finished.undo().accept(order), List.of(1000L, 2000L, 4000L, 8000L));
        }
        orders.setStatus(order.id(), "CANCELLED", step.name() + "_failed");
        return "CANCELLED";
      }
    }
    orders.setStatus(order.id(), "APPROVED", null);
    return "APPROVED";
  }

  static void retry(Runnable action, List<Long> waits) {
    for (int i = 0; ; i++) {
      try { action.run(); return; }
      catch (PermanentFailure e) { throw e; } // a declined card won't succeed on retry
      catch (RuntimeException e) {
        if (i == waits.size()) throw e;
        try { Thread.sleep(waits.get(i)); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); throw e; }
      }
    }
  }
}`,
          },
          {
            language: 'python',
            source: `# Each step has an action and a compensation. On failure, undo the finished steps in reverse.
import time

STEPS = [
    ("reserve_stock", lambda o: inventory.reserve(o.id, o.sku, o.qty), lambda o: inventory.release(o.id)),
    ("charge",        lambda o: payments.charge(o.id, o.total),        lambda o: payments.refund(o.id)),
    ("ship",          lambda o: shipping.create(o.id),                  None),  # last step: never undone
]

def run_saga(order):
    done = []
    for name, run, undo in STEPS:
        saga_log.save(order.id, name, "STARTED")  # a restarted orchestrator resumes from here
        try:
            with_retry(lambda: run(order), [1, 2, 4])
            done.append((name, undo))
        except Exception:
            for _, finished_undo in reversed(done):
                with_retry(lambda: finished_undo(order), [1, 2, 4, 8])  # compensations must succeed
            orders.set_status(order.id, "CANCELLED", f"{name}_failed")
            return "CANCELLED"
    orders.set_status(order.id, "APPROVED")
    return "APPROVED"

def with_retry(fn, waits):
    for i in range(len(waits) + 1):
        try:
            return fn()
        except PermanentFailure:
            raise  # a declined card won't succeed on retry
        except Exception:
            if i == len(waits):
                raise
            time.sleep(waits[i])`,
          },
        ],
      },
      {
        title: 'An idempotent consumer (the inbox)',
        language: 'javascript',
        source: `// The broker may deliver PaymentRequested twice. Record the message id in the SAME transaction
// as the charge: a repeat finds the id already there and does nothing.
async function onPaymentRequested(msg) {
  await db.tx(async (tx) => {
    const { rowCount } = await tx.query(
      'INSERT INTO processed_messages (message_id) VALUES ($1) ON CONFLICT DO NOTHING',
      [msg.id],
    )
    if (rowCount === 0) return // seen it: skip
    await tx.query("INSERT INTO payments (order_id, amount, status) VALUES ($1, $2, 'CAPTURED')", [msg.orderId, msg.amount])
    await tx.query("INSERT INTO outbox (id, topic, payload) VALUES ($1, 'payments', $2)", [
      'evt-' + msg.id, JSON.stringify({ type: 'PaymentCharged', orderId: msg.orderId }),
    ])
  })
}`,
        versions: [
          {
            language: 'java',
            source: `// The broker may deliver PaymentRequested twice. Record the message id in the SAME transaction
// as the charge: a repeat finds the id already there and does nothing.
@Transactional
public void onPaymentRequested(PaymentRequested msg) {
  int inserted = jdbc.update(
      "INSERT INTO processed_messages (message_id) VALUES (?) ON CONFLICT DO NOTHING", msg.id());
  if (inserted == 0) return; // seen it: skip
  jdbc.update("INSERT INTO payments (order_id, amount, status) VALUES (?, ?, 'CAPTURED')", msg.orderId(), msg.amount());
  jdbc.update("INSERT INTO outbox (id, topic, payload) VALUES (?, 'payments', ?::jsonb)",
      "evt-" + msg.id(), "{\\"type\\":\\"PaymentCharged\\",\\"orderId\\":" + msg.orderId() + "}");
}`,
          },
        ],
      },
    ],
    related: ['Payment idempotency', 'Message queue', 'Kafka', 'Retry with backoff', 'Circuit breaker'],
  },
  simulator,
}
