import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Don\'t poll, get told',
      text: 'A webhook is a call your system makes to a URL the customer gave you, when something happens. Without it, the customer must ask your API every few seconds, "anything new?", and most answers are empty.',
      focus: ['Event Source', 'Customer Endpoint'],
      example: 'invoice.paid → POST https://api.acme.example/hooks',
    },
    {
      title: 'Write the event first',
      text: 'The event is saved in the same database transaction as the change. If the change rolls back, so does the event. If the server crashes, the event is still there to send.',
      focus: ['Event Source', 'Event Store'],
      remember: 'Save first, send later.',
    },
    {
      title: 'One event, many tasks',
      text: 'The Dispatcher asks which endpoints listen to this event type. It makes one delivery task for each, and puts them on a queue. Every customer now succeeds or fails on its own.',
      focus: ['Dispatcher', 'Subscription DB', 'Delivery Queue'],
    },
    {
      title: 'Prove the call is yours',
      text: 'Anyone can POST to a public URL. So each call carries a signature: an HMAC (a keyed hash) of the timestamp and the body, made with a secret only you and the customer know. The customer recomputes it and checks the time is fresh.',
      focus: ['Delivery Workers', 'Customer Endpoint'],
      example: 'HMAC-SHA256(secret, "1765585800." + body)\n→ 8ddd699e…499554',
    },
    {
      title: 'Failure is normal',
      text: 'The customer\'s server may be down or slow. Any answer that is not 2xx, and any timeout, is a failure. The worker keeps a short timeout, around 10 seconds, so it is never stuck waiting.',
      focus: ['Delivery Workers', 'Customer Endpoint', 'Delivery Log'],
    },
    {
      title: 'Retry with growing waits',
      text: 'The Retry Scheduler tries again later. Each wait doubles, which is exponential backoff, and a little random jitter stops many tasks from retrying at the same second. After the last attempt, the task goes to the Dead Letter Queue.',
      focus: ['Retry Scheduler', 'Delivery Queue', 'Dead Letter Queue'],
      example: 'Waits: 30 s, 60 s, 120 s, 240 s…\nAttempts at 0, 30, 90, 210, 450, 930 s',
      remember: 'Give a broken server room to recover.',
    },
    {
      title: 'At least once',
      text: 'If the customer\'s 200 OK is lost on the way back, you will retry, and the customer sees the event twice. So every attempt carries the same event id, and the customer saves the ids it has handled and skips repeats.',
      focus: ['Customer Endpoint', 'Delivery Log'],
      remember: 'Duplicates are normal. Make them harmless.',
    },
    {
      title: 'One bad endpoint',
      text: 'Workers are shared by all customers. A slow endpoint holds a worker for the whole timeout on every call. At 1k events a second and 10 seconds each, that is 10k workers wanted from a pool of 500.',
      focus: ['Delivery Workers', 'Delivery Queue', 'Customer Endpoint'],
      example: '1k/s × 10 s = 10k workers wanted\npool = 500 → everyone else waits',
    },
    {
      title: 'Open the circuit',
      text: 'A circuit breaker watches each endpoint. After 5 failures in a row, it opens for 60 seconds: tasks wait without holding a worker, and one probe checks whether the server is back. Other customers carry on.',
      focus: ['Circuit State', 'Delivery Workers'],
    },
    {
      title: 'Show and replay',
      text: 'Keep every attempt in the Delivery Log, so the customer can see what happened. Failed tasks wait in the Dead Letter Queue, and the customer replays them once the endpoint is fixed.',
      focus: ['Delivery Log', 'Dead Letter Queue'],
    },
  ],
  quiz: [
    {
      question: 'Why write the event in the same transaction as the business change?',
      options: ['It makes the HTTP call faster', 'The event can\'t be lost, and can\'t be sent for a change that rolled back', 'It removes the need for retries', 'It signs the payload'],
      answer: 1,
      why: 'Both succeed or both fail together. The delivery itself happens later, from a queue.',
    },
    {
      question: 'A customer\'s endpoint was down for 10 minutes. Retries wait 30 s, 60 s, 120 s… for 8 attempts. Does the event get through?',
      options: ['No, it gives up after 5 minutes', 'Yes, attempt 6 at 930 s (15.5 minutes) works', 'Only with fixed retries', 'Only if the customer asks'],
      answer: 1,
      why: 'Attempts are at 0, 30, 90, 210, 450 and 930 s. The endpoint is back at 600 s, so the attempt at 930 s succeeds.',
    },
    {
      question: 'Why does the receiver need to store event ids?',
      options: ['To compute the signature', 'To pick a retry time', 'Delivery is at-least-once, so the same event can arrive twice', 'To open the circuit'],
      answer: 2,
      why: 'A lost 200 OK leads to a retry. The receiver skips ids it has already handled.',
    },
  ],
}

export default lesson
