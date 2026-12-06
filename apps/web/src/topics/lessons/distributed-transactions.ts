import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'One checkout, three databases',
      text: 'A customer buys headphones for ₹2,499. Stock lives in the Inventory Service, money in the Payment Service, and parcels in the Shipping Service. Each has its own database. A normal database transaction only works inside one database.',
      focus: ['Client (checkout app)', 'Order Service (coordinator)', 'Inventory Service', 'Payment Service', 'Shipping Service'],
      example: 'take 1 unit from stock\ncharge ₹2,499\ncreate a shipment\n→ all three, or none',
      remember: 'A transaction can\'t span services.',
    },
    {
      title: 'Two-phase commit: ask, then decide',
      text: 'Two-phase commit (2PC) has a coordinator. Phase 1: it asks each service to prepare. Each does the work, locks its rows, and votes yes or no. Phase 2: if all voted yes, the coordinator says commit. If anyone voted no, it says abort.',
      focus: ['Order Service (coordinator)', 'Inventory DB (stock rows)', 'Payment DB (ledger)', 'Shipping DB (shipments)'],
      example: 'PREPARE TRANSACTION \'tx-8841\';\nCOMMIT PREPARED \'tx-8841\';',
    },
    {
      title: 'The good part of 2PC',
      text: 'It is all-or-nothing. Nobody ever sees a half-done order. In our model it takes 55 ms, and each service holds its locks for 35 ms. That is why banks and databases use it inside one system.',
      focus: ['Transaction Log (decision + saga state)'],
      example: 'votes back: 25 ms\ndecision logged: 30 ms\nlocks released: 45 ms\nanswer to client: 55 ms',
    },
    {
      title: 'The bad part: blocking',
      text: 'After a service votes yes, it can\'t change its mind. If the coordinator crashes now, all three services wait with their locks held. If it takes 30 s to restart, and 40 orders a second want the same stock row, about 1,201 orders get stuck.',
      focus: ['Order Service (coordinator)', 'Inventory DB (stock rows)'],
      example: '40 orders/s × 30.03 s ≈ 1,201 orders blocked',
      remember: '2PC blocks when the coordinator dies.',
    },
    {
      title: 'A saga: small steps with undo',
      text: 'A saga skips the big lock. Each service commits its own part straight away: reserve stock, then charge, then ship. If a step fails, the saga runs undo steps for the finished ones. The undo is called a compensation.',
      focus: ['2PC or Saga?', 'Compensations (undo steps)'],
      example: 'reserve stock  ↔ release stock\ncharge payment ↔ refund\ncreate shipment ↔ (last, no undo)',
    },
    {
      title: 'Undo in reverse order',
      text: 'Shipping fails because no courier serves pincode 194101. The saga refunds the payment first, then releases the stock: newest step first. A refund is a new ledger row that cancels the charge. It does not erase the charge.',
      focus: ['Compensations (undo steps)', 'Payment DB (ledger)', 'Inventory DB (stock rows)'],
      example: 'saga ord_8841: STOCK_RESERVED → PAYMENT_DONE → SHIPPING_FAILED\nundo: REFUND pay_3310 → RELEASE H-204\n→ CANCELLED in 130 ms',
      remember: 'Undo runs newest first.',
    },
    {
      title: 'What a saga costs you',
      text: 'There is no isolation. For a short time the stock shows 49 though the order may be cancelled, and the customer may see a charge before the refund. Show honest states like PENDING, and put the hardest step to undo last.',
      focus: ['Inventory DB (stock rows)', 'Client (checkout app)'],
      example: 'order status: PENDING → CONFIRMED or CANCELLED',
    },
    {
      title: 'Every step must be safe to repeat',
      text: 'Brokers deliver a message at least once, so the payment command can arrive twice. Without an idempotency key the card is charged ₹2,499 × 2 = ₹4,998. With the key ord_8841-pay, the second copy gets the saved result.',
      focus: ['Payment Service', 'Idempotency Keys (dedupe table)'],
      example: 'INSERT INTO payments (…, idempotency_key)\nON CONFLICT (idempotency_key) DO NOTHING',
      remember: 'Retries are normal, so make steps idempotent.',
    },
    {
      title: 'Log before you act',
      text: 'The orchestrator writes each step to the Transaction Log before it moves on. If it crashes after payment and restarts 30 s later, it reads the log and carries on with shipping. No other service was holding a lock in the meantime.',
      focus: ['Transaction Log (decision + saga state)', 'Order Service (coordinator)'],
      example: 'log: ord_8841 PAYMENT_DONE\nrestart → next step: CREATE_SHIPMENT',
    },
  ],
  quiz: [
    {
      question: 'In 2PC, the coordinator crashes after all services voted yes. What happens to them?',
      options: ['They commit by themselves', 'They roll back after 1 second', 'They wait in doubt, holding locks, until the coordinator is back', 'They elect a new coordinator at once'],
      answer: 2,
      why: 'A service that voted yes promised it can commit, so it can\'t abort alone, and it can\'t commit without the answer.',
    },
    {
      question: 'A saga\'s shipping step fails after stock was reserved and the card was charged. What runs?',
      options: ['A rollback of all three databases', 'Refund the payment, then release the stock', 'Release the stock, then refund the payment', 'Nothing, the saga just retries forever'],
      answer: 1,
      why: 'Undo steps run newest first, so the charge is refunded before the stock is released.',
    },
    {
      question: 'Why does every saga step need an idempotency key?',
      options: ['To make steps run faster', 'To make 2PC unnecessary', 'To encrypt the command', 'Because the same command can be delivered twice, and it must have one effect'],
      answer: 3,
      why: 'Messages arrive at least once. The key lets the service return the saved result instead of charging again.',
    },
  ],
}

export default lesson
