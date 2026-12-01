# Stock Exchange (Order Matching)

> 💡 **TL;DR**: A **stock exchange** is a marketplace that pairs people who want to buy a share of a company with people who want to sell it. Without one, a buyer would have to find a seller by phone and agree a price. The exchange keeps an **order book**: a list of every waiting **buy order** (a bid) and **sell order** (an ask), sorted by price. The **matching engine** is the program that pairs them, by **price-time priority**: the best price first, and among equal prices, whoever came first. To keep this fair and fast, each stock is handled by **one thread** (one line of instructions running at a time) that works only in memory, and every message is first written to a **journal** (an append-only log) so a standby machine can replay it and take over with identical state.

## At a glance

| Question | Answer |
|---|---|
| Order book | The waiting buy orders (bids) and sell orders (asks) for one stock, sorted by price |
| Bid | The highest price a buyer will pay |
| Ask | The lowest price a seller will accept |
| Limit order | "Trade at this price or better"; waits in the book if it cannot trade now |
| Market order | "Trade now at any price"; never waits |
| IOC (immediate-or-cancel) order | Trade what you can now, cancel the rest |
| Fairness rule | Price-time priority |
| Why one thread | No locks, same input always gives the same result |
| Journal | An append-only log of every numbered message; the source of truth |
| Trade price | The price of the order that was already waiting |
| Load in the example | 100k orders a second at peak, 5,000 stocks |

## What a stock exchange is, and why it is hard

A share is a small slice of ownership of a company. A buyer says "I will pay up to ₹1,500 for 100 shares". A seller says "I will sell 100 shares for at least ₹1,499". The exchange finds that pair, makes the trade and tells everyone. Doing this by hand would be slow and unfair, because nobody could be sure they got the best price.

The system must do four things at once. It must be **fast**: well under a millisecond from order in to trade out. It must be **fair**: the same rules for every broker. It must be **exact**: a lost or doubled order means real money lost. It must be **auditable**: a regulator can ask "why did this trade happen?" and the exchange must be able to replay it.

## The order book

For one stock, the book has two sides.

- **Bids** are buy orders. The best bid is the **highest** price, because that buyer is the most generous.
- **Asks** are sell orders. The best ask is the **lowest** price, because that seller is the cheapest.

Here is the book for ACME (a made-up stock). A code such as `S1` is an order id, and the number after the colon is its remaining shares. Prices are in rupees.

| Side | Price | Orders waiting, oldest first | Total shares |
|---|---|---|---|
| Ask | 1,501.00 | `S4:400` | 400 |
| Ask | 1,500.50 | `S3:250` | 250 |
| Ask | 1,500.00 | `S1:80`, `S2:120` | 200 |
| Bid | 1,499.50 | `B1:100`, `B2:150` | 250 |
| Bid | 1,499.00 | `B3:300` | 300 |
| Bid | 1,498.50 | `B4:200` | 200 |

The gap between the best bid (1,499.50) and the best ask (1,500.00) is the **spread**: 0.50. Nobody trades while a gap exists, because no buyer meets a seller's price. A trade happens when a new order crosses the gap.

## Follow one order all the way through

Asha places a **limit buy** for 500 shares of ACME at ₹1,500.50. She is willing to pay up to 1,500.50.

| Step | What happens | Box in the diagram |
|---|---|---|
| 1 | Her broker sends the order to the exchange | Trader (Broker App) → Order Gateway |
| 2 | The price is inside the allowed band (10% around the last trade of 1,500.00 is 1,350 to 1,650) | Risk Check |
| 3 | The order gets sequence number 8,214,907 and is written to the journal | Sequencer → Event Journal |
| 4 | Best ask is 1,500.00, at or below her 1,500.50, so they trade | Matching Engine (one per stock) |
| 5 | 80 shares from `S1` at 1,500.00, then 120 from `S2` at 1,500.00 (`S1` arrived first) | Order Book (in memory) |
| 6 | Next ask is `S3` at 1,500.50, still within her limit: 250 shares at 1,500.50 | Order Book (in memory) |
| 7 | She has 450 of 500 shares. The next ask is 1,501.00, above her limit, so matching stops | Matching Engine (one per stock) |
| 8 | The remaining 50 shares wait as a bid at 1,500.50, at the back of that price's queue | Order Book (in memory) |
| 9 | The trades and the new book go to everyone watching, at the same moment | Market Data Publisher → Market Data Subscribers |
| 10 | The trades are saved and sent for settlement | Trade Database → Clearing and Settlement |

Check the money. 80 × 1,500.00 = 120,000. 120 × 1,500.00 = 180,000. 250 × 1,500.50 = 375,125. The total is 675,125 for 450 shares, an average of about 1,500.28 per share. Asha offered up to 1,500.50, so she paid less than her limit on the first 200 shares. A trade always happens at the **price of the order that was already waiting**, because that order set the price first.

## Price-time priority, in detail

Two rules, always in this order:

1. **Price first.** A better price always beats a worse one. A bid at 1,499.50 is served before a bid at 1,499.00.
2. **Then time.** At the same price, the order that arrived earlier goes first. `S1` is served before `S2`.

For "arrived earlier" to mean something, the exchange must decide one single order for all messages. That job belongs to the **Sequencer**: it gives every accepted message the next number. Two orders sent a microsecond apart (a microsecond is one millionth of a second) get different numbers, and the lower number wins.

## Why one thread per stock

A common first idea is many threads matching orders for the same stock at once, with locks to keep the book safe. A lock makes threads wait for each other, and it makes "who was first" depend on thread timing. Both are bad here.

The exchange does the opposite: **one thread owns one stock's book** and handles messages one at a time. This works because everything is in memory. Reading memory takes nanoseconds (a nanosecond is one billionth of a second), while a database call takes milliseconds, which is a million times slower.

- No locks, so no waiting and no deadlocks.
- Deterministic: the same messages in the same order always give the same trades. That is what makes replay and audits possible.
- Fast enough: if matching an order takes 10 µs (microseconds), one thread handles 1 s ÷ 10 µs = 100k orders a second. A very busy stock might receive 5% of 100k = 5k a second, 20 times less.

Different stocks are independent, so they run on different threads or machines. Splitting by stock symbol is **sharding** (splitting data across machines by a key).

## The journal and the standby

Before the engine matches a message, the Sequencer appends it to the **Event Journal**. This is **event sourcing**: instead of saving the book itself, save every event that built it. The book is just the result of replaying the events.

- **Crash recovery.** The **Standby Engine** reads the same journal and applies every message to its own copy of the book. If the main engine dies, the standby already has the same state and takes over within seconds.
- **Audit.** To explain trade 8,214,908, replay the journal up to that number.
- **Testing.** Replay yesterday's messages in a test and check the trades are identical.

The journal is written in order and only ever appended to, so it is cheap to write. To avoid losing it, it is copied to several machines, and the engine waits until a majority has it.

## What happens before and after matching

**Before: the Risk Check.** These are quick tests made in memory, so they cost microseconds.

- Is the quantity sensible? Our example allows 1 to 10,000 shares.
- Is the price inside a **price band**, here 10% around the last trade? This stops a "fat-finger" typo, such as typing 15,000 instead of 1,500, from moving the market.
- Does the broker have enough buying power?

**After: everything slow.** The Trade Database, reports, **clearing** (confirming who owes what to whom) and **settlement** (moving the shares and the money, usually on the next trading day, called T+1) all read the journal later. They never slow the match.

## The numbers, worked out

- **Stocks**: 5,000. **Peak**: 100k orders a second in total.
- **Busy stock**: 5% of 100k = 5k orders a second.
- **Trading day**: 6.5 hours × 3,600 s = 23,400 s. 100k × 23,400 = **2.34 billion** orders a day.
- **Journal**: 100 bytes a message. 100k × 100 B = **10 MB a second** while trading. 2.34 billion × 100 B = **234 GB a day**. These are sequential writes, so an ordinary SSD (solid-state drive) can keep up.
- **Order book size**: 50k waiting orders × 100 B = **5 MB** for a very busy stock, small enough to stay in memory.

## What it costs and where it stops

- **One thread is a ceiling.** One stock cannot use more than one core. A single stock above about 100k orders a second needs a faster matcher, not more threads.
- **The journal is a bottleneck** by design. Everything waits for its append, so it must be fast and replicated carefully.
- **Failover is not free.** The standby may be a few messages behind and must catch up from the journal before it takes over.
- **Memory only.** If every copy of the book and the journal were lost, orders would be lost. That is why the journal is copied to several machines.
- **Fairness has limits.** Brokers closer to the exchange's building get messages there sooner, so exchanges sell co-location (servers inside the exchange's data centre) on equal-length cables.

## How to choose

- **Real exchange or broker?** An exchange matches orders. A broker only sends them. The broker's app needs ordinary web design, not this one.
- **Few stocks, low volume (a practice game, a campus market)?** One database transaction per order is simpler. The single-threaded engine pays off only when speed and fairness matter.
- **Auction instead of continuous trading?** Collect orders for a period, then pick the one price that trades the most shares. Opening and closing prices are often set this way.
- **Need more throughput?** Add stocks per machine, not threads per stock. Shard by symbol.

## ⚠️ Critical Mistakes

- **Matching in a database.** Locks and disk make it thousands of times slower, and arrival order gets fuzzy. Match in memory.
- **Several threads on one stock's book.** Locks make timing decide fairness. Use one thread.
- **Matching before journalling.** A crash then loses an order that traders already saw as accepted. Write the journal first.
- **Floating-point prices.** 0.1 + 0.2 is not exactly 0.3 in floating point. Store whole paise or cents.
- **Trading at the new order's price.** The waiting order set the price. Use the resting order's price.
- **No price band.** One extra zero typed by a trader can move a whole market.

## Interview Q&As

**Q: Why is the matching engine single-threaded?**

A: Locks add waiting and make arrival order depend on thread timing. A single thread handling numbered messages one by one is fast, because everything is in memory, and fully deterministic, so the same input always gives the same trades. Throughput comes from running many stocks in parallel.

**Q: What is price-time priority?**

A: The best price goes first, and at equal prices the earlier order goes first. A bid at 1,499.50 beats one at 1,499.00, and between two bids at 1,499.50, the one that arrived first is served first.

**Q: How do you survive a crash without losing orders?**

A: Every message is numbered and written to the journal before it is matched. A standby engine replays the same journal and holds an identical book, so it takes over with no lost or repeated orders. The journal itself is copied to several machines.

**Q: How do you cancel an order quickly?**

A: Keep a hash map from order id to the order's place in its price queue. A cancel then finds and removes the order in constant time, without searching the book.

**Q: Which price does a trade use?**

A: The price of the order that was already waiting. A buyer who offered up to 1,500.50 still pays 1,500.00 if the waiting seller asked for 1,500.00.

## Related topics

- [Message Queue](/?topic=message-queue&read): the idea of an ordered log of messages.
- [Distributed Locking](/?topic=locking&read): what a single thread lets you avoid.
- [Database Sharding](/?topic=database-sharding&read): splitting stocks across machines by symbol.
- [Leader Election](/?topic=leader-election&read): how a standby decides to take over.

## Sources

- Alex Xu and Sahil Lam, *System Design Interview Volume 2*, chapter on the stock exchange (book; read for the design shape, none of its text is copied)
- LMAX: [The LMAX Architecture](https://martinfowler.com/articles/lmax.html) by Martin Fowler (a single-threaded business logic processor with a journal)
- Securities and Exchange Commission: [T+1 settlement](https://www.sec.gov/files/rules/final/2023/34-96930.pdf) (the United States moved to a one-day cycle in May 2024)

## Why This Matters

"Design a stock exchange" or "design an order matching engine" shows up at trading firms and big tech alike. The answer interviewers want is not a big cluster. It is the opposite: one thread per stock, everything in memory, a sequencer and journal for order and recovery, and slow work kept off the fast path. If you can explain price-time priority and why a single thread is an advantage, you have the core of it.
