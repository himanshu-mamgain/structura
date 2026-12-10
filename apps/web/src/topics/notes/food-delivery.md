# Food Delivery (Order, Dispatch and Live Tracking)

> 💡 **TL;DR**: A **food delivery app** is a **three-sided marketplace**: a customer orders, a restaurant cooks, and a courier carries the bag. The system saves each order as a **state machine** (a fixed set of steps, such as placed, accepted, picked up and delivered, where each step can only follow certain others). When the kitchen accepts, an event reaches a **dispatch service**, which finds free couriers near the kitchen in a **geo index** (a store that answers "who is within 3 km of this point?") and sends an offer that the courier can decline. Couriers send their position every few seconds, and a **WebSocket** (a connection that stays open so the server can push data) shows it on the customer's map. The hard part is timing: a courier who arrives too early wastes time, and one who arrives late lets the food go cold.

## At a glance

| | Nearest courier at once | Best pairs every 30 seconds | Just in time |
|---|---|---|---|
| When is a courier chosen? | The moment the kitchen accepts | At the next 30-second tick, for all waiting orders together | When ride time ≈ time left until the food is ready |
| Courier waiting at the counter (18 orders, 20 couriers) | 8.1 minutes | 8.0 minutes | 0.2 minutes |
| Average time from tap to door (same run) | 28.2 minutes | 28.2 minutes | 29.3 minutes |
| Average time in the lunch rush with 12 couriers (36 orders) | 46.1 minutes | 46.4 minutes | 52.0 minutes |
| Needs a good prep time from the kitchen? | No | No | Yes |
| Best when | Couriers are scarce | Many orders arrive together | Couriers are plentiful and food takes a while |

The numbers come from this topic's simulator: a 10 km × 10 km city, 6 restaurants, couriers riding 24 km/h (0.4 km a minute) along city blocks. They show the shape of the trade-off, not a real company's results.

## What a food delivery system is, and what problem it solves

You open an app, pick a restaurant, pay, and 30 minutes later a person hands you a bag. Behind that sit three groups with different goals:

- The **customer** wants hot food, soon, with a price and a time that don't change.
- The **restaurant** wants a steady flow of orders it can cook, and a courier who arrives when the bag is ready.
- The **courier** (a driver or rider) wants pay that is worth the ride, and little waiting.

A **marketplace** is a service that matches two or more groups who need each other. A *three-sided* one matches all three at once, and that is what makes it hard. Without one, a customer would phone the restaurant, and the restaurant would find its own rider. The app replaces that with software that takes the order, takes the payment, picks a courier, and shows where they are.

The software must do five jobs:

1. **Order**: save what was ordered, take payment, and track the order's state.
2. **Search and menu**: show nearby open restaurants (a separate search problem, see [Search autocomplete](/?topic=search-autocomplete&read)).
3. **Dispatch**: choose a courier for each order, and choose *when*.
4. **Location**: know where every courier is, right now.
5. **Tracking**: show the customer where their courier is.

This topic follows jobs 1, 3, 4 and 5.

## The order is a state machine

A **state machine** is a model with a few named states and fixed moves between them. An order has these states (code-style names, as they appear in the database):

| State | Meaning | Next states allowed |
|---|---|---|
| `PLACED` | Saved, card checked, waiting for the kitchen | `ACCEPTED`, `CANCELLED` |
| `ACCEPTED` | The kitchen said yes and gave a prep time | `ASSIGNED`, `CANCELLED` |
| `ASSIGNED` | A courier accepted the offer | `PICKED_UP`, `ACCEPTED` (courier dropped out), `CANCELLED` |
| `PICKED_UP` | The courier has the bag | `DELIVERED` |
| `DELIVERED` | Done; money is captured | none |
| `CANCELLED` | Stopped; the card hold is released | none |

Every move is a **conditional update**: an `UPDATE` that only changes the row if it is still in the state you expect.

```sql
UPDATE orders SET state = 'ACCEPTED', ready_at = now() + interval '14 minutes'
 WHERE id = 'ord_1' AND state = 'PLACED';
```

The database tells you how many rows changed. One means you moved the order. Zero means somebody else got there first, or the order was cancelled, and you must stop. This one idea fixes many bugs: a kitchen that taps "accept" twice, a courier app that retries on a bad network, and two services that react to the same event.

## What a customer's tap does, step by step

One real order from start to finish. Prices are in paise (100 paise = ₹1), so `31000` is ₹310.

| Step | What happens | Where |
|---|---|---|
| 1 | The app sends `POST /orders` with an `Idempotency-Key` (a unique text the app makes once per tap) | Customer App → API Gateway → Order Service |
| 2 | The Order Service inserts the order as `PLACED`. If the key was seen before, it returns the first order instead of making a second | Orders DB |
| 3 | The Payment Service **authorises** the card: it asks the bank to hold ₹310 but does not take it yet | Payment Service |
| 4 | The order is sent to the restaurant's tablet. The kitchen accepts and says "14 minutes" | Restaurant Tablet |
| 5 | `PLACED` → `ACCEPTED`, with `ready_at` = now + 14 minutes. An `OrderAccepted` event is written to Kafka | Order Service, Order Events (Kafka) |
| 6 | The Dispatch Service reads the event and starts looking for a courier | Dispatch Service |

Why authorise first and capture later? If the kitchen rejects the order or no courier is found, you only release the hold. Nothing was taken, so nothing has to be refunded. See [Payment system](/?topic=payment-system&read) for the money side, and [Idempotent payments](/?topic=payment-idempotency&read) for why the key matters.

Why an event and not a direct call to Dispatch? If Dispatch is slow or down, a direct call would make the customer's checkout slow or fail. With an event, the Order Service writes to **Kafka** (a log of events that other services read at their own pace; see [Kafka](/?topic=kafka&read)) and returns. Dispatch catches up when it can.

## Finding couriers near a kitchen

Dispatch needs one answer: *which free couriers are close to this restaurant?*

Every courier's phone sends a **ping** every 4 seconds: courier id, latitude, longitude and time, about 40 bytes. Each ping is a reading from the phone's global positioning system (GPS) chip, which finds its place from satellites. The Location Service writes each ping into **Redis** (an in-memory data store; see [Redis basics](/?topic=redis-basics&read)) using its geo commands:

```
GEOADD couriers 77.2090 28.6139 courier:7
GEOSEARCH couriers FROMLONLAT 77.2100 28.6150 BYRADIUS 3 km ASC COUNT 10
```

The first line stores courier 7's latest position; a newer ping for the same courier overwrites the old one. The second asks for the 10 nearest couriers within 3 km, nearest first. Redis keeps the points in a sorted structure keyed by **geohash**, a short text code for a map cell (a 6-character geohash is about 1.2 km × 0.6 km), so it reads a few cells and not every courier. This is the same idea as in [Proximity service](/?topic=proximity-service&read).

**Why not PostgreSQL for pings?** Count the load. Say 200k couriers are online at the dinner peak. 200k ÷ 4 s = 50k writes a second, and 50k × 40 bytes = 2 MB a second. A relational database could do it, but the history of those pings is rarely read, and only the *latest* position matters for dispatch. So the latest position lives in Redis (200k × about 50 bytes = about 10 MB, tiny), and, if you want history, the pings are also written to a log for later analysis.

**Stale pings.** A courier who goes into a tunnel stops pinging. If their last ping is older than 30 seconds, treat them as unknown and leave them out of search. The simulator's couriers always ping, so this case is not shown.

## Choosing a courier, and choosing when

Two questions, and the second is the one most people forget.

### Who?

The simplest rule: the **nearest free courier**. Another rule: collect all waiting orders for 30 seconds, then pair orders and couriers by shortest distance across all of them (a **batch** match). Real systems add more to the score: the courier's rating, the direction they are heading, whether they already carry another order, and an estimate of the ride time (the **estimated time of arrival (ETA)**) from a routing service. Batching matters most when orders arrive together, since one courier should not be given a good order while another order has no courier left.

In this topic's simulator, batching gave almost the same result as nearest-at-once: 46.4 minutes against 46.1 in the lunch rush with 12 couriers, and 8.0 against 8.1 minutes of courier waiting with 20 couriers. A simple model like this one has no stacked orders, so batching has little to optimise. Real services batch so they can also give one courier two orders from the same restaurant.

### When?

Food takes 10 to 20 minutes to cook. If you send the nearest courier at the moment the kitchen accepts, and the ride takes 5 minutes, the courier stands at the counter for 5 to 15 minutes. That is their time, wasted, and a courier who could have taken another order.

**Just in time** dispatch waits and sends the courier so they arrive when the food is ready:

```
send at = ready time − ride time − 0.5 minutes (30 seconds of slack)
```

One real order in the simulator (18 orders, 8 couriers): order 1 is placed at 0:10 and the food is ready at 14:10. With nearest-at-once, the courier reaches the restaurant at 5:25, so they wait 8 minutes 45 seconds. With just in time, the courier is sent at 6:30 and arrives at 14:00, ten seconds before the food is ready.

The cost: you promise a courier later, so if anything is late (a slow ride, a courier who declines), the food waits. Over the whole run (18 orders, 8 couriers):

| Rule | Average tap to door | Slowest 1 in 10 | Courier waits for food | Food waits for courier |
|---|---|---|---|---|
| Nearest at once | 40.3 minutes | 62.8 minutes | 2.5 minutes | 12.3 minutes |
| Just in time | 39.3 minutes | 54.8 minutes | 0.1 minutes | 11.2 minutes |

Here just in time is better on every row, because couriers are limited and not wasting them at counters leaves more of them free for the next order.

But with a lunch rush (36 orders) and 12 couriers, the same rule gives 52.0 minutes against 46.1, and food waits 22.6 minutes against 16.7. Couriers are the scarce thing, so sending one late means the order queues behind others. The lesson: **supply decides the rule.** When you have spare couriers, time them. When you do not, send them at once.

## Offers, declines and timeouts

A courier is a person, not a server, so an offer can fail in new ways. The Dispatch Service sends an **offer** (a push message) showing the pickup, the drop-off and the pay, with about 30 seconds to answer. Three outcomes:

- **Accept**: the Dispatch Service writes the courier on the order with a conditional update:

```sql
UPDATE orders SET courier_id = 7, state = 'ASSIGNED'
 WHERE id = 'ord_1' AND courier_id IS NULL AND state = 'ACCEPTED';
```

One row changed means this courier won. Zero means another offer or a cancellation got there first, so tell the courier "sorry, gone" and stop. This makes "one order, one courier" a property of the database, not of timing luck.
- **Decline**: remember who declined and offer to the next courier. Don't offer the same order to the same person again.
- **Silence**: after 30 seconds treat it as a decline.

In the simulator with "3 in 10 offers declined" (18 orders, 8 couriers, nearest at once), there were 28 offers for 18 orders: 10 declines. Each decline costs 30 seconds, and the average tap to door went from 40.3 to 42.8 minutes, with the slowest 1 in 10 at 65.7 minutes.

**No courier at all.** At a dinner rush every courier may be busy. Options, in the order you would try them: widen the search radius, raise the pay offered (so more people go online), tell the customer a later time *before* they pay, and finally cancel and release the hold. [Uber surge](/?topic=uber-surge&read) is the same trade in pricing form.

## Live tracking

The customer wants a moving dot on a map. Two ways:

- **Polling**: the app asks "where is my courier?" every 2 seconds. With 100k customers watching, that is 100k ÷ 2 = 50k requests a second, mostly asking for nothing new.
- **Push**: the app opens one **WebSocket** to the Tracking Gateway. Each ping the Location Service gets is sent through that connection to the one customer who is watching that courier. Each message is a few dozen bytes. See [WebSocket scaling](/?topic=websocket-scaling&read) and the guide on short polling, long polling, SSE and WebSocket (SSE: server-sent events, a one-way stream from server to browser).

The Tracking Gateway needs to know which connection belongs to which order. It keeps a table in memory: order → connection, and the Location Service looks up the order for a courier. If a phone loses signal, the app reconnects and asks once for the latest position, so the map doesn't stay blank.

**Showing a time.** The ETA on the map is the ride time left, from a routing service, plus the time waiting for the food if the courier is early. A common bug is to show a courier's ride time and forget that the food is not ready yet.

## Capacity, with the working shown

| Quantity | Working | Result |
|---|---|---|
| Orders a second, average | 2 million a day ÷ 86,400 s | about 23 |
| Orders a second, dinner peak (3× average) | 23 × 3 | about 69 |
| Order events a day | 8 per order × 2 million | 16 million, about 185 a second |
| Courier pings, peak | 200k couriers ÷ 4 s | 50k a second |
| Ping bytes, peak | 50k × 40 bytes | about 2 MB a second |
| Latest-position index | 200k × about 50 bytes | about 10 MB |

The takeaway: orders are a small, important, transactional load, so put them in PostgreSQL. Pings are a huge, simple, short-lived load, so put them in Redis. Don't use one store for both.

## Scaling and failure

- **Split by city.** Orders, couriers and restaurants almost never cross a city. Shard the Orders DB and the location index by city (see [Database sharding](/?topic=database-sharding&read)). A problem in one city stays there.
- **A dispatch worker dies.** Kafka keeps the `OrderAccepted` event. Another worker reads it. Because "assign" is a conditional update, two workers handling the same order cannot both win.
- **A sweeper job** looks for orders stuck in `ACCEPTED` for more than a few minutes and re-runs dispatch. Without it, a lost event is a customer who waits forever.
- **The kitchen never answers.** After a timeout, cancel and release the hold.
- **Redis loses data.** Couriers' next ping (4 seconds later) rebuilds it. This is why the index is a cache of recent facts, not the source of truth.
- **Duplicate taps.** The `Idempotency-Key` makes the second `POST /orders` return the first order.

## The code

The first block claims an order for one courier (a conditional update; zero rows means someone else won). The second finds couriers in Redis nearest-first and offers to them one at a time. The third decides when to send a courier.

```javascript
async function assign(db, orderId, courierId) {
  const { rowCount } = await db.query(
    `UPDATE orders SET courier_id = $2, state = 'ASSIGNED'
      WHERE id = $1 AND courier_id IS NULL AND state = 'ACCEPTED'`,
    [orderId, courierId],
  )
  return rowCount === 1 // false: someone else got it first
}

async function dispatch(order, redis, offer) {
  const tried = new Set()
  for (let round = 0; round < 5; round++) {
    const near = await redis.geosearch('couriers', { longitude: order.lng, latitude: order.lat },
      { radius: 3, unit: 'km' }, 'ASC', { COUNT: 10 })
    const next = near.find((id) => !tried.has(id) && isFree(id))
    if (!next) break
    tried.add(next)
    if (await offer(next, order, 30_000)) return next // accepted within 30 s
  }
  return null // no courier: widen the radius, raise the pay, or tell the customer
}

function sendAt(order, courier, kmPerMin = 0.4) {
  const rideMin = manhattanKm(courier, order.restaurant) / kmPerMin
  return order.readyAt - rideMin - 0.5
}
```

In `dispatch`, `COUNT: 10` returns at most 10 candidates, and the loop tries up to 5 rounds so it cannot run forever. In `sendAt`, `kmPerMin = 0.4` is 24 km/h, and `0.5` is 30 seconds of slack. `isFree`, `offer` and `manhattanKm` are helpers you would write: a lookup of the courier's state, a push message that waits for an answer, and the block-by-block distance |Δx| + |Δy|.

## How to choose

- **Few couriers, lots of orders** (lunch rush, a new city): send the nearest courier at once; add batching if orders arrive together.
- **Plenty of couriers, long cooking times** (a quiet afternoon, slow kitchens): send just in time to cut courier waiting.
- **Unreliable prep times**: add slack, or learn each kitchen's real time from past orders. Just in time is only as good as the "ready at" it is given.
- **Orders from the same kitchen close together**: stack them on one courier (not modelled here).
- **Pings**: Redis geo for the latest position; a log for history.
- **Tracking**: WebSocket push for live maps; a plain refresh is fine only for a "status" page.

## ⚠️ Critical Mistakes

- **Writing the courier on the order with a plain update.** Two couriers accept in the same second and the last write wins; the first courier rides to a restaurant for an order that is not theirs. Use `WHERE courier_id IS NULL`.
- **Calling Dispatch from the checkout request.** One slow service stops people ordering. Use an event.
- **Capturing the payment at order time.** If no courier is found, you must refund. Authorise first, capture at delivery.
- **Storing pings in the orders database.** 50k writes a second at the peak crowds out real orders.
- **Trusting the kitchen's prep time blindly.** Some kitchens say 10 minutes and take 25. Learn from past orders, and compare promised and real times.
- **Sending the courier at once, always.** At 20 couriers in the simulator, couriers spent 8.1 minutes on average waiting for food.
- **Timing every courier tightly when couriers are scarce.** In the 12-courier lunch rush, just in time was 5.9 minutes slower on average.
- **No sweeper.** An event lost between services leaves an order in `ACCEPTED` forever.
- **Showing a ride ETA that ignores the food.** The customer sees "2 minutes" and the courier is still waiting at the counter.

## Interview Q&As

**Q: Design a food delivery backend (Uber Eats style)** ([Uber, PracHub](https://prachub.com/interview-questions/design-a-food-delivery-backend-uber-eats-style))

A: Start by naming the three actors (customer, restaurant, courier) and the five jobs (order, search, dispatch, location, tracking). Then say the spine in one breath: an order service with a state machine in PostgreSQL, an event after the kitchen accepts, a dispatch service that searches a Redis geo index and sends offers, and a WebSocket gateway for the map. Give numbers: 2 million orders a day is about 23 a second (69 at the peak), and 200k couriers pinging every 4 seconds is 50k writes a second. Say what the database enforces: one order, one courier, by a conditional update.

**Q: System design for the Uber Eats delivery platform: geo search, dispatch and live tracking** ([Uber, PracHub](https://prachub.com/interview-questions/system-design-for-the-uber-eats-delivery-platform-geo-search-dispatch-and-live-tracking))

A: Cover the three named parts in order. Geo search: a geohash or Redis geo index, searching the courier's cell and its neighbours. Dispatch: nearest or batch, with offers that time out after about 30 seconds and a retry on the next courier. Live tracking: pings go to the Location Service, and a gateway pushes them over WebSockets. The reported follow-up, "how does dispatch handle a shortage of couriers during a dinner rush?", has a ready answer: widen the radius, raise pay, quote a later time before payment, and stop holding couriers back for timing.

I searched PracHub, Exponent and other sites for more reports. These two are the ones I could link with a company; I could not open the pages themselves in this session, so the company, round and date come from the search listings.

**Q: How do you stop two couriers being given the same order?**

A: Don't rely on timing. Make the database the referee: `UPDATE orders SET courier_id = ? WHERE id = ? AND courier_id IS NULL`. One row changed means you won; zero means you lost, and you tell that courier. Say "this is a compare-and-set, and it works on any store that supports conditional writes". It also handles two dispatch workers handling the same event after a retry.

**Q: Why not send the nearest courier as soon as the kitchen accepts?**

A: Because food takes 10 to 20 minutes, the courier would wait at the counter. In the simulator with 20 couriers, that waiting was 8.1 minutes per order on average, against 0.2 with just in time. Then give the other side: with scarce couriers (12 for 36 orders) just in time was slower, 52.0 against 46.1 minutes. Say "I'd choose by supply, and measure both".

**Q: What breaks at 10× the load?**

A: The pings first: 10× 50k is 500k writes a second, so shard the location index by city and by geohash prefix, and drop pings that are older than a few seconds when a shard is behind. Orders stay manageable (about 690 a second at the peak) and shard by city. Tracking connections grow with watching customers, so add gateway machines and keep the order-to-connection table in Redis so any machine can find it.

**Q: How would you test dispatch before shipping it?**

A: Replay a day of real orders through a simulator like this topic's, with the old rule and the new rule, and compare tap to door (average and slowest 1 in 10), courier waiting, food waiting and declines. Then run the new rule in one small city for a week. Say that a rule that wins in a quiet city can lose in a busy one.

## Related topics

- [Proximity service](/?topic=proximity-service&read): the geo index behind "couriers near this kitchen".
- [Uber surge pricing](/?topic=uber-surge&read): raising the price or pay when couriers run short.
- [Ticket booking](/?topic=ticket-booking&read): another case of "never give one thing to two people".
- [Kafka](/?topic=kafka&read): the log that carries order events to dispatch.
- [WebSocket scaling](/?topic=websocket-scaling&read): holding many open connections for live maps.
- [Payment system](/?topic=payment-system&read): authorise, capture and refund.

## Sources

- Reported questions: [PracHub, Uber, food delivery backend](https://prachub.com/interview-questions/design-a-food-delivery-backend-uber-eats-style) and [PracHub, Uber, Uber Eats delivery platform](https://prachub.com/interview-questions/system-design-for-the-uber-eats-delivery-platform-geo-search-dispatch-and-live-tracking).
- [Redis: GEOSEARCH](https://redis.io/docs/latest/commands/geosearch/) and [GEOADD](https://redis.io/docs/latest/commands/geoadd/), the geo commands used above.
- Written from scratch; no company's internal design is copied. The simulator in this topic is a toy city with fixed random seeds, run in your browser.

## Why This Matters

Many apps match people to scarce workers in real time: rides, deliveries, home services. They all share the same pieces: a state machine that cannot be corrupted, a fast index of who is where, a rule that picks who and when, and a push channel to show progress. The simulator's lesson applies far beyond food: the "best" rule depends on how scarce your supply is, so measure it instead of trusting a rule of thumb.
