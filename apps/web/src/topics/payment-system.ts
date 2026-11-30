import type { Trace } from '@structura/shared'
import { defaultTrace, json, stableHash, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// An online payment system: the shop never touches card numbers, a payment provider
// (PSP) talks to the card network and bank, and the shop keeps its own books in a
// double-entry ledger. The hard parts are results that arrive late, twice or never,
// so the simulator works out the money (fee, net, ledger lines) from the input and
// plays each delivery case.

const CUSTOMER = 'Customer (Browser or App)'
const ORDERS = 'Order Service'
const PAYMENTS = 'Payment Service'
const PAYDB = 'Payment DB (Postgres)'
const HOSTED = 'Hosted Payment Page (PSP)'
const PSP = 'Payment Provider (PSP)'
const BANK = 'Card Network and Bank'
const HOOK = 'Webhook Receiver'
const QUEUE = 'Event Queue'
const LEDGER = 'Ledger Service'
const LEDGERDB = 'Ledger DB (double-entry)'
const RECON = 'Reconciliation Job'

// Amounts are whole minor units (paise, cents): money is never a float.
const AMOUNTS: Record<string, { minor: number; currency: 'INR' | 'USD'; symbol: string }> = {
  '₹499.00 (one order)': { minor: 49900, currency: 'INR', symbol: '₹' },
  '₹2,499.00 (one order)': { minor: 249900, currency: 'INR', symbol: '₹' },
  '$89.99 (one order)': { minor: 8999, currency: 'USD', symbol: '$' },
}

// The provider's fee: 2% in India, 2.9% + 30 cents in the US, rounded to the nearest minor unit.
const feeOf = (minor: number, currency: 'INR' | 'USD') =>
  currency === 'INR' ? Math.round(minor * 0.02) : Math.round(minor * 0.029) + 30

const money = (minor: number, symbol: string) =>
  `${symbol}${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const hex = (n: number) => n.toString(16).padStart(8, '0')

const simulator: Simulator = {
  fields: [
    { id: 'amount', label: 'The order', options: Object.keys(AMOUNTS) },
    {
      id: 'card',
      label: 'What the bank says',
      options: ['Approved', 'Approved after a 3-D Secure check', 'Declined (insufficient funds)'],
    },
    {
      id: 'result',
      label: 'How the result reaches us',
      options: ['Webhook arrives once', 'Webhook arrives twice', 'Webhook never arrives'],
    },
  ],
  defaults: { amount: '₹499.00 (one order)', card: 'Approved', result: 'Webhook arrives twice' },
  run({ amount, card, result }) {
    const a = AMOUNTS[amount] ?? AMOUNTS['₹499.00 (one order)']
    const fee = feeOf(a.minor, a.currency)
    const net = a.minor - fee
    const fmt = (m: number) => money(m, a.symbol)
    const orderId = 'ord_7421'
    const paymentId = `pay_${hex(stableHash(`${orderId}${a.minor}`)).slice(0, 8)}`
    const eventId = `evt_${hex(stableHash(`${paymentId}${card}`)).slice(0, 8)}`
    const idemKey = `${orderId}-attempt-1`
    const declined = card.startsWith('Declined')
    const threeDs = card.includes('3-D Secure')
    const input = `${amount}, ${card.toLowerCase()}, ${result.toLowerCase()}`
    const steps: Trace['steps'] = []

    // 1. Create the payment first, before any money moves.
    steps.push({
      text: `The customer taps Pay on an order of ${fmt(a.minor)}. The Order Service asks the Payment Service to start a payment. The Payment Service writes a row with status CREATED before it talks to anyone else, and uses the order id as an idempotency key, so a double tap or a retry finds the same row and never creates a second payment. The amount is stored as ${a.minor} ${a.currency === 'INR' ? 'paise' : 'cents'}, a whole number, because floating point numbers cannot hold money exactly.`,
      nodes: [CUSTOMER, ORDERS, PAYMENTS, PAYDB],
      data: `POST /payments\nIdempotency-Key: ${idemKey}\n{"orderId":"${orderId}","amount":${a.minor},"currency":"${a.currency}"}\n→ INSERT INTO payments (id, order_id, amount, currency, status)\n  VALUES ('${paymentId}', '${orderId}', ${a.minor}, '${a.currency}', 'CREATED')\n  ON CONFLICT (idempotency_key) DO NOTHING\n→ 201 {"id":"${paymentId}","status":"CREATED"}`,
    })

    // 2. Hosted page keeps card data away from us.
    steps.push({
      text: `The Payment Service asks the Payment Provider (PSP) for a checkout session, and gets back the address of a Hosted Payment Page that the PSP runs. The customer types the card number there, on the PSP's page, so the number never reaches our servers. That keeps our system out of the strictest card-security rules (PCI DSS). The session carries our payment id, so every later message can be matched to our row.`,
      nodes: [PAYMENTS, PSP, HOSTED, CUSTOMER],
      data: `POST https://psp.example/v1/checkout/sessions\n{"amount":${a.minor},"currency":"${a.currency}","reference":"${paymentId}"}\n→ {"url":"https://pay.psp.example/c/cs_${hex(stableHash(paymentId)).slice(0, 6)}"}\nUPDATE payments SET status='PENDING' WHERE id='${paymentId}' AND status='CREATED';`,
    })

    // 3. Bank decision.
    if (threeDs) {
      steps.push({
        text: `The PSP sends the charge to the Card Network and Bank. The bank wants proof that the cardholder is here, so it asks for a 3-D Secure check: the customer approves in their banking app or types a one-time code. This adds a few seconds and moves the customer away from our site for a moment. The charge goes through after the check.`,
        nodes: [HOSTED, PSP, BANK, CUSTOMER],
        data: `PSP → bank: authorize ${fmt(a.minor)}\nbank → customer: "Approve ${fmt(a.minor)} to Example Shop?" (one-time code)\ncustomer → bank: approved\nbank → PSP: authorised, code 00`,
      })
    } else if (declined) {
      steps.push({
        text: `The PSP sends the charge to the Card Network and Bank. The bank checks the balance and refuses: insufficient funds. No money moves. The Hosted Payment Page shows the customer a plain message and lets them try another card.`,
        nodes: [HOSTED, PSP, BANK],
        data: `PSP → bank: authorize ${fmt(a.minor)}\nbank → PSP: declined, code 51 (insufficient funds)\nHosted page → customer: "Your card was declined. Try another card."`,
      })
    } else {
      steps.push({
        text: `The PSP sends the charge to the Card Network and Bank, which check the card and the balance and approve it in about one second. Approval puts a hold on ${fmt(a.minor)}: the customer's available balance drops, but the money has not reached our bank yet. That arrives at settlement, in step 8.`,
        nodes: [HOSTED, PSP, BANK],
        data: `PSP → bank: authorize ${fmt(a.minor)}\nbank → PSP: authorised, code 00 (hold placed)`,
      })
    }

    // 4. Webhook delivery.
    const sig = hex(stableHash(`${eventId}secret`))
    const type = declined ? 'payment.failed' : 'payment.succeeded'
    const body = { id: eventId, type, reference: paymentId, amount: a.minor, currency: a.currency }
    const hookReq = `POST https://shop.example/webhooks/psp\nPSP-Signature: t=1795000000,v1=${sig}…  (shortened)\n${json(body)}`

    if (result === 'Webhook never arrives') {
      steps.push({
        text: `The PSP tries to call our Webhook Receiver, but our network is down for a minute and every try fails. The customer is sent back to our site, so the Payment Service does not wait: it asks the PSP directly for the payment's status. A webhook is a nice shortcut, not the only way to learn a result, so the design always has a second path.`,
        nodes: [PSP, HOOK, PAYMENTS],
        data: `PSP → POST /webhooks/psp … connection refused (retried 3 times)\ncustomer lands on /return?payment=${paymentId}\nPayment Service → GET https://psp.example/v1/payments/${paymentId}\n← {"status":"${declined ? 'failed' : 'succeeded'}","amount":${a.minor}}`,
      })
    } else {
      steps.push({
        text: `The PSP calls our Webhook Receiver with the result. The receiver first checks the signature: the PSP signs the body with a secret only the two sides know, so an attacker cannot send a fake "payment succeeded". Then it hands the event to the Payment Service. Never trust the customer's browser for the result: a browser can be told to show "paid".`,
        nodes: [PSP, HOOK, PAYMENTS],
        data: `${hookReq}\nreceiver: recompute HMAC-SHA256(secret, timestamp + "." + body) → matches ✓`,
      })
    }

    // 5. State change guarded.
    if (declined) {
      steps.push({
        text: `The Payment Service moves the payment from PENDING to FAILED with a guarded update (only if it is still PENDING). The order stays unpaid and the customer can retry. Nothing is written to the ledger, because no money moved: the books record only real movements.${result === 'Webhook arrives twice' ? ' The PSP sends the same webhook a second time; the guard finds the payment already FAILED and does nothing.' : ''}`,
        nodes: [PAYMENTS, PAYDB, ORDERS],
        data: `UPDATE payments SET status='FAILED', failure_code='51' WHERE id='${paymentId}' AND status='PENDING' → 1 row\n${result === 'Webhook arrives twice' ? `duplicate ${eventId}: INSERT INTO processed_events … ON CONFLICT DO NOTHING → 0 rows, ignored\n` : ''}ledger entries written: 0`,
      })
      steps.push({
        text: `A few days later the Reconciliation Job compares the PSP's report with our payments. This payment is FAILED on both sides, nothing was charged, nothing to fix. The customer retries with a new attempt and the same order, which gets a new idempotency key (${orderId}-attempt-2).`,
        nodes: [RECON, PAYDB],
        data: `settlement file: 0 rows for ${paymentId}\nour payments: ${paymentId} FAILED → match ✓\nretry: Idempotency-Key ${orderId}-attempt-2 → new payment row`,
      })
      return { input, steps }
    }

    const dup = result === 'Webhook arrives twice'
    steps.push({
      text: `The Payment Service records the event id and moves the payment from PENDING to SUCCEEDED, in one database transaction. The update only applies if the row is still PENDING, so a repeat cannot move it again. It also writes a "payment succeeded" message to an outbox table in the same transaction, so the change and the message are saved together or not at all.${dup ? ` The PSP sends the same webhook again two seconds later (PSPs retry when they are unsure). The unique event id ${eventId} is already stored, so the second copy is dropped. One payment, one result.` : ''}${result === 'Webhook never arrives' ? ' The status poll gives the same result as a webhook would, and it goes through the same guarded update.' : ''}`,
      nodes: [PAYMENTS, PAYDB],
      data: `BEGIN;\nINSERT INTO processed_events (event_id) VALUES ('${eventId}') ON CONFLICT DO NOTHING;  -- 1 row\nUPDATE payments SET status='SUCCEEDED' WHERE id='${paymentId}' AND status='PENDING';  -- 1 row\nINSERT INTO outbox (topic, payload) VALUES ('payments', '{"paymentId":"${paymentId}","status":"SUCCEEDED"}');\nCOMMIT;${dup ? `\n\nsecond copy of ${eventId}: INSERT … ON CONFLICT DO NOTHING → 0 rows → return 200, do nothing` : ''}`,
    })

    // 6. Event queue → ledger.
    steps.push({
      text: `A relay reads the outbox and puts the message on the Event Queue. Two services listen: the Order Service marks the order paid, and the Ledger Service writes the books. The queue delivers at least once, so both listeners must cope with repeats. The ledger does it with a unique key on (payment id, entry type).`,
      nodes: [PAYDB, QUEUE, ORDERS, LEDGER],
      data: `outbox → Event Queue: {"paymentId":"${paymentId}","status":"SUCCEEDED"}\nOrder Service: UPDATE orders SET status='PAID' WHERE id='${orderId}' AND status='AWAITING_PAYMENT'\nLedger Service: post entry (${paymentId}, 'charge')`,
    })

    // 7. Ledger.
    steps.push({
      text: `The Ledger Service writes a double-entry record: two lines for the same amount, one debit and one credit, in a single transaction. Money is never created or lost, only moved between accounts. Debit means the PSP now owes us ${fmt(a.minor)} (an asset). Credit means we earned ${fmt(a.minor)} in sales. Debits ${fmt(a.minor)} equal credits ${fmt(a.minor)}, so the entry balances. The lines are never edited: a mistake is fixed with a new, opposite entry.`,
      nodes: [LEDGER, LEDGERDB],
      data: `entry ${paymentId}/charge  (unique)\n  DEBIT   psp_receivable      ${a.minor.toString().padStart(8)}  = ${fmt(a.minor)}\n  CREDIT  sales_revenue       ${a.minor.toString().padStart(8)}  = ${fmt(a.minor)}\nsum(debit) − sum(credit) = ${a.minor} − ${a.minor} = 0 ✓`,
    })

    // 8. Settlement & reconciliation.
    const lateNote =
      result === 'Webhook never arrives'
        ? ` This is also the safety net for lost webhooks: if the status poll had failed too, this report would still show the charge, and the job would create the missing ledger entry.`
        : ''
    steps.push({
      text: `Two days later the PSP pays out in bulk and sends a settlement file. The Reconciliation Job matches each line of the file against our payments and ledger. For this payment the PSP keeps a fee of ${fmt(fee)} (${a.currency === 'INR' ? '2% of the amount' : '2.9% of the amount plus 30 cents'}) and pays ${fmt(net)} into our bank account. The job posts a settlement entry: debits ${fmt(net)} + ${fmt(fee)} = ${fmt(a.minor)}, credits ${fmt(a.minor)}.${lateNote}`,
      nodes: [RECON, PSP, LEDGER, LEDGERDB],
      data: `settlement file line: ${paymentId}  gross ${a.minor}  fee ${fee}  net ${net}\nours: ${paymentId} SUCCEEDED ${a.minor} → match ✓\nentry ${paymentId}/settlement\n  DEBIT   bank_account         ${net.toString().padStart(8)}\n  DEBIT   psp_fees             ${fee.toString().padStart(8)}\n  CREDIT  psp_receivable       ${a.minor.toString().padStart(8)}\n${net} + ${fee} = ${a.minor} ✓  (psp_receivable is back to 0 for this payment)`,
    })
    return { input, steps }
  },
}

export const paymentSystem: StaticTopic = {
  kind: 'static',
  id: 'payment-system',
  title: 'Payment System (Checkout, PSP and Ledger)',
  difficulty: 'Advanced',
  blurb: 'Take a card payment safely: a hosted page, signed webhooks, a double-entry ledger and nightly reconciliation',
  guides: [
    'payment-system',
    'the-payments-ecosystem',
    'how-to-avoid-double-payment',
    'reconciliation-in-payment',
    '10-principles-for-building-resilient-payment-systems-by-shopify',
    'scale-avoiding-double-payments-in-a-distributed-payments-system-at-airbnb',
    'scale-scaling-payments-3-parts-at-etsy',
    'polling-vs-webhooks',
  ],
  takeaways: [
    'Let a payment provider (PSP) host the card page, so card numbers never touch your servers and your security scope stays small.',
    'Write the payment row before you call the PSP, and give every attempt an idempotency key, so a retry or a double tap cannot charge twice.',
    'Treat a webhook as a hint that can arrive late, twice or never: verify its signature, drop repeats by event id, and also ask the PSP for the status.',
    'Change a payment status only with a guarded update (WHERE status = PENDING), so every transition happens once, in order.',
    'Keep money in a double-entry ledger of whole minor units: each entry has equal debits and credits, and mistakes are fixed with new entries, never edits.',
    'Reconcile every day against the PSP settlement file: it is the final check that catches anything the live flow missed.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'shop', label: 'Our system' },
      { id: 'books', label: 'Books and checks' },
    ],
    nodes: [
      { id: 'customer', label: CUSTOMER, shape: 'ellipse', color: 'blue', group: null },
      { id: 'orders', label: ORDERS, shape: 'rectangle', color: 'violet', group: 'shop' },
      { id: 'payments', label: PAYMENTS, shape: 'rectangle', color: 'violet', group: 'shop' },
      { id: 'paydb', label: PAYDB, shape: 'rectangle', color: 'green', group: 'shop' },
      { id: 'hook', label: HOOK, shape: 'rectangle', color: 'violet', group: 'shop' },
      { id: 'queue', label: QUEUE, shape: 'rectangle', color: 'yellow', group: 'shop' },
      { id: 'hosted', label: HOSTED, shape: 'rectangle', color: 'violet', group: null },
      { id: 'psp', label: PSP, shape: 'cloud', color: 'violet', group: null },
      { id: 'bank', label: BANK, shape: 'cloud', color: 'violet', group: null },
      { id: 'ledger', label: LEDGER, shape: 'rectangle', color: 'violet', group: 'books' },
      { id: 'ledgerdb', label: LEDGERDB, shape: 'rectangle', color: 'green', group: 'books' },
      { id: 'recon', label: RECON, shape: 'rectangle', color: 'orange', group: 'books' },
    ],
    edges: [
      { from: 'customer', to: 'orders', label: 'tap Pay', dashed: false },
      { from: 'orders', to: 'payments', label: 'start payment', dashed: false },
      { from: 'payments', to: 'paydb', label: 'CREATED → PENDING', dashed: false },
      { from: 'payments', to: 'psp', label: 'create checkout session', dashed: false },
      { from: 'psp', to: 'hosted', label: 'serves card form', dashed: false },
      { from: 'customer', to: 'hosted', label: 'types card details', dashed: false },
      { from: 'psp', to: 'bank', label: 'authorize charge', dashed: false },
      { from: 'psp', to: 'hook', label: 'signed webhook', dashed: false },
      { from: 'hook', to: 'payments', label: 'verified event', dashed: false },
      { from: 'payments', to: 'psp', label: 'ask status (backup)', dashed: true },
      { from: 'paydb', to: 'queue', label: 'outbox → PaymentSucceeded', dashed: false },
      { from: 'queue', to: 'orders', label: 'mark order paid', dashed: false },
      { from: 'queue', to: 'ledger', label: 'post entry', dashed: false },
      { from: 'ledger', to: 'ledgerdb', label: 'debit + credit', dashed: false },
      { from: 'recon', to: 'psp', label: 'daily settlement file', dashed: true },
      { from: 'recon', to: 'ledger', label: 'fix differences', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'payments',
        name: 'payments',
        columns: [
          { name: 'id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'order_id', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'idempotency_key', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'amount', type: 'bigint (minor units)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'currency', type: 'char(3)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: "text ('CREATED','PENDING','SUCCEEDED','FAILED','REFUNDED')", pk: false, fk: null, nullable: false, unique: false },
          { name: 'psp_reference', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'failure_code', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [
          'UNIQUE (idempotency_key) — a retry finds the same payment',
          "(created_at) WHERE status = 'PENDING' — a sweeper finds payments stuck waiting",
        ],
      },
      {
        id: 'processed_events',
        name: 'processed_events',
        columns: [
          { name: 'event_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'payment_id', type: 'text', pk: false, fk: 'payments.id', nullable: false, unique: false },
          { name: 'received_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['PRIMARY KEY (event_id) — the second copy of a webhook is refused'],
      },
      {
        id: 'ledger_entries',
        name: 'ledger_entries',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'entry_id', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'payment_id', type: 'text', pk: false, fk: 'payments.id', nullable: false, unique: false },
          { name: 'account', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'direction', type: "text ('DEBIT','CREDIT')", pk: false, fk: null, nullable: false, unique: false },
          { name: 'amount', type: 'bigint (minor units)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [
          'UNIQUE (entry_id, account, direction) — posting the same entry twice is refused',
          '(account, created_at) — balances and statements',
        ],
      },
    ],
    relations: [
      { from: 'processed_events', to: 'payments', kind: 'one-to-many', label: 'events for' },
      { from: 'ledger_entries', to: 'payments', kind: 'one-to-many', label: 'money lines of' },
    ],
  },
  explanation: {
    title: 'Payment System (Checkout, PSP and Ledger)',
    summary:
      'A payment system lets a shop take a card payment without losing money or charging twice. A payment provider handles the card and the bank, and the shop tracks each payment as a small state machine, keeps its own books in a double-entry ledger and checks them against the provider every day.',
    sections: [
      {
        heading: 'Overview',
        body: 'When you pay for something online, three kinds of systems take part. The shop (the merchant) wants the money. A payment service provider, or PSP (Stripe, Razorpay and Adyen are examples), talks to the card network (Visa, Mastercard) and the customer\'s bank. The bank holds the customer\'s money.\n\nA shop could connect to banks itself, but that needs contracts, certification and strict card-security rules (PCI DSS, the Payment Card Industry Data Security Standard). Almost every shop uses a PSP instead. The PSP also hosts the card form, so card numbers never reach the shop\'s servers.\n\nThe hard part is not the happy path. Networks fail between "the bank approved" and "we recorded it". The design must give three promises: the customer is charged once, every payment ends in a clear state, and our books always match the money that really moved.',
      },
      {
        heading: 'Requirements',
        body: '- Take card and wallet payments for orders, in more than one currency.\n- Never charge twice, even with retries, double taps or repeated webhooks.\n- Never lose a payment: if the bank charged the customer, the order is paid, even if our servers were down for a minute.\n- Keep a correct, auditable record of every movement of money.\n- Support refunds and show a clear status to the customer.\n- Keep card numbers off our servers.\n- Not required here: fraud scoring and payouts to sellers (a marketplace needs both; they build on the same ledger).',
      },
      {
        heading: 'Capacity estimates',
        body: '- Volume: 10 million payments a day. 10 million ÷ 86,400 seconds ≈ 116 payments a second on average.\n- Peak: sales events push traffic to about 10 times the average, so about 1,157 payments a second. One Postgres primary handles that, because each payment is a few small writes.\n- Webhooks: one or two per payment, about the same rate as payments, plus retries.\n- Ledger: 5 lines per payment (2 for the charge, 3 for the settlement). 10 million × 5 = 50 million rows a day. At about 100 bytes a row that is 5 GB a day, or about 1.8 TB a year, so the ledger is partitioned by month.\n- The ledger is append only: rows are added, never changed, which makes it easy to back up and audit.',
      },
      {
        heading: 'Step by step',
        body: '1. The Customer (Browser or App) taps Pay. The Order Service asks the Payment Service to start a payment.\n2. The Payment Service writes a CREATED row to the Payment DB (Postgres), using the idempotency key, then asks the Payment Provider (PSP) for a checkout session and marks the row PENDING.\n3. The customer types the card on the Hosted Payment Page (PSP).\n4. The Payment Provider (PSP) sends the charge to the Card Network and Bank, which approves or declines it.\n5. The PSP calls the Webhook Receiver with a signed result. The receiver checks the signature and passes the event to the Payment Service. If the webhook is late or lost, the Payment Service asks the PSP for the status.\n6. The Payment Service moves the payment from PENDING to SUCCEEDED with a guarded update and writes an outbox message in the same transaction.\n7. The outbox message goes to the Event Queue. The Order Service marks the order paid and the Ledger Service posts the entry.\n8. The Ledger Service writes equal debit and credit lines to the Ledger DB (double-entry).\n9. Two days later the Reconciliation Job reads the PSP settlement file, compares it with the ledger, posts the fee and bank lines, and reports any difference.',
      },
      {
        heading: 'Components',
        body: '- Customer (Browser or App): the person paying. It is never trusted to say whether the payment worked.\n- Order Service: owns the order and its status. It starts a payment and marks the order paid when told.\n- Payment Service: owns the payment state machine and talks to the PSP. The only service that changes a payment\'s status.\n- Payment DB (Postgres): stores payments, processed webhook event ids and the outbox. One transaction covers a status change and its outbox message.\n- Hosted Payment Page (PSP): the card form served by the PSP, so card numbers skip our servers.\n- Payment Provider (PSP): creates checkout sessions, charges cards through the networks, sends webhooks and pays us in bulk.\n- Card Network and Bank: Visa or Mastercard plus the customer\'s bank. It decides to approve or decline.\n- Webhook Receiver: a small public endpoint that checks the signature and rejects anything fake.\n- Event Queue: carries "payment succeeded" to the order and ledger services, at least once.\n- Ledger Service: turns payment events into balanced double-entry lines. Nothing else writes money records.\n- Ledger DB (double-entry): the append-only books: accounts, debits and credits.\n- Reconciliation Job: compares the PSP settlement file with our payments and ledger every day and raises every difference.',
      },
      {
        heading: 'Key decisions',
        body: '- Use a hosted page, not our own card form. We never see card numbers, so a hack of our servers cannot leak them, and our PCI scope shrinks a lot.\n- Write the payment row first. If our server crashes after the PSP charged the customer, the row is there to match the webhook to.\n- Use a state machine with guarded updates: CREATED → PENDING → SUCCEEDED or FAILED, and SUCCEEDED → REFUNDED. A transition not on the list is refused, so repeats and out-of-order events do no harm.\n- Do not trust one signal. Use webhook and status poll, and reconciliation as the last check.\n- Store money as whole minor units with a currency code. 0.1 + 0.2 is 0.30000000000000004 in floating point; with paise it is 10 + 20 = 30.\n- Use a double-entry ledger, not a "balance" column. A single balance can be changed and hides how it got there. Ledger lines show every movement, and the sums must match.\n- Use an outbox plus a queue, not a direct call. The status change and the message are saved together, so we never mark SUCCEEDED and forget to write the ledger.',
      },
      {
        heading: 'Scaling and failure',
        body: '- PSP is down: show the customer a clear message, keep the payment CREATED, and offer another method. Never guess a result.\n- Our server crashes after the PSP charged: the payment stays PENDING, the webhook or the status poll completes it later. A sweeper checks PENDING payments older than a few minutes.\n- Duplicate or reordered webhooks: dedupe by event id, and use guarded updates so an old event cannot undo a newer state.\n- Timeout when calling the PSP: we do not know if it charged. Retry with the same idempotency key, which the PSP honours, or ask for the status. Never create a fresh payment on a timeout.\n- Scale: shard payments and ledger by merchant or payment id. Keep each ledger entry in one shard so its debits and credits commit together.\n- Wrong books: reconciliation finds differences (missing, extra or different amounts). Fix by adding a correcting entry and never by editing history.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- The PSP charged the card, but our server crashed before saving the result. How does the order still become paid?\n- How do you stop a double charge when the customer taps Pay twice?\n- Why must a webhook handler be idempotent, and how do you check a webhook is real?\n- Why a double-entry ledger instead of a balance column? Show the lines for a ₹499 payment with a 2% fee.\n- How would you add refunds and partial refunds?\n- How would you support payouts to many sellers (a marketplace)?\n- What does reconciliation check, and what do you do with a mismatch?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Webhook handler: verify, dedupe, guarded update',
        language: 'javascript',
        source: `import crypto from 'node:crypto'

// 1. Check the signature, so only the PSP can say a payment succeeded.
// 2. Insert the event id; a repeat inserts nothing and is ignored.
// 3. Move the status only if the payment is still PENDING.
export async function handleWebhook(req, db, secret) {
  const raw = req.rawBody // the exact bytes the PSP signed
  const [t, v1] = req.headers['psp-signature'].split(',').map((p) => p.split('=')[1])
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + raw).digest('hex')
  const ok = expected.length === v1.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1))
  if (!ok || Math.abs(Date.now() / 1000 - Number(t)) > 300) return { status: 400 }

  const event = JSON.parse(raw)
  await db.tx(async (tx) => {
    const fresh = await tx.query(
      'INSERT INTO processed_events (event_id, payment_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [event.id, event.reference],
    )
    if (fresh.rowCount === 0) return // duplicate webhook: already handled
    const next = event.type === 'payment.succeeded' ? 'SUCCEEDED' : 'FAILED'
    const moved = await tx.query(
      "UPDATE payments SET status = $1 WHERE id = $2 AND status = 'PENDING'",
      [next, event.reference],
    )
    if (moved.rowCount === 1) {
      await tx.query("INSERT INTO outbox (topic, payload) VALUES ('payments', $1)", [
        JSON.stringify({ paymentId: event.reference, status: next }),
      ])
    }
  })
  return { status: 200 } // always 200 for a handled or duplicate event, so the PSP stops retrying
}`,
        versions: [
          {
            language: 'java',
            source: `import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.security.MessageDigest;
import java.util.HexFormat;

// Same three steps: verify the signature, drop repeats, guarded update.
public int handleWebhook(String raw, String t, String v1, String secret) throws Exception {
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(secret.getBytes(), "HmacSHA256"));
    String expected = HexFormat.of().formatHex(mac.doFinal((t + "." + raw).getBytes()));
    boolean ok = MessageDigest.isEqual(expected.getBytes(), v1.getBytes());
    if (!ok || Math.abs(System.currentTimeMillis() / 1000 - Long.parseLong(t)) > 300) return 400;

    Event event = json.parse(raw, Event.class);
    db.inTransaction(tx -> {
        int fresh = tx.update("INSERT INTO processed_events (event_id, payment_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
                event.id(), event.reference());
        if (fresh == 0) return; // duplicate webhook
        String next = event.type().equals("payment.succeeded") ? "SUCCEEDED" : "FAILED";
        int moved = tx.update("UPDATE payments SET status = ? WHERE id = ? AND status = 'PENDING'",
                next, event.reference());
        if (moved == 1) tx.update("INSERT INTO outbox (topic, payload) VALUES ('payments', ?)",
                json.write(Map.of("paymentId", event.reference(), "status", next)));
    });
    return 200;
}`,
          },
        ],
      },
      {
        title: 'Post a balanced ledger entry',
        language: 'sql',
        source: `-- One entry = several lines posted in ONE transaction. The two checks refuse an
-- unbalanced entry, and the unique key refuses posting the same entry twice.
BEGIN;

INSERT INTO ledger_entries (entry_id, payment_id, account, direction, amount) VALUES
  ('pay_57ed0c4b/charge', 'pay_57ed0c4b', 'psp_receivable', 'DEBIT',  49900),  -- PSP owes us ₹499.00
  ('pay_57ed0c4b/charge', 'pay_57ed0c4b', 'sales_revenue',  'CREDIT', 49900);  -- we earned ₹499.00

-- Refuse the whole entry if debits and credits differ.
DO $$
BEGIN
  IF (SELECT sum(CASE direction WHEN 'DEBIT' THEN amount ELSE -amount END)
        FROM ledger_entries WHERE entry_id = 'pay_57ed0c4b/charge') <> 0 THEN
    RAISE EXCEPTION 'unbalanced entry';
  END IF;
END $$;

COMMIT;

-- Settlement, two days later: the PSP keeps ₹9.98 (2%) and pays ₹489.02.
-- DEBIT bank_account 48902 + DEBIT psp_fees 998 = CREDIT psp_receivable 49900.`,
      },
      {
        title: 'Reconciliation: compare the PSP file with our payments',
        language: 'javascript',
        source: `// The settlement file is the PSP's version of the truth. Compare it, line by line,
// with what we recorded, and list every difference for a person (or a fixer) to handle.
export function reconcile(pspLines, ourPayments) {
  const ours = new Map(ourPayments.map((p) => [p.id, p]))
  const diffs = []
  for (const line of pspLines) {
    const mine = ours.get(line.reference)
    if (!mine) diffs.push({ type: 'MISSING_IN_OURS', id: line.reference })
    else if (mine.status !== 'SUCCEEDED') diffs.push({ type: 'STATUS', id: mine.id, ours: mine.status, psp: 'succeeded' })
    else if (mine.amount !== line.gross) diffs.push({ type: 'AMOUNT', id: mine.id, ours: mine.amount, psp: line.gross })
    ours.delete(line.reference)
  }
  for (const p of ours.values()) if (p.status === 'SUCCEEDED') diffs.push({ type: 'MISSING_AT_PSP', id: p.id })
  return diffs // an empty list means the books match the money that moved
}`,
      },
    ],
    related: ['Idempotent payments', 'Retry with backoff', 'Message queue', 'Locking', 'Database sharding', 'Notification system'],
  },
  simulator,
}
