import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'A monolith is one program',
      text: 'The whole shop is one codebase, one build and one deploy, with one database. Parts call each other as plain functions. It is the simplest way to start.',
      focus: ['Monolith App', 'Shared Database'],
    },
    {
      title: 'One transaction',
      text: 'In a monolith, reserving stock, saving the order and saving the payment happen in one database transaction. Either everything is saved or nothing is.',
      focus: ['Orders Module', 'Catalog Module', 'Payments Module', 'Shared Database'],
      example: 'BEGIN; reserve stock; insert order; insert payment; COMMIT;',
    },
    {
      title: 'Modules with walls',
      text: 'A modular monolith is still one deployable, but each module may only use the others\' public functions. A lint rule or a build check enforces it.',
      focus: ['Catalog Module', 'Orders Module', 'Payments Module'],
      remember: 'Start here: a modular monolith.',
    },
    {
      title: 'Microservices own their data',
      text: 'Each microservice is its own program with its own database and its own team. No service reads another\'s tables; it asks through an API or listens to events.',
      focus: ['Catalog Service', 'Catalog DB', 'Order Service', 'Orders DB'],
    },
    {
      title: 'Scale only the busy part',
      text: 'In a sale, browsing grows ten times. A monolith needs 19 copies of everything: 38 GB. With services, only the catalog grows: 13 small instances, 6.5 GB.',
      focus: ['Catalog Service', 'Monolith App'],
      example: '9,100 ÷ 500 = 19 copies vs 9 + 2 + 2 instances',
    },
    {
      title: 'The network has a price',
      text: 'Calls between services cross the network and can fail. Three services in a row at 99.9% each are up only 99.7% together, about 130 minutes down a month.',
      focus: ['API Gateway', 'Order Service', 'Payment Service'],
      example: '0.999 × 0.999 × 0.999 = 0.997',
    },
    {
      title: 'No shared transaction',
      text: 'Stock, order and payment now live in three databases. If the charge fails, the Order Service must undo the stock hold itself. This is a saga.',
      focus: ['Order Service', 'Catalog Service', 'Payment Service'],
      remember: 'Across services: sagas and events, not transactions.',
    },
    {
      title: 'A backend for each app',
      text: 'A BFF is a small backend made for one client, like the mobile app. The phone makes one call; the BFF calls three services nearby and returns only what the screen shows.',
      focus: ['Mobile App', 'Mobile BFF'],
    },
    {
      title: 'Split with a strangler fig',
      text: 'Don\'t rewrite. Make one part a module, put a router in front, build the new service, move its data, switch traffic, then delete the old code. Repeat.',
      focus: ['API Gateway', 'Monolith App', 'Payment Service'],
    },
  ],
  quiz: [
    {
      question: 'What is a distributed monolith?',
      options: [
        'A monolith running on several servers',
        'Services that share a database or must deploy together',
        'A modular monolith with many modules',
        'A monolith behind an API gateway',
      ],
      answer: 1,
      why: 'If services share data or deploy together, you pay every cost of microservices but lose their independence.',
    },
    {
      question: 'Each of three services in a chain is up 99.9%. How available is the chain?',
      options: [
        '99.9%',
        '99.99%',
        '97%',
        'About 99.7%',
      ],
      answer: 3,
      why: 'Availabilities multiply: 0.999³ ≈ 0.997, about 130 minutes down a month instead of 43.',
    },
    {
      question: 'Five engineers start a new product. What is usually the best start?',
      options: [
        'A modular monolith',
        'Ten microservices on Kubernetes',
        'An enterprise service bus',
        'One service per database table',
      ],
      answer: 0,
      why: 'It keeps simple calls, one transaction and one deploy, and its module boundaries can become services later if needed.',
    },
  ],
}

export default lesson
