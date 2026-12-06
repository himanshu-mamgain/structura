import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'What an exchange does',
      text: 'A stock exchange pairs people who want to buy a share with people who want to sell it. It must be fast, fair and exact. A lost order means real money lost.',
      focus: ['Trader (Broker App)', 'Order Gateway'],
    },
    {
      title: 'The order book',
      text: 'For each stock the exchange keeps a list of waiting orders. Buy orders are bids, and the best bid is the highest price. Sell orders are asks, and the best ask is the lowest price.',
      focus: ['Order Book (in memory)'],
      example: 'best bid ₹1,499.50, best ask ₹1,500.00',
    },
    {
      title: 'When a trade happens',
      text: 'A trade happens when a new order meets the other side. A buyer who offers at least the best ask trades with that seller. The trade uses the price of the order that was already waiting.',
      focus: ['Matching Engine (one per stock)', 'Order Book (in memory)'],
      remember: 'The waiting order sets the price.',
    },
    {
      title: 'Price, then time',
      text: 'The best price always goes first. At the same price, the order that came first goes first. This is called price-time priority.',
      example: 'S1:80 arrived before S2:120, both at ₹1,500.00, so S1 trades first',
    },
    {
      title: 'Order types',
      text: 'A limit order names a price and waits if it cannot trade. A market order trades now at any price and never waits. An immediate-or-cancel order trades what it can and cancels the rest.',
    },
    {
      title: 'Check before you match',
      text: 'The Risk Check runs quick tests first. It checks the size, the buying power and a price band of 10% around the last trade. This stops a typo from moving the whole market.',
      focus: ['Risk Check'],
      example: '₹15,000 when the last trade was ₹1,500: rejected',
    },
    {
      title: 'One thread per stock',
      text: 'Each stock has one matching thread that handles orders one at a time, in memory. There are no locks, and the same input always gives the same trades. A thread that spends 10 microseconds per order handles 100k orders a second.',
      focus: ['Matching Engine (one per stock)'],
      remember: 'Speed comes from memory, not from many threads.',
    },
    {
      title: 'Number it, write it, then match it',
      text: 'The Sequencer gives each message the next number and writes it to the Event Journal before matching. The Standby Engine replays the same journal, so it can take over with the same book.',
      focus: ['Sequencer', 'Event Journal', 'Standby Engine'],
    },
    {
      title: 'Slow work happens later',
      text: 'The Market Data Publisher tells everyone about each trade at the same moment. Saving trades, clearing and settlement happen after the match, so they never slow it down.',
      focus: ['Market Data Publisher', 'Market Data Subscribers', 'Trade Database', 'Clearing and Settlement'],
    },
  ],
  quiz: [
    {
      question: 'Two buy orders are both at ₹1,499.50. Which one trades first?',
      options: ['The one with more shares', 'The one that arrived first', 'The one the broker picks', 'Both at once'],
      answer: 1,
      why: 'At the same price, time priority applies: the earlier order goes first.',
    },
    {
      question: 'Why does a matching engine use one thread per stock?',
      options: ['Computers only have one thread', 'It removes locks and makes results repeatable', 'It saves electricity', 'Threads cannot read memory'],
      answer: 1,
      why: 'One thread needs no locks, and the same ordered input always gives the same trades, so replay and audits work.',
    },
    {
      question: 'A buyer offers up to ₹1,500.50 and the waiting seller asks ₹1,500.00. At what price do they trade?',
      options: ['₹1,500.50', '₹1,500.25', '₹1,500.00', 'They do not trade'],
      answer: 2,
      why: 'The trade uses the price of the order that was already waiting, which is ₹1,500.00.',
    },
  ],
}

export default lesson
