# Payment System (Checkout, PSP and Ledger)

> 💡 **TL;DR**: A **payment system** lets an online shop take a card payment without losing money or charging twice. The shop does not talk to banks itself. It uses a **payment service provider (PSP)**, a company such as Stripe or Razorpay that charges cards for you. The PSP shows a **hosted payment page** where the customer types the card, so the card number never reaches the shop's servers. The PSP tells the shop the result with a signed **webhook** (a message the PSP sends to a web address of ours), which can arrive late, twice or never. So the shop saves each payment as a row with a **status** that only moves forward, drops repeated webhooks by id, also asks the PSP directly, writes every movement of money into a **double-entry ledger** (every entry has equal debits and credits), and **reconciles** every day: it compares its books with the PSP's settlement report.

## At a glance

| Question | Answer |
|---|---|
| Who charges the card | The payment service provider (PSP), through the card network and the customer's bank |
| Where the card number goes | Into the PSP's hosted page, never into our servers |
| One payment | A row with a status: `CREATED`, `PENDING`, `SUCCEEDED` or `FAILED` (`REFUNDED` later) |
| No double charge | An idempotency key on every attempt, and a unique index on it |
| Learning the result | A signed webhook, plus a status call to the PSP as a backup |
| Webhook repeats | Drop them by event id; change status only with a guarded update |
| Where the money record lives | A double-entry ledger of whole minor units (paise, cents) |
| Final safety net | A daily reconciliation against the PSP's settlement file |
| Load in the example | 10 million payments a day: about 116 a second, about 1,157 at peak |
| Ledger size in the example | 5 lines a payment: 50 million rows, about 5 GB, a day |

## What a payment system is, and why you need one

When you pay for something online, three parties take part:

- The **merchant** is the shop that wants the money.
- The **customer's bank** (the **issuer**) holds the customer's money and says yes or no.
- The **card network** (Visa, Mastercard, RuPay) is the road between the shop's side and the bank's side.

A shop could connect to all of them. That needs bank contracts, a certificate of security, and following **PCI DSS** (Payment Card Industry Data Security Standard), a long rulebook for anyone who handles card numbers. Almost no shop does this. It uses a **payment service provider (PSP)** instead. The PSP has the contracts and the connections. It charges the card and pays the shop later, and it keeps a small fee.

Without a payment system around the PSP, simple things go wrong:

- The customer taps Pay twice and is charged twice.
- The bank approves, but our server crashes before it records that, so the customer paid and the order is not paid.
- A fake message tells the shop "payment succeeded" and the shop ships goods for free.
- The shop's records and the money that arrived disagree, and nobody can say why.

The design below answers each of these.

## Follow one payment all the way through

A customer pays ₹499.00 for an order. The numbers below are the ones the simulator shows.

| Step | What happens | What is saved |
|---|---|---|
| 1 | The customer taps Pay. The Order Service asks the Payment Service to start a payment. | `payments` row: amount 49900 paise, status `CREATED`, key `ord_7421-attempt-1` |
| 2 | The Payment Service asks the PSP for a checkout session and gets back a page address. | Status becomes `PENDING` |
| 3 | The customer types the card on the PSP's hosted page. The PSP asks the bank. | Nothing on our side. The bank puts a hold on ₹499.00 |
| 4 | The PSP sends a signed webhook, `payment.succeeded`. | Event id stored, so a repeat is ignored |
| 5 | The Payment Service moves the payment from `PENDING` to `SUCCEEDED` and writes an outbox message in the same transaction. | Status `SUCCEEDED`, one outbox row |
| 6 | The Event Queue delivers the message. The Order Service marks the order paid. | Order status `PAID` |
| 7 | The Ledger Service posts the charge: debit `psp_receivable` 49900, credit `sales_revenue` 49900. | Two ledger lines, difference 0 |
| 8 | Two days later the PSP pays out. Its fee is 2% of 49900 = 998 paise (₹9.98), so it pays 48902 paise (₹489.02). | Debit bank 48902, debit fees 998, credit `psp_receivable` 49900 |

The amount is stored as `49900` paise, not `499.00`. A **minor unit** is the smallest piece of a currency: a paisa is 1/100 of a rupee and a cent is 1/100 of a dollar. Whole numbers add exactly. Floating point numbers do not: in JavaScript `0.1 + 0.2` is `0.30000000000000004`.

## How it works underneath

### The hosted payment page

The PSP serves the card form, either as a page of its own or as a frame inside ours. The customer types the card number, the expiry date and the **CVV** (the 3 digits on the back) into the PSP's page. Our servers only get back a **payment reference**. Because we never hold card numbers, a break-in at our servers cannot leak them, and PCI DSS asks much less of us.

### Authorisation, capture and settlement

Three different moments are easy to mix up:

| Word | Meaning |
|---|---|
| **Authorisation** | The bank approves the charge and puts a **hold** on the customer's available balance. No money has moved yet. |
| **Capture** | We tell the PSP to take the held money. Many shops capture at once. Hotels and shops that ship later capture when they ship. |
| **Settlement** | The PSP pays us, in bulk, usually a day or two later ("T+2" means two days after the transaction), after taking its fee. |

The ledger follows these moments. We record the charge when it succeeds and the payout when the PSP settles.

### The payment state machine

A **state machine** is a list of states and the only moves allowed between them.

| From | To | When |
|---|---|---|
| `CREATED` | `PENDING` | The PSP has given us a checkout session |
| `PENDING` | `SUCCEEDED` | The result says the card was charged |
| `PENDING` | `FAILED` | The bank declined, or the customer gave up |
| `SUCCEEDED` | `REFUNDED` | We gave the money back |

A **guarded update** applies a move only if the row is still in the expected state: `UPDATE payments SET status = 'SUCCEEDED' WHERE id = $1 AND status = 'PENDING'`. The database reports how many rows changed. If it is 0, the move already happened (or is not allowed) and we do nothing. This one line makes repeated and out-of-order messages harmless.

### Webhooks: late, twice or never

A **webhook** is the PSP calling a web address of ours when something happens. Its problems come from how it works:

- **Late.** Our server may be down. The PSP retries for hours or days.
- **Twice.** The PSP does not know whether we got it, so it sends it again. Duplicates are normal.
- **Never.** Rare, but a long outage or a mistake in settings can lose it.
- **Fake.** Anyone can send a request to a public address.

So the **Webhook Receiver** does four things:

1. **Check the signature.** The PSP signs the message with a secret only it and we know, using an **HMAC** (hash-based message authentication code: a short code made from the message and the secret, which nobody without the secret can forge). We compute the code ourselves and compare. A mismatch is rejected. Compare in constant time (`timingSafeEqual`), so an attacker cannot guess the code one letter at a time.
2. **Check the time.** The signature includes a timestamp. We reject messages older than 5 minutes, so a recorded message cannot be sent again later. Stripe's documentation uses 5 minutes as its default.
3. **Drop repeats.** Every event has a unique id. We insert it into `processed_events`; if the id is already there, we return 200 and do nothing.
4. **Answer fast.** Return 200 as soon as the event is saved, and do slow work later. A slow answer makes the PSP think it failed and send it again.

For "never", the Payment Service also **asks the PSP**: when the customer returns to our site, and from a sweeper that checks every `PENDING` payment older than a few minutes. Webhook and status call both end in the same guarded update, so it does not matter which one wins.

### The outbox: saving a change and its message together

After `SUCCEEDED` we must tell two other services. If we update the database and then send to the queue, a crash between the two loses the message. If we send first, we may announce a change that never saved. The **outbox pattern** avoids both: in the same transaction as the status change, write the message into an `outbox` table. A small relay reads that table and puts the messages on the **Event Queue**. Delivery is **at least once**, so a listener may see a message twice. Both listeners are built to cope: the Order Service uses a guarded update, and the ledger has a unique key.

### The double-entry ledger

A **ledger** is the book of every movement of money. In **double-entry** bookkeeping, every entry has at least two lines: a **debit** on one account and a **credit** on another, for the same total. Money is never created or lost, only moved. You can add up all debits and all credits and they must match. If they do not, something is wrong, and you know straight away.

For our ₹499.00 payment, in paise:

| Entry | Account | Debit | Credit |
|---|---|---|---|
| Charge | `psp_receivable` (the PSP owes us) | 49900 | |
| Charge | `sales_revenue` (what we earned) | | 49900 |
| Settlement | `bank_account` (money in our bank) | 48902 | |
| Settlement | `psp_fees` (what the PSP kept) | 998 | |
| Settlement | `psp_receivable` | | 49900 |

After the settlement, `psp_receivable` is 49900 − 49900 = 0 for this payment: the PSP owes us nothing more. Check: 48902 + 998 = 49900.

Two rules keep the ledger honest. It is **append only**: lines are never edited or deleted. A mistake is fixed by a new entry that reverses it. And an entry has a unique key (payment id plus entry type), so posting it twice is refused by the database.

### Reconciliation

**Reconciliation** means comparing two independent records of the same thing. Every day the PSP gives us a **settlement file**: a list of every charge, fee and payout. The Reconciliation Job matches each line with our payments and ledger and lists differences:

| Difference | Likely cause | Action |
|---|---|---|
| In the PSP file, missing in ours | Webhook lost and the status call also failed | Create the payment and ledger entry |
| Ours says `SUCCEEDED`, the PSP file has nothing | We believed a bad message, or the PSP reversed it | Investigate, then reverse our entry |
| Amounts differ | Currency rounding or a partial refund | Post a correcting entry |
| PSP fee differs from the fee we expected | A pricing change | Update the fee rule |

Reconciliation is slow but trusted. It does not replace the live flow. It catches whatever the live flow missed.

## What it costs and where it stops

- **Fees.** A PSP keeps a part of each payment. A common price is 2% in India, or 2.9% plus 30 cents in the US. Check the current price list of your PSP before you quote a number.
- **Time.** The customer's bank can take seconds, and 3-D Secure (the extra step where the customer approves in their banking app) adds more. Settlement takes days.
- **Control.** A hosted page limits how much you can change the look of checkout, and the PSP's outage is your outage. Large merchants add a second PSP and send payments to whichever one works.
- **Chargebacks.** A customer can ask their bank to take a payment back. The merchant must send proof. The ledger needs a way to record it.
- **Not covered here.** Fraud scoring, payouts to many sellers, tax, and subscriptions (a payment on a schedule) build on this core.

## How to choose

- **A small shop, one country?** A PSP's hosted checkout, a payments table and webhooks. Add the ledger when finance asks for a clean audit trail.
- **A marketplace paying many sellers?** A ledger is required from day one, plus the PSP's marketplace features.
- **Many countries?** Several PSPs, one ledger, and money stored with a currency code.
- **Subscriptions?** Add a scheduler that creates payments, with retries and a limit on retry attempts.
- **Heavy fraud risk?** Put a fraud check between "start payment" and "ask the PSP", and keep the decision in the payment row.

## ⚠️ Critical Mistakes

- **Believing the browser.** The customer's page can be told to show "paid". Only a verified webhook, or a status call to the PSP, can say a payment succeeded.
- **Skipping the signature check.** Anyone can post a fake `payment.succeeded` and get goods for free.
- **Creating the payment only after the PSP answers.** If our server crashes at that point, the charge has no record to match.
- **Retrying a timeout with a new payment.** The first one may have worked. Retry with the same idempotency key, or ask for the status.
- **Assuming a webhook comes once or in order.** Dedupe by event id and use guarded updates.
- **Money as floating point.** Use whole minor units and a currency code.
- **A "balance" column instead of a ledger.** It can be changed silently and cannot explain itself.
- **Editing ledger lines to fix a mistake.** Add a reversing entry, so history stays true.
- **Never reconciling.** Small leaks (a lost webhook, a wrong fee) pile up for months, unseen.

## Interview Q&As

**Q: The PSP charged the card, but our server crashed before saving the result. How does the order still become paid?**

A: The payment row was written first and sits in `PENDING`. The PSP retries the webhook until we answer, and a sweeper also asks the PSP about old `PENDING` payments. Either path runs the same guarded update to `SUCCEEDED`. The daily reconciliation catches it if both fail.

**Q: How do you stop a double charge when the customer taps Pay twice?**

A: Each attempt has an idempotency key (such as the order id plus an attempt number) with a unique index. The second request finds the existing row and returns it. We also send the key to the PSP, which returns the first result for a repeated key.

**Q: Why must a webhook handler be idempotent, and how do you know it is real?**

A: The PSP sends repeats when it is unsure we got one, so handling it twice must equal handling it once: store the event id, and use a guarded update. To know it is real, compute the HMAC signature with the shared secret, compare in constant time, and reject old timestamps.

**Q: Why a double-entry ledger instead of a balance column?**

A: A balance can be overwritten and hides how it got there. Ledger lines show every movement, never change, and always sum to zero (debits minus credits). For ₹499.00 with a 2% fee: debit receivable 49900, credit sales 49900 at the charge; at settlement debit bank 48902, debit fees 998, credit receivable 49900.

**Q: How would you add refunds?**

A: A refund is a new object linked to the payment, with its own idempotency key and status. We ask the PSP to refund, wait for its webhook, move the payment to `REFUNDED` (or keep a partial-refund amount), and post a reversing ledger entry: debit sales revenue, credit `psp_receivable`. Never edit the original lines.

**Q: What does reconciliation check, and what do you do with a mismatch?**

A: It compares the PSP's settlement file with our payments and ledger, line by line, and lists missing, extra and different-amount rows. Each is fixed with a correcting entry and a note on why. If the same cause repeats, fix the live flow, not just the books.

## Related topics

- [Idempotent Payments](/?topic=payment-idempotency&read): idempotency keys in depth.
- [Retries: Backoff and Jitter](/?topic=retry-backoff&read): how to retry a PSP call safely.
- [Message Queue](/?topic=message-queue&read): at-least-once delivery and acknowledgements.
- [Locking](/?topic=locking&read): guarded updates and row locks.
- [Database Sharding](/?topic=database-sharding&read): splitting payments and the ledger when one database is not enough.
- [Notification System](/?topic=notification-system&read): telling the customer the result.

## Sources

- Stripe: [Receive events in your webhook endpoint](https://docs.stripe.com/webhooks) (signatures and the 5-minute tolerance)
- Stripe: [Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- Stripe: [Pricing](https://stripe.com/pricing) (check the current fee for your country)
- PCI Security Standards Council: [PCI DSS](https://www.pcisecuritystandards.org/standards/)
- Martin Fowler: [Accounting patterns](https://martinfowler.com/eaaDev/AccountingNarrative.html) (why entries are never edited)
- Microservices.io: [Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html)

## Why This Matters

Payments are the part of a system where a bug costs real money and customer trust. "Design a payment system" tests whether you can keep one rule true when networks fail: one charge, one result, books that match. The same tools (idempotency keys, guarded state changes, signed and repeated messages, the outbox, an append-only ledger, reconciliation) appear in orders, wallets, ticketing and every system that moves value.
