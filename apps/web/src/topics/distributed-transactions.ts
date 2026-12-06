import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// One checkout (order ord_8841: 1 pair of headphones, SKU H-204, ₹2,499) touches three services that
// each own their own database: Inventory, Payment and Shipping. The simulator runs it two ways.
// The timings are a model, not a measurement; every number is worked out from these four:
const ONE_WAY = 10 // ms for a message between two services in one data centre
const FSYNC = 5 //    ms to write one record safely to disk (a log write)
const RESTART = 30_000 // ms for a crashed coordinator to restart (an orchestrator pod coming back)
const HOT_RATE = 40 //    orders a second that want the same stock row (a flash sale)
const PRICE = 2499

// Two-phase commit, all three services in parallel (t = ms since the coordinator started):
//   t0  PREPARE sent · t10 arrives, lock taken · t15 prepare record written · t25 votes are back
//   t30 decision logged · t40 COMMIT / ABORT arrives · t45 applied, lock released · t55 acks are back
// Saga, one service at a time. One step = command out + local commit + reply = 10 + 5 + 10 = 25 ms.
const STEP = ONE_WAY + FSYNC + ONE_WAY

type Failure = 'None' | 'The payment is declined' | 'Shipping can\'t deliver to the pincode' | 'The coordinator crashes after the votes are in'
const FAILURES: Failure[] = [
  'None',
  'The payment is declined',
  'Shipping can\'t deliver to the pincode',
  'The coordinator crashes after the votes are in',
]
const APPROACHES = ['Two-phase commit (2PC)', 'Saga (orchestrated, with undo steps)']
const DELIVERIES = ['Each message arrives once', 'Payment command arrives twice, no idempotency key', 'Payment command arrives twice, with an idempotency key']

const inr = (n: number) => '₹' + n.toLocaleString('en-IN')
const secs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(ms % 1000 ? 2 : 0)} s` : `${ms} ms`)

const simulator: Simulator = {
  fields: [
    { id: 'approach', label: 'How the 3 services agree', options: APPROACHES },
    { id: 'failure', label: 'What goes wrong', options: FAILURES },
    { id: 'delivery', label: 'Message delivery', options: DELIVERIES },
  ],
  defaults: { approach: APPROACHES[1], failure: FAILURES[2], delivery: DELIVERIES[1] },
  run(values) {
    const saga = values.approach !== APPROACHES[0]
    const failure = (FAILURES as string[]).includes(values.failure) ? (values.failure as Failure) : 'None'
    const delivery = DELIVERIES.includes(values.delivery) ? values.delivery : DELIVERIES[0]
    const twice = delivery !== DELIVERIES[0]
    const keyed = delivery === DELIVERIES[2]
    const declined = failure === FAILURES[1]
    const noShipping = failure === FAILURES[2]
    const crash = failure === FAILURES[3]
    const steps: Trace['steps'] = []

    steps.push({
      text: `The Client (checkout app) sends POST /orders: 1 pair of headphones (SKU H-204, ${inr(PRICE)}) to pincode ${noShipping ? '194101 (Leh, no courier)' : '560001 (Bengaluru)'}. The Order Service (coordinator) must now change three databases that belong to three different services. ${saga ? 'Each service commits its own part at once, and a failure later is fixed by undoing earlier parts.' : 'Either all three change, or none does.'}`,
      nodes: ['Client (checkout app)', 'Order Service (coordinator)'],
      data: `POST /orders\n{ "order_id": "ord_8841", "sku": "H-204", "qty": 1, "amount_inr": ${PRICE}, "pincode": "${noShipping ? '194101' : '560001'}" }`,
    })

    if (!saga) {
      // ---------- two-phase commit ----------
      steps.push({
        text: `2PC or Saga? 2PC. The Order Service writes "tx-8841 started" and sends PREPARE to Inventory, Payment and Shipping at the same time. It arrives after ${ONE_WAY} ms. Each service takes the locks it needs (the stock row, the ledger row, the shipment slot), does the work without making it visible, and writes a prepare record to its own disk (${FSYNC} ms). From here it has promised: "if you say commit, I can."`,
        nodes: ['2PC or Saga?', 'Inventory Service', 'Payment Service', 'Shipping Service'],
        data: `t=0   PREPARE tx-8841 → Inventory, Payment, Shipping\nt=${ONE_WAY}  each takes its row locks\nt=${ONE_WAY + FSYNC}  each writes "tx-8841 prepared" to its disk\nlocks stay held until the final answer arrives`,
      })
      steps.push({
        text: declined
          ? `Payment Service (declined) votes NO: the card was refused, so it rolls back at once and releases its lock. Inventory and Shipping vote YES and now wait, with their locks still held. The votes reach the Order Service at t=${ONE_WAY * 2 + FSYNC} ms.`
          : noShipping
            ? `Shipping Service can't deliver to pincode 194101, so it votes NO and rolls back at once. Inventory and Payment vote YES and wait, with their locks still held. The votes reach the Order Service at t=${ONE_WAY * 2 + FSYNC} ms.`
            : `All three vote YES. The votes reach the Order Service at t=${ONE_WAY * 2 + FSYNC} ms. Inventory, Payment and Shipping each hold their locks and can't do anything else with those rows until the answer comes.`,
        nodes: declined ? ['Payment Service', 'Inventory Service', 'Shipping Service'] : noShipping ? ['Shipping Service', 'Inventory Service', 'Payment Service'] : ['Inventory DB (stock rows)', 'Payment DB (ledger)', 'Shipping DB (shipments)'],
        data: `votes (t=${ONE_WAY * 2 + FSYNC}):\n  Inventory: YES\n  Payment:   ${declined ? 'NO (card declined)' : 'YES'}\n  Shipping:  ${noShipping ? 'NO (no courier for 194101)' : 'YES'}`,
      })

      const abort = declined || noShipping
      const decisionAt = ONE_WAY * 2 + FSYNC // 25
      if (crash) {
        const recovered = decisionAt + RESTART
        const released = recovered + ONE_WAY + FSYNC
        const held = released - ONE_WAY
        steps.push({
          text: `The Order Service (coordinator) crashes at t=${decisionAt} ms, after it has all the YES votes and before it wrote a decision to its Transaction Log (decision + saga state). All three services are now in doubt: they promised to commit, so they can't roll back on their own, and they can't commit without being told. They just wait, holding their locks.`,
          nodes: ['Order Service (coordinator)', 'Inventory Service', 'Payment Service', 'Shipping Service'],
          data: `Inventory: prepared, waiting for the coordinator…\nPayment:   prepared, waiting for the coordinator…\nShipping:  prepared, waiting for the coordinator…\n(Postgres shows them in pg_prepared_xacts)`,
        })
        steps.push({
          text: `The coordinator restarts after ${secs(RESTART)}. Its Transaction Log has no decision for tx-8841, so it aborts (a decision is only final once it is on disk). It sends ABORT; every service rolls back and releases its locks at t=${secs(released)}. The locks were held for ${secs(held)}. At ${HOT_RATE} orders a second for the same stock row, ${shortNumber(Math.round((HOT_RATE * held) / 1000))} orders were stuck waiting.`,
          nodes: ['Transaction Log (decision + saga state)', 'Inventory DB (stock rows)', 'Payment DB (ledger)', 'Shipping DB (shipments)'],
          data: `locks held: ${held} ms (a normal commit holds them ${ONE_WAY * 3 + FSYNC} ms)\norders blocked on H-204: ${HOT_RATE}/s × ${(held / 1000).toFixed(2)} s ≈ ${Math.round((HOT_RATE * held) / 1000)}\nresult: ABORTED, the customer retries`,
        })
        steps.push({
          text: `The Order Service answers the Client with a failure after ${secs(released + ONE_WAY)}. Nothing was charged and nothing was shipped, but for ${secs(held)} the stock row was frozen for every other shopper. This is why 2PC is called a blocking protocol.`,
          nodes: ['Order Service (coordinator)', 'Client (checkout app)'],
          data: `HTTP 503 { "order_id": "ord_8841", "status": "ABORTED" }\n${twice ? 'A repeated PREPARE with the same tx id gets the same vote back (the prepare record), so it is harmless.' : ''}`.trim(),
        })
        return { input: `2PC · coordinator crash → locks held ${secs(held)}, about ${shortNumber(Math.round((HOT_RATE * held) / 1000))} orders blocked`, steps }
      }

      const decisionLogged = decisionAt + FSYNC // 30
      steps.push({
        text: `The Order Service writes its decision to the Transaction Log (decision + saga state) first (${FSYNC} ms, t=${decisionLogged}). That write is the real commit point: once it is on disk the answer can't change, even if the coordinator crashes a moment later. Then it sends ${abort ? 'ABORT' : 'COMMIT'} to all three.`,
        nodes: ['Order Service (coordinator)', 'Transaction Log (decision + saga state)'],
        data: `tx-8841 → ${abort ? 'ABORT' : 'COMMIT'}   (written at t=${decisionLogged} ms)`,
      })
      const applied = decisionLogged + ONE_WAY + FSYNC // 45
      const held = applied - ONE_WAY // 35
      steps.push({
        text: abort
          ? `ABORT arrives at t=${decisionLogged + ONE_WAY}. The services that voted YES roll back and release their locks at t=${applied} ms. Nothing was ever visible to other shoppers, so there is nothing to undo. The locks were held for ${held} ms.`
          : `COMMIT arrives at t=${decisionLogged + ONE_WAY}. Each service makes its change visible and releases its locks at t=${applied} ms: stock 50 → 49, ${inr(PRICE)} charged, shipment created, all at once. The locks were held for ${held} ms.`,
        nodes: ['Inventory DB (stock rows)', 'Payment DB (ledger)', 'Shipping DB (shipments)'],
        data: abort
          ? `Inventory: ROLLBACK PREPARED 'tx-8841'  (stock stays 50)\nPayment:   nothing to roll back\nShipping:  nothing to roll back\nlocks held: ${held} ms`
          : `Inventory: COMMIT PREPARED 'tx-8841'  (stock 50 → 49)\nPayment:   COMMIT PREPARED 'tx-8841'  (${inr(PRICE)} captured)\nShipping:  COMMIT PREPARED 'tx-8841'  (shipment SHP-5521 created)\nlocks held: ${held} ms`,
      })
      steps.push({
        text: `The Order Service tells the Client the result at t=${applied + ONE_WAY} ms. 2PC gave a clean all-or-nothing answer and no one ever saw a half-done order. The price: three round trips of waiting, locks held across the network, and the crash case where they are held for ${secs(RESTART)}.`,
        nodes: ['Order Service (coordinator)', 'Client (checkout app)'],
        data: `${abort ? 'HTTP 409 { "order_id": "ord_8841", "status": "ABORTED" }' : 'HTTP 201 { "order_id": "ord_8841", "status": "CONFIRMED" }'}\ntotal: ${applied + ONE_WAY} ms · half-done states visible to others: none${twice ? '\nduplicate PREPARE for tx-8841: answered from the prepare record, charged once' : ''}`,
      })
      return { input: `2PC · ${failure === 'None' ? 'no failure' : failure.toLowerCase()} → ${abort ? 'aborted' : 'committed'} in ${applied + ONE_WAY} ms, locks held ${held} ms`, steps }
    }

    // ---------- saga ----------
    steps.push({
      text: `2PC or Saga? Saga. The Order Service (coordinator) acts as the orchestrator: it writes "ord_8841 STARTED" to its Transaction Log (decision + saga state), then runs three local transactions one after another. Each commits at once in its own database. If a later one fails, the orchestrator runs undo steps (Compensations) for the earlier ones, newest first.`,
      nodes: ['2PC or Saga?', 'Transaction Log (decision + saga state)'],
      data: `saga ord_8841: STARTED\nplan: reserve stock → charge payment → create shipment\nundo plan: release stock ← refund payment ← (nothing for shipment)`,
    })

    // Step 1: always succeeds here.
    steps.push({
      text: `Step 1: the Order Service sends "reserve stock" to the Inventory Service. It commits at once in the Inventory DB (stock rows): stock goes 50 → 49 and a reservation row is saved. It holds its row lock for just ${FSYNC} ms. The reply arrives at t=${STEP} ms. Other shoppers can already see 49 in stock, even though this order isn't finished.`,
      nodes: ['Order Service (coordinator)', 'Inventory Service', 'Inventory DB (stock rows)'],
      data: `t=0→${STEP}  RESERVE ord_8841 H-204 ×1\nUPDATE stock SET available = available - 1 WHERE sku = 'H-204'   -- 50 → 49\nsaga ord_8841: STOCK_RESERVED`,
    })

    // Step 2: charge.
    let at = STEP * 2
    const charged = twice && !declined
    const doubleCharge = charged && !keyed
    steps.push({
      text: declined
        ? `Step 2: the Order Service sends "charge ${inr(PRICE)}" to the Payment Service. The bank declines the card, so the Payment Service's local transaction rolls back and it replies FAILED at t=${at} ms. Nothing was charged, so there is nothing to undo here.`
        : twice
          ? keyed
            ? `Step 2: the Order Service sends "charge ${inr(PRICE)}". The broker delivers the command twice (at-least-once delivery). The first copy charges the card. The second carries the same idempotency key, ord_8841-pay: the Payment Service finds it in Idempotency Keys (dedupe table) and returns the saved result instead of charging again. Charged once, at t=${at} ms.`
            : `Step 2: the Order Service sends "charge ${inr(PRICE)}". The broker delivers the command twice (at-least-once delivery). With no idempotency key, the Payment Service can't tell the copies apart and charges the card twice: ${inr(PRICE * 2)} taken for a ${inr(PRICE)} order.`
          : `Step 2: the Order Service sends "charge ${inr(PRICE)}" to the Payment Service. It commits in the Payment DB (ledger) and replies at t=${at} ms.`,
      nodes: declined ? ['Order Service (coordinator)', 'Payment Service', 'Payment DB (ledger)'] : keyed ? ['Payment Service', 'Idempotency Keys (dedupe table)', 'Payment DB (ledger)'] : ['Order Service (coordinator)', 'Payment Service', 'Payment DB (ledger)'],
      data: declined
        ? `CHARGE ${PRICE} (card ••4242) → DECLINED (insufficient funds)\nsaga ord_8841: PAYMENT_FAILED`
        : keyed && twice
          ? `1st delivery: key ord_8841-pay not seen → charge ${inr(PRICE)} → saved\n2nd delivery: key ord_8841-pay found → return saved result\ncharged in total: ${inr(PRICE)}`
          : doubleCharge
            ? `1st delivery: charge ${inr(PRICE)}\n2nd delivery: charge ${inr(PRICE)}   ← nothing stops it\ncharged in total: ${inr(PRICE * 2)}`
            : `CHARGE ${PRICE} (card ••4242) → OK (payment pay_3310)\nsaga ord_8841: PAYMENT_DONE`,
    })

    if (crash && !declined) {
      const resumed = at + RESTART
      steps.push({
        text: `The Order Service (coordinator) crashes at t=${at} ms, right after it logged PAYMENT_DONE. In a saga nothing else is waiting on it: the stock is already reserved, the money already taken, and no service holds a lock. It restarts after ${secs(RESTART)}, reads its Transaction Log (decision + saga state), sees the saga stopped after step 2, and carries on with step 3.`,
        nodes: ['Order Service (coordinator)', 'Transaction Log (decision + saga state)'],
        data: `crash at t=${at} ms · restart at t=${secs(resumed)}\nlog says: ord_8841 PAYMENT_DONE → next: CREATE_SHIPMENT\nlocks held by anyone during the outage: 0 · orders blocked on H-204: 0`,
      })
      at = resumed
    }

    if (declined) {
      const afterUndo = at + STEP
      steps.push({
        text: `The Order Service sees PAYMENT_FAILED and starts the undo plan. Compensations (undo steps) tells the Inventory Service to release the reserved unit: stock 49 → 50, finished at t=${afterUndo} ms. The unit was visible as "reserved" for ${afterUndo - STEP} ms, a half-done state that 2PC would never show.`,
        nodes: ['Compensations (undo steps)', 'Inventory Service', 'Inventory DB (stock rows)'],
        data: `RELEASE ord_8841 H-204 ×1   -- stock 49 → 50\nsaga ord_8841: CANCELLED\nundo steps run: 1 (release stock)`,
      })
      steps.push({
        text: `The Order Service marks the order CANCELLED in the Transaction Log (${FSYNC} ms) and answers the Client at t=${afterUndo + FSYNC} ms. No row lock was held for longer than ${FSYNC} ms in any service. The price is that a failure needed an extra undo step, and for ${afterUndo - STEP} ms the stock count was a little wrong.`,
        nodes: ['Transaction Log (decision + saga state)', 'Order Service (coordinator)', 'Client (checkout app)'],
        data: `HTTP 402 { "order_id": "ord_8841", "status": "CANCELLED", "reason": "payment declined" }\ntotal: ${afterUndo + FSYNC} ms`,
      })
      return { input: `Saga · payment declined → 1 undo step, cancelled in ${afterUndo + FSYNC} ms, no lock held over ${FSYNC} ms`, steps }
    }

    // Step 3: shipping.
    at += STEP
    steps.push({
      text: noShipping
        ? `Step 3: the Order Service sends "create shipment" to the Shipping Service. It has no courier for pincode 194101, so its local transaction fails and it replies FAILED at t=${at} ms. By now the stock is reserved and ${inr(PRICE)} is already taken from the customer.`
        : `Step 3: the Order Service sends "create shipment" to the Shipping Service. It commits in the Shipping DB (shipments) and replies at t=${at} ms: shipment SHP-5521 for pincode 560001.`,
      nodes: ['Order Service (coordinator)', 'Shipping Service', 'Shipping DB (shipments)'],
      data: noShipping
        ? `CREATE SHIPMENT ord_8841 → 194101 → FAILED (no courier serves this pincode)\nsaga ord_8841: SHIPPING_FAILED`
        : `CREATE SHIPMENT ord_8841 → 560001 → OK (SHP-5521)\nsaga ord_8841: SHIPPING_DONE`,
    })

    if (noShipping) {
      const refundDone = at + STEP
      const releaseDone = refundDone + STEP
      const cancelled = releaseDone + FSYNC
      steps.push({
        text: `Now the undo plan runs in reverse order. First, Compensations (undo steps) tells the Payment Service to refund ${inr(PRICE)} (done at t=${refundDone} ms). The refund is a new ledger row that cancels the charge: you can't un-charge a card, only pay it back.`,
        nodes: ['Compensations (undo steps)', 'Payment Service', 'Payment DB (ledger)'],
        data: `REFUND pay_3310 ${PRICE}  -- a new ledger row, +${PRICE}\n${twice && !keyed ? `warning: the duplicate charge of ${inr(PRICE)} was never recorded by the saga, so it is not refunded` : 'saga ord_8841: REFUNDED'}`,
      })
      steps.push({
        text: `Second, it tells the Inventory Service to release the reserved unit (stock 49 → 50, done at t=${releaseDone} ms). The order is marked CANCELLED at t=${cancelled} ms. The customer saw a charge for ${refundDone - (STEP * 2)} ms in our model; in real life a card refund takes days to show, so tell the customer clearly.`,
        nodes: ['Compensations (undo steps)', 'Inventory Service', 'Inventory DB (stock rows)', 'Transaction Log (decision + saga state)'],
        data: `RELEASE ord_8841 H-204 ×1   -- stock 49 → 50\nsaga ord_8841: CANCELLED\nundo steps run: 2 (refund payment, release stock) · total ${cancelled} ms`,
      })
      steps.push({
        text: `The Order Service answers the Client. ${twice && !keyed ? `The customer lost ${inr(PRICE)} for good: the second charge had no undo, because without an idempotency key it was never seen as a separate step.` : 'Every step has an undo, and every step is safe to repeat, so a retry or a crash in the middle can always be finished.'}`,
        nodes: ['Order Service (coordinator)', 'Client (checkout app)'],
        data: `HTTP 422 { "order_id": "ord_8841", "status": "CANCELLED", "reason": "cannot ship to 194101" }${twice && !keyed ? `\nmoney still missing from the customer: ${inr(PRICE)}` : ''}`,
      })
      return { input: `Saga · no courier → 2 undo steps, cancelled in ${cancelled} ms${twice && !keyed ? `, ${inr(PRICE)} lost to a duplicate charge` : ''}`, steps }
    }

    const done = at + FSYNC
    steps.push({
      text: `All three local transactions are committed. The Order Service marks the order CONFIRMED in its Transaction Log (${FSYNC} ms) and answers the Client at t=${done} ms. That is ${STEP} ms a step × 3 = ${STEP * 3} ms, plus the ${FSYNC} ms log write${crash ? `, plus the ${secs(RESTART)} restart` : ''}. A saga is slower than 2PC's parallel ${ONE_WAY * 4 + FSYNC * 3} ms, but no service ever held a lock for more than ${FSYNC} ms.`,
      nodes: ['Transaction Log (decision + saga state)', 'Order Service (coordinator)', 'Client (checkout app)'],
      data: `HTTP 201 { "order_id": "ord_8841", "status": "CONFIRMED" }\ncharged in total: ${inr(doubleCharge ? PRICE * 2 : PRICE)}${doubleCharge ? '   ← wrong: the payment command ran twice' : ''}\ntotal: ${secs(done)}`,
    })
    return { input: `Saga · ${crash ? 'coordinator crash' : 'no failure'} → confirmed in ${secs(done)}, charged ${inr(doubleCharge ? PRICE * 2 : PRICE)}`, steps }
  },
}

export const distributedTransactions: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'distributed-transactions',
  title: 'Distributed Transactions: 2PC vs Saga',
  blurb: 'How three services with three databases agree on one checkout: two-phase commit, sagas and undo steps',
  guides: ['orchestration-vs-choreography-microservices', 'scale-life-beyond-distributed-transactions', 'scale-payment-transaction-management-in-microservices-at-mercari', 'db-transaction'],
  takeaways: [
    'A normal database transaction can\'t span services that each own a database, so you need two-phase commit (2PC) or a saga.',
    '2PC gives all-or-nothing, but every service holds its locks until the coordinator answers, and a coordinator crash can freeze them for as long as it takes to restart.',
    'A saga is a chain of small local transactions; if one fails, undo steps (compensations) reverse the earlier ones, newest first.',
    'A saga is visible while half-done and has no isolation, so design for it: reserve before you charge, and show states like PENDING.',
    'Every saga step and every undo step must be safe to repeat, which means idempotency keys, because messages arrive at least once.',
    'Write the saga\'s state to a log before each step, so a crashed orchestrator carries on from where it stopped instead of starting over.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'coord', label: 'Coordinator' },
      { id: 'services', label: 'Services' },
      { id: 'data', label: 'Each service\'s own data' },
    ],
    nodes: [
      { id: 'client', label: 'Client (checkout app)', shape: 'ellipse', color: 'blue', group: null },
      { id: 'order', label: 'Order Service (coordinator)', shape: 'rectangle', color: 'violet', group: 'coord' },
      { id: 'mode', label: '2PC or Saga?', shape: 'diamond', color: 'violet', group: 'coord' },
      { id: 'txlog', label: 'Transaction Log (decision + saga state)', shape: 'rectangle', color: 'green', group: 'coord' },
      { id: 'comp', label: 'Compensations (undo steps)', shape: 'rectangle', color: 'orange', group: 'coord' },
      { id: 'inv', label: 'Inventory Service', shape: 'rectangle', color: 'violet', group: 'services' },
      { id: 'pay', label: 'Payment Service', shape: 'rectangle', color: 'violet', group: 'services' },
      { id: 'ship', label: 'Shipping Service', shape: 'rectangle', color: 'violet', group: 'services' },
      { id: 'invdb', label: 'Inventory DB (stock rows)', shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'paydb', label: 'Payment DB (ledger)', shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'shipdb', label: 'Shipping DB (shipments)', shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'idem', label: 'Idempotency Keys (dedupe table)', shape: 'rectangle', color: 'red', group: 'data' },
    ],
    edges: [
      { from: 'client', to: 'order', label: 'POST /orders', dashed: false },
      { from: 'order', to: 'txlog', label: 'log every decision and step', dashed: false },
      { from: 'order', to: 'mode', label: '', dashed: false },
      { from: 'mode', to: 'inv', label: 'PREPARE (2PC) or RESERVE (saga)', dashed: false },
      { from: 'mode', to: 'pay', label: 'PREPARE (2PC) or CHARGE (saga)', dashed: false },
      { from: 'mode', to: 'ship', label: 'PREPARE (2PC) or SHIP (saga)', dashed: false },
      { from: 'inv', to: 'invdb', label: 'lock row, update', dashed: false },
      { from: 'pay', to: 'paydb', label: 'lock row, insert', dashed: false },
      { from: 'ship', to: 'shipdb', label: 'insert shipment', dashed: false },
      { from: 'pay', to: 'idem', label: 'seen this key before?', dashed: true },
      { from: 'mode', to: 'comp', label: 'saga: a step failed', dashed: true },
      { from: 'comp', to: 'pay', label: 'REFUND', dashed: true },
      { from: 'comp', to: 'inv', label: 'RELEASE', dashed: true },
      { from: 'order', to: 'client', label: 'CONFIRMED or CANCELLED', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'orders',
        name: 'orders (Order Service)',
        columns: [
          { name: 'id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'amount_inr', type: 'integer', pk: false, fk: null, nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(status, created_at): finds orders stuck in a half-done state'],
      },
      {
        id: 'saga_log',
        name: 'saga_log (Transaction Log)',
        columns: [
          { name: 'order_id', type: 'text', pk: true, fk: 'orders.id', nullable: false, unique: false },
          { name: 'step', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'state', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'updated_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(state, updated_at): the recovery job scans for sagas that stopped'],
      },
      {
        id: 'stock',
        name: 'stock (Inventory Service)',
        columns: [
          { name: 'sku', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'available', type: 'integer', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'reservations',
        name: 'reservations (Inventory Service)',
        columns: [
          { name: 'order_id', type: 'text', pk: true, fk: 'orders.id', nullable: false, unique: false },
          { name: 'sku', type: 'text', pk: false, fk: 'stock.sku', nullable: false, unique: false },
          { name: 'qty', type: 'integer', pk: false, fk: null, nullable: false, unique: false },
          { name: 'state', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'payments',
        name: 'payments (Payment Service)',
        columns: [
          { name: 'id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'order_id', type: 'text', pk: false, fk: 'orders.id', nullable: false, unique: false },
          { name: 'idempotency_key', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'amount_inr', type: 'integer', pk: false, fk: null, nullable: false, unique: false },
          { name: 'kind', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['UNIQUE (idempotency_key): the second copy of a command hits this and is ignored'],
      },
      {
        id: 'shipments',
        name: 'shipments (Shipping Service)',
        columns: [
          { name: 'id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'order_id', type: 'text', pk: false, fk: 'orders.id', nullable: false, unique: true },
          { name: 'pincode', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [
      { from: 'orders', to: 'saga_log', kind: 'one-to-many', label: 'steps' },
      { from: 'stock', to: 'reservations', kind: 'one-to-many', label: 'reserved by' },
      { from: 'orders', to: 'reservations', kind: 'one-to-one', label: 'holds' },
      { from: 'orders', to: 'payments', kind: 'one-to-many', label: 'charges and refunds' },
      { from: 'orders', to: 'shipments', kind: 'one-to-one', label: 'ships as' },
    ],
  },
  explanation: {
    title: 'Distributed Transactions: 2PC vs Saga',
    summary:
      'A transaction is a group of changes that all happen or none does. That is easy inside one database, but a checkout changes stock, money and shipping in three services with three databases. Two-phase commit (2PC) asks every service to prepare and lock, then tells them all to commit; it is all-or-nothing, but locks are held across the network and a crashed coordinator can freeze them. A saga runs one small local transaction per service, and if a later one fails it runs undo steps (compensations) for the earlier ones. A saga never blocks, but other users can see half-done states, and every step must be safe to repeat.',
    sections: [
      {
        heading: 'Overview',
        body: 'An online shop splits checkout across three services. The Inventory Service owns stock, the Payment Service owns the ledger of charges, and the Shipping Service owns shipments. Each has its own database. A customer buys one pair of headphones (SKU H-204, ₹2,499). Three things must happen: take one unit from stock, charge the card, create a shipment.\n\nA database transaction can\'t do this, because it only works inside one database. If the charge works and shipping fails, you have taken money for something you can\'t send. Two ways to fix it:\n- **Two-phase commit (2PC)**: ask everyone "can you do it?", lock, then tell everyone to commit or abort together.\n- **Saga**: do the steps one by one, each commits at once, and undo the earlier ones if a later one fails.\n\nThe simulator runs the same checkout both ways. Try 2PC with "The coordinator crashes after the votes are in", then the saga with the same failure. Then try the saga with a payment command that arrives twice and no idempotency key.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Confirm an order only when stock is taken, the card is charged and the shipment exists.\n- If any part fails, leave nothing behind: no stuck stock, no charge without an order.\n- Survive a crash of the Order Service in the middle.\n\nHow well it must do it:\n- Checkout answers in under 200 ms when nothing fails.\n- A slow or crashed service must not freeze the stock row for every other shopper.',
      },
      {
        heading: 'Capacity estimates',
        body: 'The timings are a model: 10 ms for a message between two services (ONE_WAY), 5 ms for a disk write (FSYNC), 30 s for a coordinator restart.\n\n2PC, all three services in parallel:\n- Votes back at 10 + 5 + 10 = 25 ms. Decision logged at 30 ms. COMMIT arrives at 40 ms and is applied at 45 ms. The Client hears at 55 ms.\n- Locks are held from 10 ms to 45 ms: 35 ms.\n- If the coordinator crashes at 25 ms and restarts after 30 s, locks are held until about 30,040 ms: 30.03 s. At 40 orders a second on one hot stock row, that is 40 × 30.03 ≈ 1.2k orders stuck.\n\nSaga, one service at a time:\n- One step is 10 + 5 + 10 = 25 ms. Three steps = 75 ms, plus 5 ms to log CONFIRMED = 80 ms.\n- No lock is held longer than 5 ms (one local commit).\n- Failure at step 3: undo two steps, 2 × 25 = 50 ms more, so cancelled at 75 + 50 + 5 = 130 ms.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client (checkout app) sends POST /orders to the Order Service (coordinator).\n2. 2PC or Saga? picks the protocol. In 2PC the coordinator sends PREPARE to the Inventory Service, Payment Service and Shipping Service together. In a saga it sends one command at a time.\n3. Each service changes its own data: the Inventory DB (stock rows), the Payment DB (ledger) and the Shipping DB (shipments). In 2PC the change is held back and the rows stay locked; in a saga it is committed at once.\n4. The Order Service writes every decision and step to the Transaction Log (decision + saga state), so a crash can be recovered.\n5. The Payment Service checks Idempotency Keys (dedupe table) so a command that arrives twice is charged once.\n6. If a saga step fails, Compensations (undo steps) run the earlier steps\' undo actions in reverse order: refund, then release stock.\n7. The Order Service answers the Client: CONFIRMED or CANCELLED.',
      },
      {
        heading: 'Components',
        body: '- Client (checkout app): sends the order and waits for CONFIRMED or CANCELLED.\n- Order Service (coordinator): drives the whole checkout, decides commit or abort, and answers the client.\n- 2PC or Saga?: chooses the protocol for this kind of work.\n- Transaction Log (decision + saga state): a table or file on the coordinator\'s own disk where every decision and step is written before it is acted on.\n- Compensations (undo steps): the actions that reverse earlier saga steps: refund the charge, release the stock.\n- Inventory Service: owns stock and reservations.\n- Payment Service: owns charges and refunds.\n- Shipping Service: owns shipments.\n- Inventory DB (stock rows): the stock table; this is the hot row in a flash sale.\n- Payment DB (ledger): an append-only record of charges and refunds.\n- Shipping DB (shipments): one row per shipment.\n- Idempotency Keys (dedupe table): remembers each command\'s key and its result, so a repeat gets the saved answer.',
      },
      {
        heading: 'Key decisions',
        body: '- Use a saga across services and 2PC only inside one system that supports it well (for example, two Postgres databases you control). Most modern services pick sagas.\n- Orchestrator or choreography. An orchestrator (one service that calls the steps) is easier to follow and debug. In choreography each service reacts to events from the others: no central service, but the flow is spread across many.\n- Order the steps so the hard-to-undo one comes last. Reserve stock (easy to release) before charging (a refund takes days) before shipping (can\'t be taken back).\n- Reserve, don\'t decrement. A "reserved" state with a timeout is easier to undo than a sold item.\n- Give every command an idempotency key, and give every undo step one too. The key can be the order id plus the step name: ord_8841-pay.\n- Write the saga state to the Transaction Log in the same local transaction as the business change, or use an outbox, so you can\'t log without doing or do without logging.\n- Show honest states to users: PENDING, then CONFIRMED or CANCELLED. A saga has no isolation, so never show a half-done order as final.',
      },
      {
        heading: 'Scaling and failure',
        body: '- 2PC with a crashed coordinator leaves every participant in doubt with its locks held. That is the blocking problem. Three-phase commit and consensus-based commit (Spanner uses Paxos groups) reduce it at the cost of more rounds.\n- 2PC is as slow as its slowest participant, and it holds locks for the full round trip. Throughput on hot rows suffers: at 35 ms of locking, one stock row handles about 1,000 ÷ 35 ≈ 28 orders a second.\n- A saga step can fail after it commits but before its reply is read. The orchestrator retries, so every step must be idempotent.\n- Undo steps can fail too. Retry them until they succeed; a stuck undo needs an alert and a human.\n- Some steps can\'t be undone (an email sent, a parcel shipped). Put them last, or make the undo a new action ("sorry" email, return label).\n- A recovery job scans the Transaction Log for sagas that stopped in a half-done state and resumes or compensates them.\n- A saga is not isolated: another request can read or change data between steps. Use reservations, version numbers or states to cope.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why can\'t you just wrap a call to three services in one database transaction?\n- What does 2PC do when the coordinator dies after "yes" votes? Why is that a problem?\n- Orchestration or choreography: which would you pick, and why?\n- A refund step fails. What now?\n- How does the orchestrator find out a step happened if its reply was lost?\n- What is the outbox pattern, and what problem does it solve here?\n- How do you stop a customer seeing a half-done order?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Two-phase commit in Postgres',
        language: 'sql',
        source: `-- Needs max_prepared_transactions > 0 (it is 0 by default, which switches this off).

-- Phase 1, on the Inventory database: do the work, then promise.
BEGIN;
UPDATE stock SET available = available - 1 WHERE sku = 'H-204';
PREPARE TRANSACTION 'tx-8841';   -- written to disk; the row stays locked, even across a restart

-- Phase 2: the coordinator saw every YES vote and wrote COMMIT to its log. Now:
COMMIT PREPARED 'tx-8841';       -- makes the change visible and releases the lock
-- ...or, if any service voted NO:
ROLLBACK PREPARED 'tx-8841';

-- Transactions stuck "in doubt" while the coordinator is down:
SELECT gid, prepared, owner FROM pg_prepared_xacts;`,
      },
      {
        title: 'A saga orchestrator with undo steps',
        language: 'javascript',
        source: `// Each step has a do and an undo. Both take the same idempotency key, so a retry is safe.
const steps = [
  { name: 'stock',    run: (o) => inventory.reserve(o.id, o.sku, o.qty), undo: (o) => inventory.release(o.id, o.sku, o.qty) },
  { name: 'payment',  run: (o) => payments.charge(o.id + '-pay', o.amount), undo: (o) => payments.refund(o.id + '-refund', o.amount) },
  { name: 'shipping', run: (o) => shipping.create(o.id, o.pincode),         undo: () => {} }, // last step: nothing after it can fail
]

async function runSaga(order) {
  await log.write(order.id, 'STARTED')
  const done = []
  for (const step of steps) {
    try {
      await step.run(order)
      await log.write(order.id, step.name + '_DONE') // write BEFORE the next step, so a crash can resume
      done.push(step)
    } catch (err) {
      // A step failed: undo the finished ones, newest first. Retry each undo until it works.
      for (const s of done.reverse()) await retryForever(() => s.undo(order))
      await log.write(order.id, 'CANCELLED')
      return 'CANCELLED'
    }
  }
  await log.write(order.id, 'CONFIRMED')
  return 'CONFIRMED'
}`,
        versions: [
          {
            language: 'java',
            source: `// The same saga in Java. Each step has an action and an undo; both are idempotent.
record Step(String name, Consumer<Order> run, Consumer<Order> undo) {}

String runSaga(Order o, List<Step> steps, SagaLog log) {
  log.write(o.id(), "STARTED");
  Deque<Step> done = new ArrayDeque<>();
  for (Step step : steps) {
    try {
      step.run().accept(o);
      log.write(o.id(), step.name() + "_DONE"); // before the next step, so a crash can resume
      done.push(step);
    } catch (Exception e) {
      // Newest first: ArrayDeque.push puts the latest step at the head.
      for (Step s : done) retryForever(() -> s.undo().accept(o));
      log.write(o.id(), "CANCELLED");
      return "CANCELLED";
    }
  }
  log.write(o.id(), "CONFIRMED");
  return "CONFIRMED";
}`,
          },
          {
            language: 'python',
            source: `# The same saga in Python. Each step is (name, run, undo); both are idempotent.
def run_saga(order, steps, log):
    log.write(order.id, "STARTED")
    done = []
    for name, run, undo in steps:
        try:
            run(order)
            log.write(order.id, f"{name}_DONE")  # before the next step, so a crash can resume
            done.append(undo)
        except Exception:
            for undo_step in reversed(done):  # newest first
                retry_forever(lambda: undo_step(order))
            log.write(order.id, "CANCELLED")
            return "CANCELLED"
    log.write(order.id, "CONFIRMED")
    return "CONFIRMED"`,
          },
        ],
      },
      {
        title: 'A payment handler that is safe to repeat',
        language: 'javascript',
        source: `// The broker delivers at least once, so this may run twice for one order.
// The idempotency key makes the second run return the first run's answer.
async function charge(key, orderId, amountInr, card) {
  return db.transaction(async (tx) => {
    // UNIQUE (idempotency_key): the second insert fails, and we return what the first one saved.
    const inserted = await tx.query(
      \`INSERT INTO payments (id, order_id, idempotency_key, amount_inr, kind)
       VALUES (gen_id(), $1, $2, $3, 'charge')
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id\`,
      [orderId, key, amountInr],
    )
    if (inserted.rowCount === 0) {
      return (await tx.query('SELECT id FROM payments WHERE idempotency_key = $1', [key])).rows[0]
    }
    await bank.capture(card, amountInr, { idempotencyKey: key }) // pass the key on to the bank as well
    return inserted.rows[0]
  })
}`,
      },
    ],
    related: ['Idempotent payments', 'Message queue', 'Kafka', 'Locking', 'Ticket booking'],
  },
  simulator,
}
