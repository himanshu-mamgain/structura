# Online Auction (eBay-style Bidding)

> 💡 **TL;DR**: An **online auction** lets many people bid on one item until a deadline, and the highest bid wins. The hard part is not speed. It is being exactly right when hundreds of bids arrive in the last seconds: the price may only go up, each bid has one clear place in line, and exactly one person wins. The fix is to give each auction **one writer** (one program that alone accepts bids for it, so bids become a simple line), to end the auction by the **server's clock** (never a phone's clock), and to push price updates to watchers in small batches. Without it, a lower bid can overwrite a higher one and the wrong person wins.

## At a glance

| | Read, then write (no check at write time) | Versioned row (optimistic lock) | One writer per auction |
|---|---|---|---|
| Can the price go down? | Yes | No | No |
| Can the wrong winner be shown? | Yes | Yes, if the top bid gives up after 3 tries | No |
| Collisions on a hot auction | Not noticed, so silently wrong | Many: retries and "busy" errors | None: bids wait in a line |
| Result in the simulator (1,200 bids, fixed end) | 962 bids accepted, 132 of them lowered the price | 1,490 lost writes, 1,254 retries, 236 bidders gave up; ended at $4,245 instead of $4,270 | 601 accepted, 551 too low, 48 too late; ended at $4,270 |
| Cost | Nothing, and it is the bug to avoid | One extra column; bidders see errors | A router, and a way to move an auction if its owner dies |

## What an online auction is, and what goes wrong

A seller lists a rare guitar at $100 with a minimum step of $5 (each new bid must be at least $5 higher) and an end time. Bidders raise the price. At the end time the highest bidder wins and pays. The problem is what happens near the end. Many bidders wait until the last seconds to bid, so that nobody can answer them. This is called **sniping**. In the simulator's hot auction, 841 of 1,200 bids (70%) come in the last 5 seconds: about 168 bids a second on one item.

Three things break in a simple build:
- **A lower bid overwrites a higher one.** Two bids arrive together, both pass the check, and the one that is written last wins, even if it is lower.
- **The clock is wrong.** If the phone decides whether a bid is on time, the same bid is on time for one person and late for another. Phone clocks can be seconds off.
- **Two winners, or none.** The end, the winner and the charge can each be done twice, or not at all, if two servers both act.

The design has to answer: who decides the order of bids, who decides the end, and how do thousands of watchers see the price without overloading anything.

## Why "read the top bid, then write" breaks

The first version most people write:

1. Read the top bid: `SELECT high_amount FROM auctions WHERE id = 88`.
2. If the new bid is higher, write it: `UPDATE auctions SET high_amount = … WHERE id = 88`.

Between step 1 and step 2, other bids run too. Here are two bidders, A and B, when the top bid is $2,080. The code takes 20 ms between its read and its write (it checks the user and the payment method).

| Time | What happens | Top bid the database holds |
|---|---|---|
| 0 ms | A reads $2,080 and bids $2,100: allowed | $2,080 |
| 6 ms | B reads $2,080 and bids $2,090: allowed (A has not written yet) | $2,080 |
| 20 ms | A writes $2,100 | $2,100 |
| 26 ms | B writes $2,090 | $2,090 |

The price went **down** from $2,100 to $2,090, and A, who bid more, has lost without knowing it. This is a **lost update**: B's write replaced A's without looking at it.

The simulator replays 1,200 bids this way: 962 bids pass the check and 132 of them lower the price. Watchers see the price fall. In the default run the last write happens to be the top bid, so the end price is right, but that is luck: a different order of the last two writes gives the wrong winner.

## Fix 1: a versioned row (optimistic locking)

**Optimistic locking** means: do not lock anything; read a **version** number with the data, and write only if the version has not changed. If it has, someone else was first, so read again and retry.

```sql
UPDATE auctions
   SET high_amount = 2100, high_bidder_id = 17, last_seq = last_seq + 1, version = version + 1
 WHERE id = 88 AND version = 41 AND status = 'open' AND 2100 >= high_amount + min_increment;
```

The statement says: "change the row only if it is still at version 41, still open, and my bid is at least one step above the top bid." If the database reports 1 row changed, the bid is accepted. If it reports 0 rows, somebody wrote first; the bidder reads the new top bid and tries again, or gives up if the new top bid is higher.

This is correct: the price never goes down. The cost shows up when many bidders hit one row. Each try takes about 20 ms, so at 168 bids a second about 168 × 0.02 ≈ 3.4 bids are in flight at once, and most of them collide. In the simulator, with at most 3 tries per bid: 1,490 writes lose the race, 1,254 bidders retry, and 236 give up and see "busy, try again". One of those 236 was the top bid, so the fixed-end auction ends at $4,245 instead of $4,270. The design is right about the price, but not fair about who gets through.

## Fix 2: one writer per auction

The better answer is to make collisions impossible. **One writer per auction** means every bid for an auction goes to the same program, the **Auction Owner**, which alone accepts or refuses them, one at a time.

How bids find the owner: the **Bid Router** hashes the auction id and picks an owner, for example `88 mod 8 = 0`, so auction 88 always goes to owner 0 of 8. (Real systems use consistent hashing so that adding an owner moves few auctions; see [consistent hashing](/?topic=consistent-hashing&read).)

The owner keeps the top bid in memory, so one check takes about 0.2 ms (one comparison and one log write). That is 1000 ms ÷ 0.2 ms = **5,000 bids a second** for one auction. The hot auction needs 168, about 3% of that. In the simulator, the longest wait in the line is 0.8 ms.

For each bid the owner does:

1. If this idempotency key was seen, return the saved answer (see below).
2. If the server's clock is past the end time, refuse: `closed`.
3. If the amount is below the top bid plus the step, refuse: `too low`.
4. Otherwise accept: set the top bid, add 1 to the auction's sequence number, and append the bid to the Bid Log.

The **sequence number** is a counter that belongs to this auction and only goes up: 5021, 5022, 5023. It is the order of bids. The owner's own counter is used, never the time on the bidder's phone, because two phones can disagree by seconds.

**Why not a distributed lock on every bid?** A distributed lock (a shared "only one at a time" flag kept on a separate server, see [locking](/?topic=locking&read)) adds a network call to every bid and needs a timeout in case the holder dies. A single owner is a lock that is never released, with no extra call.

| Step in the line | Bid | Bidder | Owner's answer |
|---|---|---|---|
| seq 5021 | $2,080 | 31 | accepted |
| seq 5022 | $2,100 | 17 | accepted |
| (no seq) | $2,090 | 44 | refused: must be at least $2,105 |

The $2,090 bid arrives after $2,100 and is refused with the current top bid, so bidder 44 can try $2,105.

## Following one bid all the way

Meet Priya. She bids $2,100 on auction 88 at the server time 59.62 seconds (the auction ends at 60.00 s).

| Time | What happens | Where |
|---|---|---|
| 59.62 s | She taps Bid. The app sends `POST /auctions/88/bids` with amount 2100 and an idempotency key `k-7f3a` | Auction API |
| 59.62 s | The API checks she is signed in and has a card on file | Auction API |
| 59.62 s | The router hashes 88 and sends the bid to owner 0 | Bid Router |
| 59.62 s | The owner checks: not closed, 2100 ≥ 2080 + 5. Accepted as seq 5022 | Auction Owner |
| 59.62 s | It appends seq 5022 to the log, then answers Priya "accepted" | Bid Log |
| 59.62 s | It is inside the last 10 seconds, so the end moves to 69.62 s | Close Timer |
| 59.62 s to 59.87 s | The newest price goes to the 20k watchers in the next 250 ms batch | Update Gateway |
| later | A consumer saves the bid and the top bid into the database | Auction DB |

The key point: the answer "accepted" is sent only after the bid is in the log. If the owner crashes right after, the bid is not lost.

## Ending the auction: the server's clock, and soft close

**Use the server's clock.** The owner compares each bid with its own clock (kept in step with the other servers by network time protocol (NTP), which keeps computer clocks in sync to within milliseconds). The bid has no time of its own that counts. If the time of the bidder's phone counted, a phone set 10 seconds slow could bid "on time" after the bell.

**A fixed end** is simple, but it rewards sniping. In the simulator, 841 bids come in the last 5 seconds, and 48 more arrive after the bell from slow connections and are refused. Whoever sends the last accepted bid wins, and nobody can answer it.

**A soft close** (also called an "extending" or "anti-sniping" close) fixes this: a bid in the last 10 seconds moves the end to 10 seconds after that bid. The auction keeps going while people keep bidding. In the simulator the end moves 476 times, from 60.00 s to 73.85 s, and the 48 slow bids are counted: the winner becomes bidder 55 at $4,465 instead of bidder 12 at $4,270. That is $195 more for the seller, and the bidders had a chance to answer.

The extension must happen **in the same step** as accepting the bid, inside the owner. If a separate job moved the end later, a bid could be accepted after the Close Timer had already fired.

The cost: an auction no longer has an exact end time. Show "ends in about 10 seconds" and a countdown that the server corrects. Many sites cap the number of extensions so an auction cannot go on for hours.

## Proxy bidding: pay the second-highest price plus one step

In **proxy bidding** (also called automatic bidding), the bidder does not type a bid. They type a **maximum**: the most they would pay. The system then bids for them only as much as needed to stay in front, in steps of $5.

The rule: the top bidder pays the **second-highest maximum plus one step**, and never more than their own maximum.

Example with three bidders and a step of $5:

| Bidder | Maximum typed |
|---|---|
| Asha | $3,000 |
| Ben | $2,700 |
| Chen | $2,100 |

Asha leads. She pays min($3,000, $2,700 + $5) = **$2,705**, not $3,000. Her code is in the snippets (`proxyPrice([3000, 2700, 2100], 5)` gives 2705).

Compare with **plain bids**, where the winner pays what they typed. A bidder who types $3,000 to "win for sure" pays $3,000, even if the next bidder stopped at $2,700. In the simulator's data the gap is small ($4,465 typed against $4,460 under proxy rules), because the bidders raise each other in $5 to $10 steps; the gap is large whenever one bidder types a big round number.

Proxy bidding needs a stored secret maximum for each bidder and a small rule in the owner: when a new maximum arrives, recompute the price from the two highest maximums. It also means bidders stop refreshing the page to raise by $5.

## Idempotency: a retried tap is not a second bid

A phone on a bad network taps Bid, gets no answer, and taps again. Without care that is two bids. The app sends an **idempotency key** (a random id made once per tap, such as `k-7f3a`) with every bid. The owner remembers the keys it has seen and returns the same answer for a repeated key. The bids table has `UNIQUE (auction_id, idempotency_key)` as the safety net. Doing it twice has the same effect as doing it once; see [idempotent payments](/?topic=payment-idempotency&read).

## Live updates: watchers are many, bidders are few

A hot auction has 20k watchers (our example number) but only a few hundred bidders. If each accepted bid were pushed to every watcher, the simulator's 626 accepted bids × 20,000 watchers = **12.52 million** messages. The **Update Gateway** instead sends only the newest price at most every 250 ms. In the simulator 158 of the 250 ms windows had a bid, so 158 × 20,000 = **3.16 million** messages. At most 1000 ÷ 250 = 4 messages a second per watcher, which is 4 × 20,000 = 80k messages a second.

How the price reaches the phone: a **WebSocket** (one connection that stays open and lets either side send) or **SSE** (server-sent events: a one-way stream from the server to the browser over a normal HTTP connection). SSE is simpler for a price ticker because watchers only receive. See [scaling WebSockets](/?topic=websocket-scaling&read).

The push is a **notice, not the truth**. The page can miss one. So each push carries the sequence number, and if the page sees a gap, it re-reads the top bid from the server. A missed push is never a wrong price.

## What if the owner dies?

Every accepted bid is in the **Bid Log** (Kafka: a system that stores an ordered list of events on disk) before the bidder hears "accepted". If an owner crashes, a standby takes the auction, reads the log up to the last sequence number, and continues. Bidders who got no answer retry with the same idempotency key and get the saved answer.

The danger is **two owners at once** (for example after a network split, both believe they own auction 88). The fix is a **lease with a fencing number**: a lease is a right to own the auction for a short time, and each new lease has a bigger number. The Bid Log refuses writes that carry an old number, so the old owner cannot add a bid. See [leader election](/?topic=leader-election&read).

## After the bell

When the end time passes, the Close Timer tells the owner to stop taking bids, then writes the winner and the status `closed` into the Auction DB. This close step is **idempotent**: running it twice changes nothing the second time, so a retry after a crash is safe. Then the **Payment Service** charges the winner.

If the card fails, keep the runner-up: offer the item to the second-highest bidder at their own bid for a limited time. Tell the seller and the losing bidders through the Notification Service. If the item has a **reserve price** (a hidden minimum the seller will accept) and the top bid is below it, the auction closes with no winner.

## Where it stops, and what it costs

- One hot auction lives on one owner: about 5k bids a second is the limit, far above a real auction's hundreds, but a live event with a million bidders per item would need a different design.
- Running owners, a router and a log is more to operate than a single database row. For a small site with a few bids a minute, the versioned-row statement is enough.
- Soft close means no exact end time; proxy bidding means storing secrets. Both need clear rules shown to the user.
- Shill bidding (a seller bidding on their own item to raise the price) is not solved by any of this. Block the seller and linked accounts, and flag patterns.

## How to choose

- **A small site, a few bids a minute per item:** use the versioned-row `UPDATE … WHERE version = …`. Simple and correct.
- **Hot items with many bids in the last seconds:** one writer per auction, with a log for recovery.
- **You want fair endings:** use a soft close, and cap the extensions.
- **You want bidders to stop refreshing:** add proxy bidding.
- **You need to show the price to a big crowd:** push the newest price in 250 ms batches through WebSocket or SSE, and let the page re-read on a gap.
- **Fixed-price items or limited stock, not bidding:** see [flash sale](/?topic=flash-sale&read).

## ⚠️ Critical Mistakes

1. **Read, then write.** Checking the top bid in one step and writing in another lets a lower bid overwrite a higher one. Use one conditional statement or one owner.
2. **A distributed lock for every bid.** It adds a network call to each bid and a timeout to get wrong. One owner per auction needs neither.
3. **Trusting the phone's clock.** Decide "on time" and the order of bids on the server, with a sequence number.
4. **Moving the end in a separate job.** The extension must be in the same step as the bid, or a bid can slip in after the close.
5. **Answering "accepted" before the bid is saved.** If the owner crashes, a bidder was told they lead and is not in the log.
6. **No idempotency key.** A retried tap becomes a second bid.
7. **Pushing every bid to every watcher.** 626 bids × 20k watchers is 12.52 million messages. Batch at 250 ms.
8. **Treating the push as the truth.** Pushes can be missed. Carry a sequence number and re-read on a gap.
9. **A close that can run twice.** Charge the winner once: make the close idempotent.

## Interview Q&As

**Q: Design a Real-Time Auction Platform** ([ByteDance, PracHub](https://prachub.com/interview-questions/design-a-real-time-auction-platform))

A: The report asks for the APIs to read an auction, submit bids and subscribe to live updates, the write path for bids under heavy contention, the push mechanism, storage and consistency, idempotency, ordering, failure handling and scaling for hot auctions. Answer in that order. APIs: `GET /auctions/88`, `POST /auctions/88/bids` with an idempotency key, and a WebSocket or SSE stream for the price. Write path: the Bid Router sends all bids for one auction to one owner, which checks the server clock and the step, gives each accepted bid the next sequence number and appends it to a log before answering. Push: newest price every 250 ms with the sequence number. Numbers: 168 bids a second on a hot item against 5k a second for one owner. Say this in the interview: "One writer per auction turns a race into a line."

**Q: Design an online auction system** ([Meta, PracHub](https://prachub.com/interview-questions/design-an-online-auction-system-3))

A: Start with the rules: start price, minimum step, end time, and whether you support proxy bidding and a soft close. Then the core: the price may only go up, so accept a bid only in one atomic step, either with one owner per auction or with a versioned row. Walk through the lost update first (A bids $2,100, B bids $2,090, B's write lands last). Then data: `auctions` with `version` and `last_seq`, `bids` with `UNIQUE (auction_id, seq)` and `UNIQUE (auction_id, idempotency_key)`. Then the ending: the server clock, a soft close in the same step as the bid, an idempotent close and a payment with a runner-up fallback. The report does not list the exact follow-ups, so answer these as the likely ones.

**Q: Why not a distributed lock on every bid?**

A: A lock is an extra network call on the hottest path and it needs a timeout for when its holder dies, which creates a new race. One owner per auction is a lock that never has to be taken or released, because only that owner writes. Use a versioned row when you want no extra component.

**Q: What breaks at 10× the load?**

A: Across auctions, nothing special: add owners and the router spreads by auction id. For one auction, 10× is 1,680 bids a second against 5k a second for the owner, still fine. The watchers break first: 200k watchers × 4 pushes a second is 800k messages a second, so add gateway servers (one holds about 50k connections) and push to a cheaper channel such as a CDN-backed stream. Say that the limit is one auction's owner at about 5k bids a second.

**Q: How do you stop sniping?**

A: Use a soft close. A bid in the last 10 seconds moves the end to 10 seconds after it. In the simulator that moved the end from 60.00 s to 73.85 s and counted 48 bids a fixed end refused. Cap the extensions (for example at 30 minutes) so an auction cannot run forever.

**Q: What if the owner dies right after accepting a bid?**

A: The bid is in the log before "accepted" is sent, so a standby replays the log and continues at the next sequence number. The bidder who got no answer retries with the same idempotency key and receives the saved answer. Fence the old owner with a lease number so it cannot write late.

**Q: How would you test it?**

A: Replay a burst: 1,200 bids from 60 bidders with 70% in the last 5 seconds. Check that the price never goes down, that the sequence numbers have no gaps, that the winner equals the highest accepted bid, and that the end moved only by the soft-close rule. Repeat with the owner killed in the middle and with every bid sent twice.

## Related topics

- [Flash sale](/?topic=flash-sale&read): selling a fixed stock to a crowd with an atomic counter.
- [Ticket booking](/?topic=ticket-booking&read): timed holds and never selling a seat twice.
- [Locking](/?topic=locking&read): optimistic and pessimistic locks, and why a distributed lock is costly.
- [Scaling WebSockets](/?topic=websocket-scaling&read): holding many open connections and pushing to them.
- [Leader election](/?topic=leader-election&read): leases and fencing when an owner dies.
- [Idempotent payments](/?topic=payment-idempotency&read): making a retried request safe.

## Sources

- PostgreSQL documentation, "Transaction Isolation: Read Committed" (a blocked UPDATE re-checks its WHERE on the new row): https://www.postgresql.org/docs/current/transaction-iso.html
- Apache Kafka documentation (ordered, durable logs): https://kafka.apache.org/documentation/
- MDN, "Server-sent events" and "WebSockets API": https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events and https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API
- Reported questions: [PracHub, Design a Real-Time Auction Platform](https://prachub.com/interview-questions/design-a-real-time-auction-platform) and [PracHub, Design an online auction system](https://prachub.com/interview-questions/design-an-online-auction-system-3).
- The simulator in this topic: 1,200 generated bids from 60 bidders on one item, one fixed seed, measured in the browser.

## Why This Matters

An auction is a small problem with no room for error: money changes hands, and every bidder watches the same number. The same ideas appear in ad bidding, ticket drops, limited-edition sales and any place where many people compete for one thing. If you can explain why "read, then write" lets a lower bid win, and why one writer per item turns a race into a line, you can reason about most questions on ordering and correctness.
