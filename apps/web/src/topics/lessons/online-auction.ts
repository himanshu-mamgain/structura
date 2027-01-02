import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'The problem',
      text: 'A seller lists a rare guitar at $100. People bid, and the highest bid wins at the end time. Most bids come in the last seconds. In our test, 841 of 1,200 bids arrive in the last 5 seconds, about 168 a second for one item.',
      focus: ['Bidders and Watchers (browser and app)', 'Auction API'],
      example: '841 bids ÷ 5 s ≈ 168 bids a second',
    },
    {
      title: 'The lower bid that wins',
      text: 'The simple code reads the top bid, checks the new bid, and writes it a little later. Two bids can both pass the check. Then the one written last wins, even if it is lower. The price goes down and the wrong person wins.',
      focus: ['Auction API', 'Auction DB (Postgres)'],
      example: 'A bids $2,100 and B bids $2,090\nA writes at 20 ms, B writes at 26 ms\n→ top bid is now $2,090',
      remember: 'The price may only go up.',
    },
    {
      title: 'A versioned row',
      text: 'The row holds a version number. A bid writes only if the version is still the one it read. If not, someone was first, so the bidder reads again and retries. This is correct, but a hot auction makes many bidders collide.',
      focus: ['Auction DB (Postgres)'],
      example: 'UPDATE … WHERE id = 88 AND version = 41\n0 rows changed → read again, retry',
    },
    {
      title: 'One writer per auction',
      text: 'Send every bid for one auction to the same program, the owner. The router picks it by hashing the auction id. The owner takes bids one at a time, so bids wait in a line and nothing collides. One check takes about 0.2 ms.',
      focus: ['Bid Router (by auction id)', 'Auction Owner (one writer per auction)'],
      example: '88 mod 8 = 0 → owner 0\n1000 ms ÷ 0.2 ms = 5,000 bids a second',
      remember: 'One writer turns a race into a line.',
    },
    {
      title: 'Order and the clock',
      text: 'The owner gives each accepted bid the next number in its own count: 5021, 5022, 5023. It also decides "on time" with the server clock. A phone clock can be seconds wrong, so it never counts. The bid is saved in the log before the owner says "accepted".',
      focus: ['Auction Owner (one writer per auction)', 'Bid Log (Kafka)'],
      example: 'seq 5022  $2,100  accepted\n$2,090 arrives later → refused, too low',
    },
    {
      title: 'Soft close',
      text: 'With a fixed end, the last bidder wins because nobody can answer. This is sniping. With a soft close, a bid in the last 10 seconds moves the end to 10 seconds after it. In our test the end moved from 60.00 s to 73.85 s.',
      focus: ['Auction Owner (one writer per auction)', 'Close Timer'],
      example: 'bid at 59.62 s → new end 69.62 s',
    },
    {
      title: 'Proxy bidding',
      text: 'Bidders type a maximum, not a bid. The system bids for them only as much as needed. The top bidder pays the second-highest maximum plus one step, never more than their own maximum.',
      focus: ['Auction Owner (one writer per auction)', 'Auction DB (Postgres)'],
      example: 'maximums $3,000, $2,700, $2,100\nprice = $2,700 + $5 = $2,705',
    },
    {
      title: 'Tell 20k watchers',
      text: 'If every bid were sent to 20k watchers, 626 bids would make 12.52 million messages. Instead the gateway sends the newest price at most every 250 ms. That made 158 × 20k = 3.16 million messages. The page can always re-read the price, so a missed push is harmless.',
      focus: ['Update Gateway (WebSocket or SSE)', 'Bidders and Watchers (browser and app)'],
      example: '626 × 20,000 = 12.52 million\n158 × 20,000 = 3.16 million',
      remember: 'A push is a notice, not the truth.',
    },
    {
      title: 'After the bell',
      text: 'The Close Timer stops new bids, writes the winner and starts the payment. Closing must be safe to run twice. If the card fails, offer the item to the second-highest bidder.',
      focus: ['Close Timer', 'Payment Service', 'Notification Service'],
      example: 'close(88) twice → one winner, one charge',
    },
  ],
  quiz: [
    {
      question: 'Two bids ($2,100 and $2,090) both pass the check, and the lower one is written last. What is this bug called?',
      options: ['A cache miss', 'A deadlock', 'A lost update: a write that replaces another without looking at it', 'A slow query'],
      answer: 2,
      why: 'The check and the write were two steps. The second write replaced the first, so the price went down. One owner per auction, or a versioned row, stops it.',
    },
    {
      question: 'Why does the owner use its own sequence number and the server clock instead of the phone time?',
      options: ['Phone clocks can be seconds wrong, so they cannot decide order or on time', 'Phones cannot send numbers', 'It saves disk space', 'Servers are always faster'],
      answer: 0,
      why: 'The same bid could be on time on one phone and late on another. The owner is the one place that sees all bids, so its count is the true order.',
    },
    {
      question: 'Asha typed a maximum of $3,000, Ben $2,700 and Chen $2,100. The step is $5. What does Asha pay with proxy bidding?',
      options: ['$3,000', '$2,100', '$2,705', '$2,700 + $5 + $5'],
      answer: 2,
      why: 'The top bidder pays the second-highest maximum plus one step: $2,700 + $5 = $2,705, never more than her own maximum.',
    },
  ],
}

export default lesson
