# Flash Sale: Selling 100 Units to 500k Shoppers

> 💡 **TL;DR**: A **flash sale** sells a very small stock, such as 100 sneakers, to a very large crowd, such as 500k shoppers, in a few seconds. The hard part is not speed. It is never selling the same unit twice, which is called **overselling**. The fix is to take stock in one **atomic** step (one that cannot be split, so nothing can happen between the check and the subtract), usually a short script inside Redis (a very fast in-memory database). Around it you put a waiting room (a line that lets only a few shoppers in at a time), a queue (a list that carries work to the database at a pace it can keep) and a timer that gives back units nobody paid for.

## At a glance

| | Read, then write (no lock) | Database row lock | Atomic Redis counter + queue |
|---|---|---|---|
| Can it oversell? | Yes, easily | No | No |
| Requests a second on one product | Thousands, all of them wrong | About 200 (1000 ms ÷ 5 ms per request) | About 50k (1000 ms ÷ 0.02 ms per script) |
| What the crowd does to the database | Every click writes to it | Every click waits for one row | Only the winners reach it (100 writes) |
| Result in the simulator (20k clicks, 100 units, no waiting room) | 15,983 orders for 100 units | 100 sold, but 17,600 clicks time out | 100 sold, 19,900 told "sold out" in 0.02 ms each |
| Good for | Nothing; it is the bug to avoid | Small sales, or a stock of a few thousand at a calm pace | Real flash sales |

## What a flash sale is, and what goes wrong

A shop announces: "100 limited-edition sneakers, Friday at 12:00". At 11:59 about 500k people open the page. At 12:00 the Buy button unlocks, and most of them press it within 2 seconds. That is 80% of 500k = 400k clicks in 2 seconds, so about 400k ÷ 2 = **200k clicks a second** for a stock of 100.

Without a plan, three things break:
- **The database falls over.** A normal shop database serves maybe a few thousand requests a second. 200k is far more, so everybody gets errors, including people who just want to read their order history.
- **Overselling.** Two requests read "1 left" at the same moment, and both sell it. The shop owes a unit it does not have, so it must cancel an order and apologise.
- **Unfairness and abuse.** The winner is whoever has the fastest phone and the closest data centre. Bots buy everything.

A flash sale design has to solve all three, and the order matters: first correctness (never oversell), then protection (keep the crowd off the database), then fairness.

## Why a simple "check, then subtract" breaks

The first version most people write:

1. Read the stock: `SELECT stock FROM products WHERE id = 7`.
2. If it is above 0, create the order and write `stock − 1`.

This is a **race condition**: the result depends on which request happens to run first. Between step 1 and step 2 other requests run too.

Here it is with two shoppers, A and B, and 1 unit left. The code takes 20 ms between its read and its write (it checks the user and builds the order).

| Time | What happens | Stock the database holds |
|---|---|---|
| 0 ms | A reads the stock and sees 1 | 1 |
| 8 ms | B reads the stock and sees 1 (A has not written yet) | 1 |
| 20 ms | A writes stock = 0 and creates its order | 0 |
| 28 ms | B writes stock = 0 and creates its order | 0 |

Two orders exist for one unit, and the counter says 0 as if nothing was wrong. This is called a **lost update**: B's write replaced A's without knowing about it.

The simulator replays this on 20k clicks for 100 units, with 80% of the clicks in the first 2 seconds, which is about 8 a millisecond. The first extra order appears at 13 ms, and 15,983 orders are created for 100 units. 20k is 1/25 of the real 500k, so the real crowd would be worse.

A waiting room does not fix this. With only 1,000 admitted clicks, 100 a second, the simulator still creates 201 orders for 100 units. The race needs only two requests close together, and 20 ms is long compared with the 10 ms between two admitted clicks.

## Fix 1: make the check and the subtract one step

**Atomic** means one step that cannot be cut in two: either all of it happens, or none of it, and nothing else can run in between.

In Postgres (a popular database) you can do it in one SQL statement:

```sql
UPDATE products SET stock = stock - 1 WHERE id = 7 AND stock > 0 RETURNING stock;
```

If a row comes back, the shopper got a unit. If no row comes back, it was sold out. The database locks the row while it runs the statement, and under its default level (Read Committed) a second request waits and then re-checks `stock > 0` on the new value. So two requests can't both take the last unit.

This is correct. Its limit is speed: one product is one row, and one row can be changed by one request at a time. If each request holds the row for 5 ms, then 1000 ms ÷ 5 ms = **200 requests a second**. The simulator shows the result: with the 20k clicks and a 2-second patience limit, only 2,400 are served and 17,600 time out. The first 100 are sold by 500 ms (100 × 5 ms), then the database spends the rest of the sale answering "sold out" to clicks that don't matter. Meanwhile it is busy on that row, so other parts of the shop slow down too.

## Fix 2: take the stock in Redis with a Lua script

**Redis** is a database that keeps its data in memory (RAM), so a simple command takes microseconds. It runs commands one at a time on a single thread. A **Lua script** is a small program you send to Redis and that Redis runs as one command: Redis guarantees nothing else runs while it executes. That is the atomic step we want.

```lua
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then return -1 end -- already bought
local s = tonumber(redis.call('GET', KEYS[1]))
if s == nil or s <= 0 then return 0 end -- sold out
redis.call('DECR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
return 1
```

The script takes three inputs: `KEYS[1]` is the key of the stock counter (`stock:7`), `KEYS[2]` is a set of the shoppers who already bought (`buyers:7`), and `ARGV[1]` is the shopper's id. It returns `1` for "yours", `0` for "sold out" and `-1` for "you already have one". The set gives the **per-user limit**: one unit per shopper.

Speed: a script like this is a few operations, so we assume about 0.02 ms for it, which is 1000 ms ÷ 0.02 ms = **50k scripts a second on one core**. (Plain commands in Redis are often quoted at 100k or more a second per core; a script is slower, so we use half. Measure your own with `redis-benchmark`.) In the simulator the 100th sale happens at 13 ms, and the other 19,900 clicks each get "sold out" in about 0.02 ms.

Notice the 13 ms. With no waiting room, the winners are simply the first 100 clicks in the first 13 ms. That is speed, not fairness, which leads to the next part.

## Fix 3: a waiting room in front

A **waiting room** is a queue in front of the shop. Everyone who clicks gets a place, and only a limited number are let through each second. The rest see "you are in line" or "sold out" from the **CDN** (content delivery network: servers close to users that cache pages and answer simple requests), so these clicks never reach your servers.

How many to let in? About **10× the stock**. For 100 units that is 1,000 shoppers. Why 10×? Some of them will fail or leave, and some will hold a unit and not pay (see below), so letting in exactly 100 would leave units unsold. 10× is a rule of thumb, not a law. Tune it from your own payment-completion rate.

How fast? In the example, one every 10 ms is 100 a second, so 1,000 shoppers take 10 seconds. That rate is far under what the Redis counter can do, and also under the 200 a second of a row lock. That is why a waiting room lets even the database row lock work: in the simulator, the row-lock design with the waiting room serves all 1,000 clicks with no time-outs, at 5 ms each, and sells out at 995 ms.

Fairness: a real waiting room draws a random order among everyone who arrived in the first few seconds, so speed alone does not decide. The simulator keeps it simple and admits the first 1,000.

## Following one shopper all the way

Meet Asha. The sale opens at 12:00:00. Here is her day with the full design (atomic counter, waiting room, queue, holds), with the 20k-click simulation's numbers.

| Time | What happens | Where |
|---|---|---|
| 11:59:50 | Asha loads the sale page. It is a cached file; a countdown shows 10 seconds | CDN and Edge Cache |
| 12:00:00.4 | She clicks Buy. The click asks the waiting room to let her in | Waiting Room |
| 12:00:00.6 | She is among the first 1,000, so she gets a signed token | Waiting Room |
| 12:00:00.7 | The Order API checks the token and runs the Lua script for user 518 | Order API, Stock Counter |
| 12:00:00.7 | The counter was at 41, so it becomes 40 and the script returns `1` | Stock Counter |
| 12:00:00.7 | The API puts `{user: 518, sale: 7}` on the queue and answers `202 Accepted, order 8841` | Order Queue |
| 12:00:01.2 | A worker inserts the order with status `held` | Order Workers, Orders DB |
| 12:03:10 | Asha pays; the order becomes `paid` | Payment Service |

Status `202` means "accepted, not finished yet": the order is real but still being written. Her page polls "is order 8841 ready?" every second or so.

If Asha had clicked 1 second later, the counter would have been 0 and the script would have returned `0`. She would see "sold out", and her click would never have touched the database.

## The queue: protect the database

After the counter says "yours", the order still has to be saved. Writing 100 rows is easy, but a big sale can have 10k winners. Writing them straight from the API means 10k connections to the database at once.

The API instead puts one event per winner on a **queue** (a list of jobs; this design uses Kafka, a system that stores such a list on disk and lets workers read from it at their own speed). **Workers** read the queue and write the rows, a few hundred a second. The shopper does not wait: the API answers `202` at once. In the simulator 100 winners × 5 ms per insert = 500 ms of worker time.

A queue can deliver an event twice (for example after a worker crashes). The orders table has `UNIQUE (sale_id, user_id)` and the insert says `ON CONFLICT DO NOTHING`, so a repeated event can't make a second order. This is **idempotency**: doing it twice has the same effect as doing it once (see the [idempotent payments](/?topic=payment-idempotency&read) topic).

## Holds: units that nobody paid for

A winner does not pay in the same second. Payment needs a card page, maybe a bank code. So the unit is **held**: it belongs to the shopper for 10 minutes. If the shopper pays, the order becomes `paid`. If not, the unit must go back on the shelf.

In real sales a large share of holders never pay. We use 30% as an example: of 100 holders, the simulator draws 32 who never pay (68 pay). What happens to those 32 depends on the design:

| Design | What happens after 10 minutes | Units sold at the end |
|---|---|---|
| Hold Expiry Timer gives units back | The 32 units go back to the counter. Shoppers who got "sold out" and kept the page open buy them | 100 of 100 |
| No expiry | The 32 units stay "held" forever. They are not for sale and not paid for | 68 of 100, and 32 units lost |

The timer is a small job that runs every 30 seconds. It finds orders with status `held` older than 10 minutes, sets them to `cancelled` and adds one to the counter for each (the code below). The `(status, held_at)` index on the orders table makes that search fast.

## The code

First, the buy call. It sends the Lua script above to Redis and turns its number into an answer. `eval` is the Redis command to run a script; the `2` means "the next two arguments are keys".

```js
const TAKE = `...the Lua script above...`

async function tryBuy(redis, saleId, userId) {
  const r = await redis.eval(TAKE, 2, `stock:${saleId}`, `buyers:${saleId}`, String(userId))
  return r === 1 ? 'yours' : r === -1 ? 'already bought' : 'sold out'
}
```

Next, the expiry job. It cancels old holds in one SQL statement (so two copies of the job can't cancel the same order twice) and then adds each unit back. `interval '10 minutes'` is how Postgres writes a length of time.

```js
async function expireHolds(db, redis) {
  const rows = await db.any(`
    UPDATE orders SET status = 'cancelled'
    WHERE status = 'held' AND held_at < now() - interval '10 minutes'
    RETURNING sale_id, user_id`)
  for (const { sale_id, user_id } of rows) {
    await redis.incr(`stock:${sale_id}`)
    await redis.srem(`buyers:${sale_id}`, user_id) // let the shopper try again
  }
  return rows.length
}
```

## What if Redis loses the counter?

Redis keeps data in memory. If it restarts, the counter may be gone or old. Redis can save to disk with an **AOF** (append-only file: a log of every write), but with the common setting `appendfsync everysec` it can lose up to about 1 second of writes in a crash (see the Redis persistence page in Sources).

So treat Redis as the fast gate, and the **Orders DB as the record of truth**. Before reopening after a crash, rebuild the counter: `stock_total − (orders that are held or paid)`. In the example, 100 − 68 paid − 0 held = 32 units left after the 10-minute expiry. Also run a check after every sale: if the number of orders is above the stock, something went wrong, and you can cancel the latest extras and refund them.

## Bigger stock: one counter is not enough

One key lives on one Redis core, so the limit is about 50k scripts a second. For a stock of 10k units with a million clicks, split the stock into 10 keys of 1,000: `stock:7:0 … stock:7:9`. Pick a key by `hash(user_id) mod 10`; if that key is empty, try the next one. This is the same idea as the sharded counter in [distributed counter](/?topic=distributed-counter&read). The cost: the last few units can be spread over keys, so a shopper may be told "sold out" while another key still has 3 units. Do a final sweep over all keys before saying "sold out" to everyone.

## Where it stops, and what it costs

- A second system to run. Redis plus the database plus a queue means three things that can fail, and the counter and the database can disagree.
- 10× admission leaves units unsold if almost nobody who is admitted pays. Watch the live sell-through rate and open the room wider if units are left.
- Bots still beat a waiting room. Add per-account limits, phone checks and a challenge page before the room.
- Everything here is for a few units. For a very large stock with no crowd (a normal shop), the single SQL statement is enough and far simpler.

## How to choose

- **A normal shop, a few orders a second:** use `UPDATE … WHERE stock > 0`. It is correct and needs nothing else.
- **A sale with a few thousand units and a calm crowd (under about 200 requests a second per product):** a row lock or that one statement is enough. Add a waiting room if the crowd is larger.
- **A real flash sale (thousands of clicks a second, tiny stock):** CDN, waiting room, a Redis counter with a Lua script, a queue, and a hold timer.
- **A sale with seats, not counts:** see [ticket booking](/?topic=ticket-booking&read), where each seat is its own row that needs a hold.
- **A sale where fairness matters more than speed:** use a lottery: collect entries for a while, then draw winners at random.

## ⚠️ Critical Mistakes

1. **Read, then write.** Checking the stock in one step and subtracting in another is the bug the whole topic is about. Use one statement or one script.
2. **Trusting the page counter.** "Only 3 left" on the page is a cached number. The real decision is the atomic step.
3. **No hold expiry.** Units held by people who never pay stay lost. In the example, 32 of 100 units.
4. **Writing every click to the database.** Only the winners need rows. Answer "sold out" from Redis or the CDN.
5. **Letting the waiting room admit too few.** If you admit exactly 100 and 30 never pay, 30 units sit unsold while shoppers are told "sold out". Admit about 10× and watch the sell-through.
6. **No unique rule on the order.** A retried queue event creates a second order. Add `UNIQUE (sale_id, user_id)`.
7. **Forgetting Redis can lose data.** Keep the database as the truth and know how to rebuild the counter.

## Interview Q&As

**Q: Design a Flash Sale System with Zero Overselling** ([PracHub](https://prachub.com/interview-questions/design-a-flash-sale-system-with-zero-overselling))

A: Start with the three jobs: never sell a unit twice, survive the spike, and give back unpaid units. Then draw the path: CDN and waiting room, an Order API, an atomic Redis counter (a Lua script), a queue to the database, and a payment hold of 10 minutes with an expiry timer. Give the numbers: 500k shoppers, 200k clicks a second at the peak, a row lock at about 200 a second, a Redis script at about 50k a second. Say this in the interview: "The check and the subtract must be one atomic step; everything else protects that step." The report does not say which company asked it, so this note does not name one.

**Q: Design scalable inventory system and avoid races** ([PracHub](https://prachub.com/interview-questions/design-scalable-inventory-system-and-avoid-races))

A: Name the race first: two requests read the same stock. Show the fixes in order of cost: one SQL statement with `WHERE stock > 0`, then a row lock, then an atomic counter in Redis for hot items, with the database as the record of truth. Add idempotency (a unique rule on the order), reservations with an expiry, and a nightly check that the counter equals total stock minus held and paid orders. I could not open this report to check which company it came from, so none is listed.

**Q: Why not just use a database lock?**

A: It is correct, but one product is one row, and a row changes one request at a time. At 5 ms each that is 200 a second. In the simulator, with 20k clicks and a 2-second patience limit, only 2,400 are served and 17,600 time out. Use it behind a waiting room, or for small sales.

**Q: What breaks at 10× the load?**

A: The one Redis counter. At about 50k scripts a second per core, a million clicks a second needs the waiting room and CDN to cut traffic first, and the stock split over several keys. The queue and the workers scale by adding partitions and workers.

**Q: What if Redis dies in the middle of the sale?**

A: Stop selling, rebuild the counter from the database (total − held − paid), then reopen. Every winner is also on the queue, so the database ends up with all their orders. Accept that for a few seconds shoppers see an error rather than risk a wrong count.

**Q: How do you stop bots and make it fair?**

A: Layers: a login, one unit per account, a challenge page, a rate limit per address, and a waiting room with a random draw instead of first come first served. No single one is enough.

**Q: How would you test it?**

A: Replay a spike with a load tool: 10× the expected clicks on 100 units. Check that exactly 100 orders exist, none twice, and that the hold timer returns the right number of units. Run the same test with a worker killed in the middle.

## Related topics

- [Ticket booking](/?topic=ticket-booking&read): sales where each seat is a row with a timed hold.
- [Distributed counter](/?topic=distributed-counter&read): splitting one hot number over many keys.
- [Rate limiter](/?topic=rate-limiter&read): keeping bots and floods out before the sale.
- [Message queue](/?topic=message-queue&read): how the queue carries winners to the database.
- [Redis basics](/?topic=redis-basics&read): the in-memory store behind the counter.
- [Idempotent payments](/?topic=payment-idempotency&read): making a repeated event safe.

## Sources

- Redis documentation, "Scripting with Lua" (atomic execution of scripts): https://redis.io/docs/latest/develop/programmability/eval-intro/
- Redis documentation, "Persistence" (AOF and `appendfsync everysec`): https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/
- PostgreSQL documentation, "Transaction Isolation: Read Committed" (a blocked UPDATE re-checks its WHERE on the new row): https://www.postgresql.org/docs/current/transaction-iso.html
- Reported questions: [PracHub, Design a Flash Sale System with Zero Overselling](https://prachub.com/interview-questions/design-a-flash-sale-system-with-zero-overselling) and [PracHub, Design scalable inventory system and avoid races](https://prachub.com/interview-questions/design-scalable-inventory-system-and-avoid-races).
- The simulator in this topic: 20k generated clicks, 100 units, one fixed seed, measured in the browser.

## Why This Matters

Flash sales are where a design meets real money: one missed edge case becomes a refund, a news story or a lost customer. The same ideas appear in ticket drops, coupon codes, concert presales and limited game items: an atomic check-and-take, a gate that shapes the crowd, a queue that protects the database, and a timer that returns what nobody used. If you can explain why "read, then write" breaks and what replaces it, you can handle most inventory questions.
