import type { Trace } from '@structura/shared'
import { defaultTrace, json, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// A stock exchange's heart is the matching engine: one thread per stock that pairs buy and
// sell orders by price, then by arrival time. The simulator keeps a small order book for
// the made-up stock ACME and runs the learner's order through the same rules.

/** Prices are whole paise (1/100 of a rupee) so the maths has no rounding errors. */
const LAST = 150_000 // ₹1,500.00
const BAND = 0.1 // orders more than 10% from the last price are refused

interface Resting {
  id: string
  qty: number
}
type Level = { price: number; orders: Resting[] }

const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const bookLines = (levels: Level[]) => levels.map((l) => `${rupees(l.price).padStart(10)}  ${l.orders.map((o) => `${o.id}:${o.qty}`).join(' ')}  (total ${l.orders.reduce((s, o) => s + o.qty, 0)})`).join('\n')

function seedBook() {
  const bids: Level[] = [
    { price: 149_950, orders: [{ id: 'B1', qty: 100 }, { id: 'B2', qty: 150 }] },
    { price: 149_900, orders: [{ id: 'B3', qty: 300 }] },
    { price: 149_850, orders: [{ id: 'B4', qty: 200 }] },
  ]
  const asks: Level[] = [
    { price: 150_000, orders: [{ id: 'S1', qty: 80 }, { id: 'S2', qty: 120 }] },
    { price: 150_050, orders: [{ id: 'S3', qty: 250 }] },
    { price: 150_100, orders: [{ id: 'S4', qty: 400 }] },
  ]
  return { bids, asks }
}

const TRADER = 'Trader (Broker App)'
const GW = 'Order Gateway'
const RISK = 'Risk Check'
const SEQ = 'Sequencer'
const JOURNAL = 'Event Journal'
const ENGINE = 'Matching Engine (one per stock)'
const BOOK = 'Order Book (in memory)'
const STANDBY = 'Standby Engine'
const PUB = 'Market Data Publisher'
const SUBS = 'Market Data Subscribers'
const TRADES = 'Trade Database'
const CLEARING = 'Clearing and Settlement'

const simulator: Simulator = {
  fields: [
    { id: 'side', label: 'Side', options: ['Buy', 'Sell'] },
    { id: 'type', label: 'Order type', options: ['Limit', 'Market', 'Limit IOC'] },
    { id: 'price', label: 'Limit price (₹, ignored for Market)', placeholder: '1500.50' },
    { id: 'qty', label: 'Shares', placeholder: '500' },
  ],
  defaults: { side: 'Buy', type: 'Limit', price: '1500.50', qty: '500' },
  run({ side, type, price, qty }) {
    const buy = side !== 'Sell'
    const market = type === 'Market'
    const ioc = type === 'Limit IOC'
    const shares = Number(qty)
    const limit = Math.round(Number(price) * 100)
    const book = seedBook()
    const input = `${buy ? 'Buy' : 'Sell'} ${shares} ACME, ${market ? 'market' : `${type === 'Limit IOC' ? 'limit IOC' : 'limit'} at ${rupees(limit)}`}`

    const steps: Trace['steps'] = [
      {
        text: `The trader places an order in the broker app. The broker sends it to the exchange's Order Gateway over a private connection. The gateway checks who is calling and that the message is well formed.`,
        nodes: [TRADER, GW],
        data: `NEW_ORDER { symbol: "ACME", side: "${buy ? 'BUY' : 'SELL'}", type: "${market ? 'MARKET' : 'LIMIT'}"${market ? '' : `, price: ${price}`}, qty: ${qty}, tif: "${ioc ? 'IOC' : market ? 'IOC' : 'DAY'}" }`,
      },
    ]

    // Pre-trade checks happen before the order can touch the book.
    let reason = ''
    if (!Number.isInteger(shares) || shares < 1 || shares > 10_000) reason = 'The quantity must be a whole number from 1 to 10,000 shares.'
    else if (!market && (!Number.isFinite(limit) || limit <= 0)) reason = 'A limit order needs a price above zero.'
    else if (!market && Math.abs(limit - LAST) > LAST * BAND) reason = `The price ${rupees(limit)} is more than 10% from the last trade ${rupees(LAST)}. The allowed range is ${rupees(LAST * 0.9)} to ${rupees(LAST * 1.1)}. This blocks "fat-finger" typos such as an extra zero.`
    if (reason) {
      steps.push({
        text: `The Risk Check refuses the order before it reaches the matching engine. ${reason} The trader gets a rejection and the order book never changes.`,
        nodes: [GW, RISK, TRADER],
        data: json({ type: 'REJECT', code: 'RISK_CHECK_FAILED', reason }),
      })
      return { input, steps }
    }

    steps.push(
      {
        text: `The Risk Check runs quick tests that need no database: the quantity is sensible, the price is inside the 10% band around the last trade (${rupees(LAST * 0.9)} to ${rupees(LAST * 1.1)}), and the broker has enough buying power. This order passes.`,
        nodes: [GW, RISK],
        data: `qty ${shares} ≤ 10,000 ✓\n${market ? 'market order: no price to check' : `${rupees(limit)} within ${rupees(LAST * 0.9)} … ${rupees(LAST * 1.1)} ✓`}\nbuying power ✓`,
      },
      {
        text: 'The Sequencer stamps the order with the next sequence number, one number for every message the exchange accepts, and appends it to the Event Journal before anything else happens. The Standby Engine reads the same journal. The sequence number is what makes the exchange fair and repeatable: arrival order is decided here, once.',
        nodes: [RISK, SEQ, JOURNAL, STANDBY],
        data: `journal[8,214,907] = NEW_ORDER { id: "O-8214907", ... }\nstandby: replayed up to 8,214,907`,
      },
    )

    // Matching: price priority, then time priority, at the resting order's price.
    const opposite = buy ? book.asks : book.bids
    const best = opposite[0]
    const top = (levels: Level[]) => levels.find((l) => l.orders.length)?.price ?? 0
    const own = buy ? book.bids : book.asks
    const fills: { maker: string; qty: number; price: number }[] = []
    let left = shares
    for (const level of opposite) {
      const ok = market || (buy ? level.price <= limit : level.price >= limit)
      if (!ok || left === 0) break
      for (const order of level.orders) {
        if (left === 0) break
        const take = Math.min(left, order.qty)
        fills.push({ maker: order.id, qty: take, price: level.price })
        order.qty -= take
        left -= take
      }
      level.orders = level.orders.filter((o) => o.qty > 0)
    }
    const filled = shares - left
    const value = fills.reduce((s, f) => s + f.qty * f.price, 0)

    steps.push({
      text: `The Matching Engine for ACME takes the order. It runs on a single thread, so there are no locks and the same input always gives the same result. It first looks at the best price on the other side of the book: ${rupees(best.price)}, ${buy ? 'the lowest price anyone will sell at' : 'the highest price anyone will pay'}.`,
      nodes: [SEQ, ENGINE, BOOK],
      data: `SELL side (asks), best first:\n${bookLines(seedBook().asks)}\n\nBUY side (bids), best first:\n${bookLines(seedBook().bids)}`,
    })

    if (fills.length === 0) {
      steps.push({
        text: market
          ? 'A market order means "at any price", but the other side of the book is empty, so nothing can trade. The order is cancelled.'
          : `${buy ? `The lowest sell price is ${rupees(book.asks[0].price)}, above the limit ${rupees(limit)}` : `The highest buy price is ${rupees(book.bids[0].price)}, below the limit ${rupees(limit)}`}. No order on the other side agrees to this price, so nothing trades.`,
        nodes: [ENGINE, BOOK],
        data: 'trades: []',
      })
    } else {
      steps.push({
        text: `Matching uses price-time priority. The best price goes first, and orders at the same price go in the order they arrived. Each trade happens at the price of the order that was already waiting, so a buyer who offered more still pays the lower asking price. This order trades with ${fills.length} waiting order${fills.length > 1 ? 's' : ''} and ${filled === shares ? 'is filled completely' : `fills ${filled} of ${shares} shares`}.`,
        nodes: [ENGINE, BOOK],
        data: fills.map((f, i) => `trade ${i + 1}: ${f.qty} @ ${rupees(f.price)}  vs ${f.maker}  = ${rupees(f.qty * f.price)}`).join('\n') + `\ntotal ${filled} shares for ${rupees(value)}  (average ${rupees(Math.round(value / filled))})`,
      })
    }

    // What happens to the part that did not trade.
    if (left > 0) {
      if (market || ioc) {
        steps.push({
          text: `${left} share${left > 1 ? 's' : ''} could not trade. ${market ? 'A market order never waits in the book' : 'An immediate-or-cancel (IOC) order trades what it can right now and cancels the rest'}, so the engine cancels ${left} share${left > 1 ? 's' : ''} and tells the trader.`,
          nodes: [ENGINE, BOOK],
          data: `CANCELLED remaining ${left} of ${shares}`,
        })
      } else {
        const level = own.find((l) => l.price === limit)
        if (level) level.orders.push({ id: 'YOU', qty: left })
        else {
          own.push({ price: limit, orders: [{ id: 'YOU', qty: left }] })
          own.sort((a, b) => (buy ? b.price - a.price : a.price - b.price))
        }
        steps.push({
          text: `${left} share${left > 1 ? 's' : ''} remain. A plain limit order waits in the Order Book at its price, at the back of the queue for that price. Anyone who comes later at the same price will be served after it.`,
          nodes: [ENGINE, BOOK],
          data: `RESTING ${left} @ ${rupees(limit)}\n${buy ? 'BUY' : 'SELL'} side now:\n${bookLines(own)}`,
        })
      }
    }

    steps.push({
      text: `The engine emits events in order: an acknowledgement for the trader, one report per trade and the new state of the book. The Market Data Publisher sends them to everyone watching the stock, all at the same moment, so no subscriber gets an early look.${fills.length ? ` The last traded price becomes ${rupees(fills[fills.length - 1].price)}.` : ''}`,
      nodes: [ENGINE, PUB, SUBS],
      data: `${fills.length ? `TRADE ACME ${fills[fills.length - 1].qty} @ ${rupees(fills[fills.length - 1].price)}\n` : ''}BOOK_UPDATE best bid ${rupees(top(book.bids))} / best ask ${rupees(top(book.asks))}`,
    })

    if (fills.length) {
      steps.push({
        text: 'Off the fast path, the trades are saved in the Trade Database and sent to Clearing and Settlement. Clearing confirms who owes what. Settlement moves the shares and the money, usually on the next trading day (called T+1). None of this slows matching, because it reads the journal after the fact.',
        nodes: [ENGINE, TRADES, CLEARING],
        data: fills.map((f, i) => `INSERT INTO trades (seq, symbol, price, qty) VALUES (${8_214_908 + i}, 'ACME', ${(f.price / 100).toFixed(2)}, ${f.qty});`).join('\n'),
      })
    }

    return { input, steps }
  },
}

export const stockExchange: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'stock-exchange',
  title: 'Stock Exchange (Order Matching)',
  blurb: 'How an exchange pairs buyers and sellers fairly in microseconds: one thread, an in-memory order book and a journal',
  guides: ['design-stock-exchange', 'low-latency-stock-exchange', 'top-6-cases-to-apply-idempotency', 'differences-in-event-sourcing-system-design'],
  takeaways: [
    'An order book lists buy orders (bids) and sell orders (asks) by price; a trade happens when the best bid meets the best ask.',
    'Price-time priority is the fairness rule: the best price first, and for equal prices, whoever arrived first.',
    'Each stock has one matching engine on one thread, so there are no locks and the same input always gives the same result.',
    'A sequencer gives every message a number and writes it to a journal first, so a standby can replay the journal and take over with identical state.',
    'Trading runs in memory; saving trades, clearing and settlement happen after the match so they never slow it.',
    'Cheap checks before matching, such as a price band, stop typos from moving the market.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [{ id: 'hot', label: 'Fast path (microseconds)' }, { id: 'after', label: 'After the match' }],
    nodes: [
      { id: 'trader', label: TRADER, shape: 'ellipse', color: 'blue', group: null },
      { id: 'gw', label: GW, shape: 'rectangle', color: 'violet', group: 'hot' },
      { id: 'risk', label: RISK, shape: 'rectangle', color: 'violet', group: 'hot' },
      { id: 'seq', label: SEQ, shape: 'rectangle', color: 'orange', group: 'hot' },
      { id: 'journal', label: JOURNAL, shape: 'rectangle', color: 'yellow', group: 'hot' },
      { id: 'engine', label: ENGINE, shape: 'rectangle', color: 'violet', group: 'hot' },
      { id: 'book', label: BOOK, shape: 'rectangle', color: 'red', group: 'hot' },
      { id: 'standby', label: STANDBY, shape: 'rectangle', color: 'violet', group: 'hot' },
      { id: 'pub', label: PUB, shape: 'rectangle', color: 'orange', group: 'after' },
      { id: 'subs', label: SUBS, shape: 'ellipse', color: 'blue', group: 'after' },
      { id: 'trades', label: TRADES, shape: 'rectangle', color: 'green', group: 'after' },
      { id: 'clearing', label: CLEARING, shape: 'rectangle', color: 'violet', group: 'after' },
    ],
    edges: [
      { from: 'trader', to: 'gw', label: 'NEW_ORDER', dashed: false },
      { from: 'gw', to: 'risk', label: 'validated', dashed: false },
      { from: 'risk', to: 'seq', label: 'accepted', dashed: false },
      { from: 'risk', to: 'trader', label: 'reject', dashed: true },
      { from: 'seq', to: 'journal', label: 'append #n', dashed: false },
      { from: 'seq', to: 'engine', label: 'in order', dashed: false },
      { from: 'journal', to: 'standby', label: 'replay', dashed: true },
      { from: 'engine', to: 'book', label: 'match / rest', dashed: false },
      { from: 'engine', to: 'pub', label: 'trades, book', dashed: false },
      { from: 'pub', to: 'subs', label: 'multicast', dashed: false },
      { from: 'engine', to: 'trades', label: 'executions', dashed: false },
      { from: 'trades', to: 'clearing', label: 'daily trades', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'orders',
        name: 'orders',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'seq', type: 'bigint', pk: false, fk: null, nullable: false, unique: true },
          { name: 'account_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'symbol', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'side', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'type', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'price', type: 'bigint', pk: false, fk: null, nullable: true, unique: false },
          { name: 'qty', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'remaining', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(symbol, status)'],
      },
      {
        id: 'trades',
        name: 'trades',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'seq', type: 'bigint', pk: false, fk: null, nullable: false, unique: true },
          { name: 'symbol', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'price', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'qty', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'buy_order_id', type: 'bigint', pk: false, fk: 'orders.id', nullable: false, unique: false },
          { name: 'sell_order_id', type: 'bigint', pk: false, fk: 'orders.id', nullable: false, unique: false },
          { name: 'traded_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(symbol, seq)'],
      },
    ],
    relations: [
      { from: 'trades', to: 'orders', kind: 'one-to-many', label: 'buy side' },
      { from: 'trades', to: 'orders', kind: 'one-to-many', label: 'sell side' },
    ],
  },
  explanation: {
    title: 'Stock Exchange (Order Matching)',
    summary:
      'A stock exchange is a market that pairs people who want to buy a share with people who want to sell it. The hard part is doing it fairly, in microseconds, without losing an order. The answer: one thread per stock, an order book in memory and a journal of every message.',
    sections: [
      {
        heading: 'Overview',
        body: 'Traders send orders. A buy order says "I will pay up to this price" and a sell order says "I will sell for at least this price". The exchange keeps every waiting order in an order book: bids (buys), best price highest, and asks (sells), best price lowest. When the best bid is at least the best ask, the two trade.\n\nOrders come in a few kinds. A limit order names a price and waits if it cannot trade yet. A market order means "at any price" and trades right away. An immediate-or-cancel (IOC) limit order trades what it can now and cancels the rest.\n\nFairness comes from price-time priority: a better price always goes first, and orders at the same price go in the order they arrived. To make "arrived first" mean something, the exchange funnels all orders for one stock through a single thread, which handles them one at a time, in order. That sounds slow, but with everything in memory one thread can match hundreds of thousands of orders a second.',
      },
      {
        heading: 'Requirements',
        body: '- Accept limit and market orders, and let traders cancel them.\n- Match by price-time priority and tell everyone about each trade.\n- Latency is tiny and steady: well under a millisecond from order in to trade out.\n- Never lose or double-count an order, even if a machine dies.\n- Deterministic: replaying the same orders gives the same trades, so the exchange can be audited.\n- All viewers see price changes at the same time.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Stocks: 5,000. Peak load: 100k orders per second across the exchange.\n- A busy stock might take 5% of that: 100k × 0.05 = 5k orders per second.\n- One matching thread that spends 10 µs (microseconds) per order handles 1 second ÷ 10 µs = 100k orders per second, 20 times the busy stock\'s load. So one thread per stock is enough.\n- Trading day: 6.5 hours = 23,400 seconds. 100k × 23,400 = 2.34 billion orders a day.\n- Journal: 100 bytes per message × 2.34 billion = 234 GB a day, or 100k × 100 B = 10 MB per second while trading. This is only sequential writes, so a normal SSD copes.\n- Order book: a stock may hold 50k waiting orders × 100 B = 5 MB, which fits in the CPU cache and memory.',
      },
      {
        heading: 'Step by step',
        body: '1. The Trader (Broker App) sends an order to the Order Gateway.\n2. The Order Gateway checks the sender and that the message is well formed.\n3. The Risk Check tests quantity, the price band and buying power, and rejects bad orders.\n4. The Sequencer numbers each accepted order and appends it to the Event Journal.\n5. The Standby Engine reads the same journal and keeps an identical copy of the state.\n6. The Matching Engine (one per stock) takes orders in sequence order and works on the Order Book (in memory).\n7. It matches by price, then by arrival time; leftover limit quantity rests in the book.\n8. The Market Data Publisher sends trades and book changes to the Market Data Subscribers at the same moment.\n9. Executions go to the Trade Database and then to Clearing and Settlement.',
      },
      {
        heading: 'Components',
        body: '- Trader (Broker App): where orders start; brokers connect over private lines.\n- Order Gateway: authenticates brokers, checks message format and rate limits them.\n- Risk Check: fast, in-memory tests before an order may enter: size, price band and buying power.\n- Sequencer: gives every message a number and decides the one true order.\n- Event Journal: an append-only log of every numbered message; it is the source of truth.\n- Matching Engine (one per stock): a single thread that applies the matching rules.\n- Order Book (in memory): the waiting bids and asks, grouped by price and by arrival time.\n- Standby Engine: replays the journal so it can take over in seconds.\n- Market Data Publisher: sends trades and book updates to all watchers at once.\n- Market Data Subscribers: brokers, apps and data vendors that watch prices.\n- Trade Database: the permanent record of trades for reports and audits.\n- Clearing and Settlement: confirms and finishes the trade by moving shares and money.',
      },
      {
        heading: 'Key decisions',
        body: '- Single thread per stock: locks would make order unclear and slow. One thread removes both problems. Different stocks run on different threads or machines.\n- Order book structure: a sorted list of price levels, each a first-in-first-out queue. A hash map from order id to its place makes cancels fast.\n- Journal first, then match: if the engine crashes, replaying the journal rebuilds the book exactly. This is event sourcing.\n- In memory: a database call takes milliseconds, a memory read nanoseconds. The database is used only after matching.\n- Prices as whole numbers: use paise or cents, never floating-point, so 0.1 + 0.2 never goes wrong.\n- Trade at the resting order\'s price: the earlier order set the price, so it is the fair one.',
      },
      {
        heading: 'Scaling and failure',
        body: '- More stocks: shard by stock symbol. Each stock lives on exactly one engine, so there is nothing to coordinate between engines.\n- Engine crashes: the Standby Engine has replayed the same journal and takes over. Orders it had not yet seen are read from the journal.\n- Journal loss: write it to several machines and wait for a majority before matching, so a single failure loses nothing.\n- Bursts: the gateway queues and rate-limits brokers so one noisy firm cannot starve others.\n- Fairness: give every broker connections of equal length and sequence on arrival.\n- Circuit breakers: halt trading in a stock when its price moves too far too fast.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why one thread per stock and not many threads with locks?\n- How do you cancel an order in constant time?\n- How does the standby know exactly where to continue after a crash?\n- How would you stop one broker from flooding the exchange?\n- How would you support a stop-loss or auction order?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Match a buy order',
        language: 'javascript',
        source: `// asks: array of { price, orders: [{ id, qty }] }, cheapest first.
// Prices are whole paise, so there are no rounding errors.
export function matchBuy(asks, limit, qty) {
  const trades = []
  for (const level of asks) {
    if (qty === 0 || level.price > limit) break // too expensive: stop
    for (const order of level.orders) { // oldest first = time priority
      const take = Math.min(qty, order.qty)
      trades.push({ maker: order.id, qty: take, price: level.price }) // resting order's price
      order.qty -= take
      qty -= take
      if (qty === 0) break
    }
    level.orders = level.orders.filter((o) => o.qty > 0)
  }
  return { trades, left: qty } // left > 0: rest it in the book, or cancel it (IOC)
}`,
        versions: [
          {
            language: 'java',
            source: `import java.util.ArrayList;
import java.util.List;

public class Matcher {
  record Trade(String maker, int qty, long price) {}

  // asks: cheapest level first; orders inside a level: oldest first.
  static int matchBuy(List<MutableLevel> asks, long limit, int qty, List<Trade> trades) {
    for (MutableLevel level : asks) {
      if (qty == 0 || level.price > limit) break; // too expensive: stop
      for (MutableOrder o : level.orders) {
        int take = Math.min(qty, o.qty);
        trades.add(new Trade(o.id, take, level.price)); // resting order's price
        o.qty -= take;
        qty -= take;
        if (qty == 0) break;
      }
      level.orders.removeIf(o -> o.qty == 0);
    }
    return qty; // left over: rest it in the book, or cancel it (IOC)
  }

  static class MutableOrder { String id; int qty; }
  static class MutableLevel { long price; List<MutableOrder> orders = new ArrayList<>(); }
}`,
          },
          {
            language: 'python',
            source: `def match_buy(asks, limit, qty):
    """asks: cheapest level first; each level has price and orders (oldest first)."""
    trades = []
    for level in asks:
        if qty == 0 or level["price"] > limit:  # too expensive: stop
            break
        for order in level["orders"]:  # oldest first = time priority
            take = min(qty, order["qty"])
            trades.append({"maker": order["id"], "qty": take, "price": level["price"]})  # resting price
            order["qty"] -= take
            qty -= take
            if qty == 0:
                break
        level["orders"] = [o for o in level["orders"] if o["qty"] > 0]
    return trades, qty  # qty > 0: rest it in the book, or cancel it (IOC)`,
          },
        ],
      },
      {
        title: 'Sequencer and journal',
        language: 'javascript',
        source: `// Every accepted message gets the next number and is written down BEFORE it is matched.
let next = 1
export async function accept(journal, message) {
  const seq = next++
  await journal.append({ seq, ...message }) // the standby and any replay read this
  return seq
}

// After a crash, rebuild the book by replaying the journal in order.
export function replay(entries, engine) {
  for (const e of entries) engine.apply(e) // same input order, so same result
}`,
      },
      {
        title: 'Orders and trades (SQL)',
        language: 'sql',
        source: `-- Written after matching, from the journal. Prices are whole paise.
INSERT INTO trades (seq, symbol, price, qty, buy_order_id, sell_order_id)
VALUES (8214908, 'ACME', 150000, 200, 8214907, 8200311);

-- Audit: every trade of one stock in the order it happened.
SELECT seq, price, qty FROM trades WHERE symbol = 'ACME' ORDER BY seq;`,
      },
    ],
    related: ['Order book', 'Event sourcing', 'Write-ahead log', 'Sharding', 'Circuit breaker'],
  },
  simulator,
}
