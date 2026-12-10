import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Three sides',
      text: 'A delivery app serves three people at once. A customer wants food fast and warm. A restaurant wants orders it can cook. A courier wants good pay and less waiting. Every design choice trades one against another.',
      focus: ['Customer App', 'Restaurant Tablet', 'Courier App'],
    },
    {
      title: 'The order is a state machine',
      text: 'An order moves through steps: placed, accepted, assigned, picked up, delivered. Each step is a conditional update in the database. A late or repeated event finds the state already changed, so it does nothing.',
      focus: ['Order Service', 'Orders DB (PostgreSQL)'],
      example: "UPDATE orders SET state = 'ACCEPTED'\n  WHERE id = 'ord_1' AND state = 'PLACED'",
      remember: 'Change state with a condition, never with a blind write.',
    },
    {
      title: 'Events, not calls',
      text: 'When the kitchen accepts, the Order Service writes an event to Kafka and returns. The Dispatch Service reads it. If Dispatch is down, customers can still order, and the orders are matched when it returns.',
      focus: ['Order Service', 'Order Events (Kafka)', 'Dispatch Service'],
    },
    {
      title: 'Who is near the kitchen?',
      text: 'Couriers send their position every 4 seconds. The Location Service keeps the latest one in a Redis geo index. Asking "who is within 3 km?" reads a few map cells, not every courier. At the peak, 200k couriers means 50k writes a second.',
      focus: ['Courier App', 'Location Service', 'Courier Location Index (Redis)'],
      example: '200k couriers ÷ 4 s\n= 50k pings a second',
    },
    {
      title: 'One order, one courier',
      text: 'The Dispatch Service offers an order to a courier, with 30 seconds to answer. If the courier declines or is silent, it tries the next one. The database decides the winner with a conditional update, so two couriers can never both get the order.',
      focus: ['Dispatch Service', 'Courier App', 'Order Service'],
      example: "UPDATE orders SET courier_id = 7\n  WHERE id = 'ord_1' AND courier_id IS NULL",
      remember: 'One row changed means you won.',
    },
    {
      title: 'Nearest courier is not always best',
      text: 'Food takes 10 to 20 minutes to cook. A courier sent at once may stand at the counter. In the test with 20 couriers, nearest-at-once made couriers wait 8.1 minutes for food. Sending them just in time cut that to 0.2 minutes.',
      focus: ['Dispatch Service', 'Restaurant Tablet'],
      example: 'send at = ready time − ride time',
    },
    {
      title: 'But not when couriers are scarce',
      text: 'Just in time needs spare couriers. In the lunch rush with 12 couriers, it made the average delivery slower: 52.0 minutes against 46.1. Late orders pile up, and no courier is free to take them.',
      focus: ['Dispatch Service', 'Courier Location Index (Redis)'],
      remember: 'Supply decides which rule wins.',
    },
    {
      title: 'Push the map',
      text: 'The customer\'s map must move every few seconds. If every phone asked the server each 2 seconds, that would be a huge load. Instead the Tracking Gateway keeps a WebSocket open and pushes each new position.',
      focus: ['Courier App', 'Location Service', 'Tracking Gateway (WebSocket)', 'Customer App'],
    },
  ],
  quiz: [
    {
      question: 'Two couriers accept the same order at the same moment. What stops both from getting it?',
      options: ['A faster server', 'A conditional update: set the courier only where none is set yet', 'Asking the customer', 'Giving each courier a different Kafka topic'],
      answer: 1,
      why: 'The database runs one update first. The second finds the courier already set, changes 0 rows, and knows it lost.',
    },
    {
      question: 'Why does the Order Service write an event to Kafka instead of calling the Dispatch Service directly?',
      options: ['Kafka is faster than HTTP', 'Orders still succeed when Dispatch is down', 'Couriers read Kafka', 'It saves database space'],
      answer: 1,
      why: 'The event waits in the log. Dispatch reads it when it is up, so checkout never depends on it.',
    },
    {
      question: 'When does "just in time" dispatch do worse than "nearest courier at once"?',
      options: ['When couriers are scarce and orders pile up', 'When the food is cooked fast', 'When there is only one restaurant', 'Never'],
      answer: 0,
      why: 'Holding couriers back only helps when there are spare ones. In the lunch rush with 12 couriers it was slower: 52.0 minutes against 46.1.',
    },
  ],
}

export default lesson
