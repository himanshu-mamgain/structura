import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Where does the code go?',
      text: 'These patterns arrange the code inside one service. The example: cancel order 91 for ₹480. Placed gets ₹480 back, preparing gets ₹240, out for delivery is rejected.',
      focus: ['Client', 'HTTP Controller'],
    },
    {
      title: 'Layered: a stack',
      text: 'A layered app goes controller → service → repository → database. Each layer calls the one below. Simple, but the service imports the database code.',
      focus: ['HTTP Controller', 'Use Case (CancelOrder)', 'Postgres Adapter'],
    },
    {
      title: 'Hexagonal: a core with ports',
      text: 'The business rules sit in the core. The core says what it needs as interfaces, called ports: "load an order", "refund money". It never imports Postgres or Stripe.',
      focus: ['Use Case (CancelOrder)', 'Repository Port', 'Payment Port'],
      remember: 'Ports belong to the core.',
    },
    {
      title: 'Adapters plug in',
      text: 'An adapter connects one technology to one port. The Postgres Adapter implements the Repository Port; the Stripe Adapter implements the Payment Port. One place at start-up wires them in.',
      focus: ['Postgres Adapter', 'Stripe Adapter', 'Repository Port', 'Payment Port'],
    },
    {
      title: 'The dependency rule',
      text: 'Source code dependencies point inward. The database adapter depends on the core, never the other way round. That is all clean architecture asks.',
      focus: ['Dependency points inward?'],
      remember: 'Outside knows the core. The core knows nothing outside.',
    },
    {
      title: 'Rules belong in the entity',
      text: 'Put "can\'t cancel once out for delivery" inside order.cancel(). Then every way in, HTTP or Kafka, goes through the same check and can\'t skip it.',
      focus: ['Order (domain entity)', 'Kafka Consumer', 'HTTP Controller'],
      example: 'preparing: 480 ÷ 2 = ₹240 refund',
    },
    {
      title: 'Swap and test',
      text: 'Moving to DynamoDB is one new adapter and one line of wiring. Tests plug in-memory fakes into the same ports and run in milliseconds.',
      focus: ['In-Memory Fake (tests)', 'Repository Port'],
    },
    {
      title: 'Domain-driven design',
      text: 'DDD uses the business\'s own words in the code. An aggregate, like an Order with its lines, is changed only through its root, so its rules always hold.',
      focus: ['Order (domain entity)', 'Domain Event (OrderCancelled)'],
    },
    {
      title: 'Bounded contexts',
      text: '"Order" means a cart in ordering, a cooking ticket in the kitchen and a parcel in delivery. Each context keeps its own model. Contexts make good service boundaries.',
      focus: ['Use Case (CancelOrder)'],
      remember: 'Small CRUD apps don\'t need all this.',
    },
  ],
  quiz: [
    {
      question: 'In hexagonal architecture, who defines the OrderRepository interface?',
      options: [
        'The Postgres driver',
        'The web framework',
        'The core (application and domain)',
        'The database administrator',
      ],
      answer: 2,
      why: 'Ports belong to the core and use its words. Adapters outside implement them, so dependencies point inward.',
    },
    {
      question: 'Where should "an order out for delivery can\'t be cancelled" live?',
      options: [
        'In the Order entity',
        'In the HTTP controller',
        'In a SQL trigger only',
        'In the Kafka consumer',
      ],
      answer: 0,
      why: 'It is an invariant: it must hold on every path. Inside order.cancel(), no caller can skip it or need a copy.',
    },
    {
      question: 'What changes in the core when you move from Postgres to DynamoDB?',
      options: [
        'Every use case',
        'Nothing: a new adapter and one line of wiring',
        'The entities',
        'The HTTP controller',
      ],
      answer: 1,
      why: 'The core only knows the Repository Port. A DynamoDB adapter implements the same port, and the wiring picks it.',
    },
  ],
}

export default lesson
