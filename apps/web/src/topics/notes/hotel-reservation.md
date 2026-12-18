# Hotel Reservation System (Booking.com-style)

> 💡 **TL;DR**: A **hotel reservation system** lets guests search many hotels for chosen dates and then book a room. It is two systems in one. **Search** reads a fast, slightly old copy of the data, so a guest sees results in under a second. **Booking** must be exactly right: a room may not be sold twice. To do that, the database keeps a count of rooms for every **room type** (such as "Deluxe") and every **night**, and a booking changes those counts with one **atomic conditional update** (a single statement that checks "is there room?" and changes the count in the same instant, so two guests can never both win the last room). While the guest pays, the room is kept on a **hold** (a reservation that expires in 10 minutes). Every click carries an **idempotency key** (a code that makes a repeated request do nothing the second time), so a retry never books or charges twice. Without this design you either sell rooms twice, or you stop the whole site every time two guests look at the same room.

## At a glance

| | Check the count, then write | One atomic conditional update | Hold, then pay |
|---|---|---|---|
| What happens | Each guest reads "0 reserved", then writes "1 reserved" | One statement: add 1 only if `reserved < total` | The update also creates a `HELD` reservation that expires |
| 50 guests press Book for 10 rooms | 25 requests read at once, so 25 rooms are booked: 15 too many | Exactly 10 succeed, 40 are told "sold out" | Same 10 succeed; 40 refused before they see a card form |
| Cost | Guests are walked to other hotels | A row can do about 200 bookings a second | A guest who walks away locks a room for 10 minutes |
| Use it | Never | Always | When payment is a separate step, which is almost always |

## What a hotel reservation system is, and why it is hard

A **hotel reservation system** is the software behind sites such as Booking.com or a hotel chain's own site. A **hotel manager** adds hotels, **room types** (a group of identical rooms, such as "Deluxe, sea view") and prices. A **guest** searches by place, dates and price, picks a room, pays, and gets a confirmation by email and SMS (text message).

Searching and booking look similar but need opposite things:
- **Search** must be fast and can be a little wrong. If a hotel shows "3 rooms left" when the true number is 2, no harm is done. Search is also far more frequent: about 100 searches for every booking (an assumption).
- **Booking** can take a second but must be exactly right. If two guests book the last room, one of them arrives at a hotel with no room.

Four things make booking hard:
1. **The last room.** Many guests press Book at the same moment (a "race").
2. **Nights.** A stay covers several nights, and each night has its own count of free rooms.
3. **Money.** The card network (the **payment provider**) answers late, or sometimes never.
4. **Retries.** A guest who sees no answer presses Book again.

If you did not design for these, you would sell the same room twice, charge guests twice, or lock the whole hotel while one guest types a card number.

## How it works underneath

### 1. Inventory is a count per room type and night

You could store one row per physical room per night. Most guests do not care which room number they get, so a smaller design works: one row for each **room type and night**, with `total` (rooms that exist) and `reserved` (rooms already sold).

| room_type_id | night | total | reserved |
|---|---|---|---|
| 8812 (Deluxe) | 2027-02-12 | 10 | 7 |
| 8812 (Deluxe) | 2027-02-13 | 10 | 10 |
| 8812 (Deluxe) | 2027-02-14 | 10 | 3 |

A guest wants Deluxe from 12 Feb to 14 Feb. A stay is a **half-open range** of dates, written `[12 Feb, 14 Feb)`: the check-in day counts, the check-out day does not. So it is 2 nights, 12 and 13 Feb, and the room is free again on 14 Feb for the next guest. This booking fails, because the 13 Feb row has 10 of 10 reserved. Another guest wanting 13 to 15 Feb also fails. A guest wanting 14 to 16 Feb works. The half-open range is what lets one guest check out and the next check in on the same day.

How big is this table? 10,000 hotels × 5 room types × 365 days ahead = **18.25 million rows**. At about 50 bytes a row that is 912 MB. It fits in one ordinary SQL database. Rows for past nights are deleted or archived, and rows for a new day are added by a daily job.

### 2. The race for the last room

Here is the naive code, in words: read `reserved` for the night, check that it is below `total`, then write `reserved + 1`. The flaw is the gap between the read and the write.

One real example, from the simulator: 10 rooms left, and 50 guests press Book in the same second. The app server handles 25 requests at once (an assumption). The first 25 requests all read `reserved = 0` before any of them has written. All 25 see room, all 25 write. The count is now 25 for 10 rooms: **15 rooms sold twice**. The next batch reads 25 and is refused, but the damage is done.

The fix is to make the check and the change one statement:

```sql
UPDATE room_inventory
SET reserved = reserved + 1
WHERE room_type_id = 8812 AND night = '2027-02-12' AND reserved < total;
```

This statement says: "add 1, but only if there is still room". The database takes a **row lock** (a hold on that one row, so other statements wait for their turn) while it runs. The first 10 statements find `reserved < total` and change one row each. The 11th finds `reserved = 10`, matches no row, and reports **0 rows changed**. The code reads "0 rows changed" as "sold out". The database makes the decision, not the app server, so it does not matter how many app servers there are.

What it costs: the row lock is held until the transaction ends. If a booking holds it for about 5 ms (an assumption: two updates and a commit), one row can do 1000 ÷ 5 = **200 bookings a second**. For 500 guests the last one waits 500 × 5 ms = 2.5 s. Real traffic is far below this: the whole system sees about 40 bookings a second at peak, spread over thousands of rows. Only a rush on one hotel is slow, and a slow answer is better than a wrong answer.

As a safety net, the table also has `CHECK (reserved <= total)`. If a bug ever tries to go over, the database refuses it.

### 3. Many nights, one transaction

A 2-night stay changes 2 rows, and it must be all or nothing. If the 12 Feb update works and the 13 Feb update finds no room, the 12 Feb change must be undone. The answer is a **transaction** (a group of changes that either all happen or none do): `BEGIN`, one update per night, and `ROLLBACK` as soon as any update changes 0 rows, otherwise `COMMIT`.

Update the nights in date order, always. Imagine guest A books 12 then 13, and guest B books 13 then 12. A locks 12, B locks 13, and now each waits for the other: a **deadlock** (a circular wait, which the database ends by cancelling one). One fixed order means nobody waits in a circle.

### 4. Holds: keep the room while the guest pays

Paying takes a minute or more. There are two ways to handle it:

| | Pay first, then book | Hold, then pay |
|---|---|---|
| Room taken at | after the card is charged | before the guest sees the card form |
| 50 guests, 10 rooms | all 50 are charged ₹17k, 40 are refunded: ₹680k sent back | 10 guests pay, 40 are told "sold out" at once |
| Guest who walks away | no effect on the room | room is locked until the hold expires |
| Extra work | refunds, and card fees you do not get back | an expiry worker |

(Price: 2 nights × ₹8,500 = ₹17k. 40 refunds × ₹17k = ₹680k.)

Hold, then pay is the usual choice. The booking transaction also inserts a row in `reservations` with `status = 'HELD'` and `hold_expires_at = now() + 10 minutes`. 10 minutes is a typical choice: long enough to find a card, short enough that abandoned holds do not hide rooms.

A **Hold Expiry Worker** runs every minute. It finds reservations that are still `HELD` with an old `hold_expires_at`, marks them `EXPIRED`, and subtracts 1 from `reserved` on each night, in one transaction. In the simulator, 10 holds are made and 60% of the holders never pay: 6 rooms come back on sale after 10 minutes, and 6 of the 40 guests who first saw "sold out" can now get them.

When the payment webhook arrives (see below), confirm only a live hold:

```sql
UPDATE reservations SET status = 'CONFIRMED'
WHERE reservation_id = 'res_8f2a' AND status = 'HELD' AND hold_expires_at > now();
```

If this changes 0 rows, the hold has expired, and the room may already belong to someone else. The payment is refunded. Hold time is a trade-off: a longer hold means fewer lost payments but more locked rooms.

### 5. Retries and idempotency keys

A guest presses Book, the network is slow, no answer arrives, the guest presses Book again. The server cannot tell "a second click" from "a second guest". Without help, the second request is a new booking: it takes another room and charges the card again.

The cure is an **idempotency key**: the browser makes a random code (such as `7c1f-e0aa-4b21`) once for each booking attempt, and sends the same code with every retry. The `reservations` table has a unique index on `idempotency_key`. The insert is `INSERT … ON CONFLICT (idempotency_key) DO NOTHING`. A retry hits the unique index, inserts nothing, and the server returns the saved reservation. In the simulator, 1 in 10 guests retries: with 50 guests that is 5 retries. With a key, 5 are replayed and 0 extra rooms are taken. Without a key, retries that arrive while rooms remain take a second room for the same guest (2 of 20 in the 500-guest, pay-first example).

### 6. Payment is asynchronous

The Booking Service does not talk to the card network itself. It asks a **Payment Service**, which sends one charge to the **Payment Provider** with the reservation id as the idempotency key. The provider answers in two ways: the immediate response, and later a **webhook** (a call from the provider to our server when the payment is done). If our server was down or the answer was lost, we are left not knowing.

So a reservation has states: `HELD` (room kept, not paid), `PAYMENT_PENDING` (charge sent, answer unknown), `CONFIRMED`, `EXPIRED`, `CANCELLED`. A timed-out charge moves to `PAYMENT_PENDING`, never to "failed", because the card may have been charged. A **Reconciliation Job** runs daily (and more often for pending ones): it lists the provider's charges, compares them with our `payments` table, and for each pending payment either confirms the booking (the card was charged), or refunds and frees the room. It also checks the count: for each night, `reserved` must equal the number of live reservations that cover that night. If not, it repairs the number.

### 7. Search: a separate, cached copy

Search must answer "hotels in Mumbai, 12 to 14 Feb, 2 guests, under ₹10k" in under 300 ms (a goal), at about 405 searches a second on average and 4k at peak (35 million a day ÷ 86,400 s; ×10 for peak). The booking database is not the place for this. The **Search Index** is a copy built for reading: hotels by city or map area (see the [Proximity service](/?topic=proximity-service&read) topic), with rates and a rough count of rooms left, refreshed every 30 seconds (an assumption) and also after each "booking confirmed" event.

Because it is a copy, it can be a little wrong. A guest may see "1 left" for a room that was sold 20 seconds ago, click it, and then be told "sold out" at booking time. That is acceptable, and it is why only the booking path reads the true count.

### 8. Overbooking

Not every confirmed guest arrives: about 10% do not (an assumption; some cancel, some never show). A hotel that sells exactly its rooms will have empty beds. So many hotels allow `total` above the real room count. With 10% overbooking, 10 rooms → floor(10 × 1.1) = 11 bookings; 40 rooms → 44. If 11 are confirmed and 1 does not come (floor(11 × 10%) = 1), 10 arrive for 10 rooms: everyone sleeps. If more guests arrive than rooms, the hotel must **walk** the extras (pay for a room at another hotel). Overbooking trades empty rooms against walked guests. With 1 room, 10% extra rounds down to nothing, so a hotel with 1 room cannot overbook. The hotel manager sets the limit on the admin screen; the system just stores a larger `total`.

## What it costs, and where it stops

- **Row locks.** A hot room type on a festival night is limited to about 200 bookings a second per row. For a bigger rush, add a waiting room (see [Ticket booking](/?topic=ticket-booking&read)).
- **One database.** 912 MB of inventory fits one primary with replicas for reads. If you outgrow it, shard by hotel id: one booking touches one hotel, so it stays in one shard.
- **Stale search.** Search can show a room that is gone. Never use search data to decide a sale.
- **Holds hide rooms.** A 10-minute hold on a room nobody pays for loses 10 minutes of sales. A rush with 60% abandonment shows this in the simulator.
- **Payments.** You cannot make the card network exactly-once. You make it safe to repeat (keys), and you check later (reconciliation).

## How to choose

| Question | Choose |
|---|---|
| Where does the true room count live? | A SQL database with transactions. A cache is for search only |
| How to take the last room? | One conditional `UPDATE … WHERE reserved < total`, never read-then-write |
| Pay first or hold first? | Hold first. Pay first charges guests who lose the race |
| How long to hold? | 10 minutes is a common start; shorter for flash sales, longer for complex checkouts |
| Count rooms by type or by room number? | By type unless guests choose a specific room (then a row per room and night, with a unique `(room_id, night)`) |
| Overbook? | Only with a no-show rate you measured, and a plan to pay for walked guests |
| Do I need a lock in Redis? | Not for correctness: the database row already is the lock. Redis may hold short holds for flash sales, with the database as the final check |

## ⚠️ Critical Mistakes

- **Read, then write.** Two guests read the same count. Use one conditional update.
- **Trusting search for the sale.** The cached count is stale by design. Check at booking.
- **Counting per booking, not per night.** You cannot answer "is there a room for every night" or handle back-to-back stays. Use a half-open range of nights.
- **Updating nights in random order.** Two bookings can deadlock. Always oldest night first.
- **Holds that never expire.** One abandoned checkout hides a room forever. Run the expiry worker and keep the guard `hold_expires_at > now()` on confirm.
- **No idempotency key.** A retry takes a second room and charges twice.
- **Treating a payment timeout as failure.** The card may have been charged. Keep `PAYMENT_PENDING` and reconcile.
- **A replica taking writes while the primary still lives.** Two primaries can each sell the last room. Fail over with a single writer.
- **Overbooking with a guess.** Measure the no-show rate first.

## Interview Q&As

**Q: Design a ticket or hotel reservation system** ([Meta, PracHub](https://prachub.com/interview-questions/design-a-ticket-or-hotel-reservation-system))

A: As reported, it asks about concurrency control, inventory consistency, temporary hold and expiry rules, and scalability when many people want the same item. Start with the two workloads (search and booking). Then the inventory table per room type and night, the single conditional update, a `HELD` reservation with an expiry, and a worker that frees expired holds. Say this in the interview: "The database decides who gets the last room, with one statement, not the app."

**Q: Design a hotel search and reservation system** ([Rippling, PracHub](https://prachub.com/interview-questions/design-a-hotel-search-and-reservation-system))

A: As reported, it asks how to reserve without overselling, how holds and the payment boundary work, and what happens when concurrent requests go for the final room. Answer with the 50 guests and 10 rooms example: a plain read-then-write books 25 rooms, a conditional update books exactly 10. Put the payment after the hold, call the provider with an idempotency key, and confirm only a live hold. For the final room: one row, one winner, the rest see "sold out".

**Q: Design a low-latency, large-scale hotel booking system** ([TikTok, PracHub](https://prachub.com/interview-questions/design-low-latency-large-scale-hotel-booking-system))

A: As reported, the same room-night must never be booked twice, while search stays fast. Split search from booking: search reads a cached index (4k requests a second at peak, a few hundred milliseconds), booking writes to one SQL database (about 40 bookings a second at peak, only 912 MB of inventory). Low latency comes from the search copy and from keeping each booking inside one hotel's rows, not from skipping the atomic update.

**Q: Why not just lock the room in Redis?**

A: Redis can hold short locks, but then you have two places that claim to know the truth, and a lock that expires or a Redis failover can let two guests in. The inventory row in the SQL database already is a lock, and it is part of the same transaction as the reservation. Use Redis for search or flash-sale queues, and let the database make the final decision.

**Q: What breaks at 10× the load?**

A: Search first: add replicas of the Search Index, shard it by city. Bookings are 40 a second at peak, 400 at 10×, and that is still small for one SQL primary spread over thousands of rows. The failure is a hot row: 10× guests on one festival weekend, where one row serves about 200 bookings a second. Add a waiting room and queue bookings per hotel.

**Q: What if the payment times out?**

A: Do not guess. Keep the reservation `PAYMENT_PENDING` with its hold, tell the guest "we are confirming", and let the reconciliation job ask the provider about that payment id. If it was charged, confirm; if not, release the hold. Because every charge carries the reservation id as an idempotency key, asking again or charging again cannot take the money twice.

**Q: How would you test it?**

A: Fire 500 parallel requests at 1 room and assert exactly 1 booking. Repeat each request with the same key and assert the same reservation id. Kill the worker, wait past the hold time, and assert `reserved` returns to its old value. Replay the payment webhook twice and assert one confirmation. Run the nightly check that `reserved` equals the number of live reservations on every night.

I found no first-hand reports for companies other than those linked above; the other questions here are the usual follow-ups, with no company named.

## Related topics

- [Ticket booking system](/?topic=ticket-booking&read): the same last-seat race, with a waiting room and seat holds in Redis.
- [Payment system](/?topic=payment-system&read): the card side in full: ledger, provider and webhooks.
- [Idempotent payments](/?topic=payment-idempotency&read): how an idempotency key makes a repeated charge safe.
- [Locking](/?topic=locking&read): row locks, deadlocks and the conditional update in more depth.
- [Proximity service](/?topic=proximity-service&read): finding hotels near a point on the map.
- [Saga and outbox](/?topic=saga-outbox&read): keeping the reservation, payment and email steps in line without one big transaction.

## Sources

- PostgreSQL documentation, "Explicit Locking" and "INSERT … ON CONFLICT" (row locks, `FOR UPDATE SKIP LOCKED`, unique-index conflict handling), version 16.
- Stripe documentation, "Idempotent requests" (the idempotency-key pattern for payments).
- Reported questions: [Meta, ticket or hotel reservation system](https://prachub.com/interview-questions/design-a-ticket-or-hotel-reservation-system), [Rippling, hotel search and reservation system](https://prachub.com/interview-questions/design-a-hotel-search-and-reservation-system), [TikTok, low-latency hotel booking system](https://prachub.com/interview-questions/design-low-latency-large-scale-hotel-booking-system).
- The simulator in this topic: a rush of 2 to 500 guests on 1 to 40 rooms, each request replayed in order, with stated assumptions for app concurrency (25), lock time (5 ms), retry rate (1 in 10), hold time (10 minutes) and no-show rate (10%).
- Written from scratch; no text or diagrams were copied from other sources.

## Why This Matters

Anything that sells a limited thing, such as rooms, seats, flights or the last item in stock, has this problem. The idea that carries over is small: let the database make the decision with one conditional update, keep the thing on a timed hold while money moves, make every retry safe with a key, and assume the payment answer can be lost. Knowing why search is allowed to be wrong and booking is not lets you design a site that is fast and also never sells the same room twice.
