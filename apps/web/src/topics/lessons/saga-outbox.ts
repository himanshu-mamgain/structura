import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'One order, three databases',
      text: 'Order 5001 must reserve 2 books, charge ₹2,998 and book a courier. Each of those lives in a different service with its own database. There is no single transaction that covers all three.',
      focus: ['Order Service', 'Inventory Service', 'Payment Service', 'Shipping Service'],
      example: '2 × ₹1,499 = ₹2,998',
    },
    {
      title: 'A saga: small steps',
      text: 'A saga runs the order as a chain of local transactions, one per service. Each step commits on its own, then the next one starts.',
      focus: ['Saga Orchestrator', 'Inventory DB', 'Payments DB (+ processed messages)'],
      remember: 'A saga is a chain of local transactions.',
    },
    {
      title: 'Undo with compensations',
      text: 'Every step that a later failure could strand has a compensation: release the stock, refund the money. If payment fails, the finished steps are undone in reverse order.',
      focus: ['Step failed?', 'Inventory Service'],
      example: 'payment declined → release 2 copies (stock 5 → 7) → cancel order',
    },
    {
      title: 'Hardest to undo goes last',
      text: 'Releasing stock is instant. A refund takes days. A parcel can\'t be un-sent. So reserve first, charge second, ship last.',
      focus: ['Inventory Service', 'Payment Service', 'Shipping Service'],
    },
    {
      title: 'Orchestration or choreography',
      text: 'An orchestrator sends each command and keeps track of the steps. With choreography, services react to each other\'s events. Beyond 3 or 4 steps, an orchestrator is far easier to follow.',
      focus: ['Saga Orchestrator', 'Message Broker (Kafka)'],
    },
    {
      title: 'The dual-write problem',
      text: 'Saving the order and publishing OrderCreated are two writes to two systems. Crash between them and the event is lost: the order waits in PENDING for ever.',
      focus: ['Order Service', 'Message Broker (Kafka)'],
      remember: 'Never commit, then publish.',
    },
    {
      title: 'The transactional outbox',
      text: 'Write the event as a row in an outbox table, in the same transaction as the order. A relay polls the table, publishes the rows and marks them sent.',
      focus: ['Orders DB (orders + outbox)', 'Outbox Relay'],
      example: "BEGIN;\nINSERT INTO orders … ;\nINSERT INTO outbox … 'OrderCreated' … ;\nCOMMIT;",
    },
    {
      title: 'Duplicates: the inbox',
      text: 'Brokers deliver at least once, so a message can arrive twice. The consumer saves the message id with the work, in one transaction. A repeat finds the id and does nothing.',
      focus: ['Payment Service', 'Payments DB (+ processed messages)'],
      example: "INSERT INTO processed_messages VALUES ('msg-202')\nON CONFLICT DO NOTHING;  -- 0 rows → skip",
      remember: 'Every consumer must be idempotent.',
    },
  ],
  quiz: [
    {
      question: 'Payment is declined after the stock was reserved. What does the saga do?',
      options: ['Roll back the inventory database', 'Release the reserved stock, then cancel the order', 'Retry the card until it works', 'Ship anyway and charge later'],
      answer: 1,
      why: 'The stock step already committed, so a compensation undoes it. A declined card is a permanent failure, so it isn\'t retried.',
    },
    {
      question: 'Why write the event into an outbox table instead of sending it straight to Kafka?',
      options: ['Kafka is slow', 'So the event and the order are saved in one transaction, and a crash can\'t lose the event', 'Outbox tables are encrypted', 'It avoids needing a broker'],
      answer: 1,
      why: 'Two writes to two systems can\'t be atomic. The outbox makes the event a database write, and a relay publishes it later.',
    },
    {
      question: 'A PaymentRequested message arrives twice. What prevents a double charge?',
      options: ['Kafka never sends duplicates', 'A bigger timeout', 'A circuit breaker', 'Recording the message id in an inbox table in the same transaction as the charge'],
      answer: 3,
      why: 'The second insert of the same id inserts nothing, so the consumer knows it already did the work.',
    },
  ],
}

export default lesson
