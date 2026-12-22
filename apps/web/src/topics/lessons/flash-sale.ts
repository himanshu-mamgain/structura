import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'The problem',
      text: 'A shop sells 100 sneakers at 12:00. 500k people press Buy in the first 2 seconds. That is about 200k clicks a second. The shop must not sell a pair twice, and it must not fall over.',
      focus: ['Shoppers (browser and app)', 'Order API'],
      example: '500k × 80% = 400k clicks\n400k ÷ 2 s = 200k a second',
    },
    {
      title: 'The race',
      text: 'The simple code reads the stock, then writes stock − 1 a little later. Two shoppers can read "1 left" at the same time. Both buy it. This is a race, and it is called overselling.',
      focus: ['Order API', 'Orders DB (Postgres)'],
      example: 'A reads 1, B reads 1\nA writes 0, B writes 0\n→ 2 orders, 1 unit',
      remember: 'Check and subtract must be one step.',
    },
    {
      title: 'A row lock',
      text: 'A database can lock the stock row, so one request runs at a time. It is correct. But each request holds the row for about 5 ms. That is only 200 requests a second, far too few for 200k.',
      focus: ['Orders DB (Postgres)'],
      example: '1000 ms ÷ 5 ms = 200 a second',
    },
    {
      title: 'An atomic counter in Redis',
      text: 'Redis keeps the stock in memory. A small Lua script checks "is there stock?" and subtracts 1 in one step, and nothing else can run in between. One script takes about 0.02 ms, which is 50k a second.',
      focus: ['Order API', 'Stock Counter (Redis, Lua script)'],
      example: 'if stock > 0 then DECR; answer "yours"\nelse answer "sold out"',
      remember: 'One script, one step, no race.',
    },
    {
      title: 'A waiting room',
      text: 'The CDN serves the page, so the crowd never reaches your servers. A waiting room lets in only about 10 times the stock, such as 1,000 shoppers, 100 a second. The others get a quick "try later" at the edge.',
      focus: ['CDN and Edge Cache', 'Waiting Room (admits 10× the stock)'],
      example: '100 units × 10 = 1,000 admitted\n1,000 ÷ 100 a second = 10 seconds',
    },
    {
      title: 'A queue to the database',
      text: 'Only the 100 winners need an order row. The API puts each winner on a queue and answers "202 Accepted" at once. Workers write the rows at a steady pace. A unique rule on (sale, user) makes a repeated event harmless.',
      focus: ['Order Queue (Kafka)', 'Order Workers', 'Orders DB (Postgres)'],
      example: '100 orders × 5 ms = 500 ms of worker time',
    },
    {
      title: 'Holds that expire',
      text: 'A winner has 10 minutes to pay. Some never do. Say 32 of 100 walk away. A timer cancels those orders and adds 32 units back to the counter, so other shoppers can buy them.',
      focus: ['Payment Service', 'Hold Expiry Timer'],
      example: '100 held, 68 paid, 32 never paid\n→ timer adds 32 back → 100 sold',
      remember: 'No timer means lost stock.',
    },
    {
      title: 'When Redis forgets',
      text: 'Redis lives in memory and can lose a second of writes in a crash. So the Orders DB is the record of truth. After a restart, rebuild the counter from it: total − held − paid.',
      focus: ['Stock Counter (Redis, Lua script)', 'Orders DB (Postgres)'],
      example: '100 total − 68 paid − 0 held = 32 left',
    },
  ],
  quiz: [
    {
      question: 'Two shoppers read "1 left" at the same moment and both buy it. What is this bug called?',
      options: ['A cache miss', 'A race condition that causes overselling', 'A deadlock', 'A slow query'],
      answer: 1,
      why: 'The check and the subtract were two steps, and another request ran between them. Making them one atomic step fixes it.',
    },
    {
      question: 'Why is a Redis Lua script better than a row lock for the stock counter?',
      options: ['It is less correct but simpler', 'It runs in one step and answers in about 0.02 ms, so it handles about 50k a second instead of 200', 'It stores orders forever', 'It needs no database'],
      answer: 1,
      why: 'Both are correct, but a lock holds the row for about 5 ms per request, which caps it near 200 a second. The script is in memory and finishes in microseconds.',
    },
    {
      question: '30 of 100 winners never pay, and there is no hold timer. What happens?',
      options: ['The 30 units go back on sale by themselves', 'The sale is cancelled', 'The 30 units stay held and are never sold', 'Redis deletes them'],
      answer: 2,
      why: 'Nothing gives the units back unless something does. A timer that cancels old unpaid holds and adds each unit to the counter fixes it.',
    },
  ],
}

export default lesson
