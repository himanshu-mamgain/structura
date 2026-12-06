import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Why not talk to the bank?',
      text: 'A shop that talks to banks and card networks itself needs contracts and strict security rules. So most shops use a payment service provider, or PSP, such as Stripe or Razorpay. The PSP charges the card and pays the shop later, and keeps a small fee.',
      focus: ['Customer (Browser or App)', 'Payment Provider (PSP)', 'Card Network and Bank'],
      remember: 'The shop never talks to the bank. The PSP does.',
    },
    {
      title: 'Save the payment first',
      text: 'When the customer taps Pay, the Payment Service writes a row with status CREATED before it calls anyone. The order id is the idempotency key, so a double tap finds the same row. Money is a whole number of paise, never a decimal.',
      focus: ['Order Service', 'Payment Service', 'Payment DB (Postgres)'],
      example: 'amount = 49900 paise = ₹499.00\nIdempotency-Key: ord_7421-attempt-1',
    },
    {
      title: 'The card goes to the PSP, not to us',
      text: 'The PSP serves a hosted payment page, and the customer types the card there. Our servers never see the number. A break-in on our side cannot leak it, and we follow far fewer security rules.',
      focus: ['Hosted Payment Page (PSP)', 'Payment Provider (PSP)'],
      remember: 'No card number on our servers means nothing to steal there.',
    },
    {
      title: 'The result comes by webhook',
      text: 'A webhook is a message the PSP sends to a web address of ours. It is signed with a secret, so the Webhook Receiver can tell a real one from a fake. The customer\'s browser is never trusted to say "paid".',
      focus: ['Payment Provider (PSP)', 'Webhook Receiver'],
      example: 'PSP-Signature: t=1795000000,v1=…\n{"type":"payment.succeeded","amount":49900}',
    },
    {
      title: 'Late, twice or never',
      text: 'A webhook can arrive late, twice or not at all. So we store each event id and drop repeats. We also change the status only with a guarded update: only if it is still PENDING. And we can ask the PSP for the status ourselves.',
      focus: ['Webhook Receiver', 'Payment Service', 'Payment DB (Postgres)'],
      example: "UPDATE payments SET status='SUCCEEDED'\n WHERE id=$1 AND status='PENDING'",
      remember: 'Run twice, same result.',
    },
    {
      title: 'Tell the others reliably',
      text: 'The status change and a message about it are saved in one transaction (the outbox). A relay puts the message on the Event Queue. The Order Service marks the order paid, and the Ledger Service writes the books. Delivery is at least once, so both can see a message twice.',
      focus: ['Payment DB (Postgres)', 'Event Queue', 'Order Service', 'Ledger Service'],
    },
    {
      title: 'The ledger: debits equal credits',
      text: 'The ledger records each movement of money as two or more lines. One is a debit, one a credit, for the same total. Lines are never edited. A mistake is fixed by a new, opposite entry.',
      focus: ['Ledger Service', 'Ledger DB (double-entry)'],
      example: 'DEBIT  psp_receivable 49900\nCREDIT sales_revenue  49900\n49900 − 49900 = 0 ✓',
    },
    {
      title: 'Settlement and the fee',
      text: 'Two days later the PSP pays us in bulk and keeps its fee. At 2%, the fee on ₹499.00 is 998 paise. We receive 49900 − 998 = 48902 paise, which is ₹489.02. The ledger posts the bank money and the fee.',
      focus: ['Payment Provider (PSP)', 'Ledger Service', 'Ledger DB (double-entry)'],
      example: '48902 (bank) + 998 (fee) = 49900',
    },
    {
      title: 'Reconcile every day',
      text: 'Reconciliation means comparing two records of the same thing. The Reconciliation Job reads the PSP\'s settlement file and matches every line with our payments. It finds a lost webhook, a wrong amount or a wrong fee, and each gets a correcting entry.',
      focus: ['Reconciliation Job', 'Payment Provider (PSP)', 'Ledger Service'],
      remember: 'The settlement file is the last check on everything else.',
    },
  ],
  quiz: [
    {
      question: 'The customer taps Pay twice. How do you avoid charging twice?',
      options: ['Disable the button and hope', 'Use an idempotency key with a unique index, so the second request finds the first payment', 'Charge twice and refund one later', 'Wait 10 seconds between taps'],
      answer: 1,
      why: 'The key is stored with a unique index. The second request matches the existing row, so only one payment exists.',
    },
    {
      question: 'The same webhook arrives twice. What should the Payment Service do the second time?',
      options: ['Charge the card again', 'Mark the payment failed', 'Do nothing, because the event id is already stored and the status update is guarded', 'Ask the customer to pay again'],
      answer: 2,
      why: 'Repeats are normal. Storing the event id and updating only when the status is still PENDING makes handling it twice the same as once.',
    },
    {
      question: 'A 2% PSP fee is taken from a ₹2,499.00 payment (249900 paise). How much do we receive?',
      options: ['₹2,449.02', '₹2,499.00', '₹2,449.00', '₹2,474.01'],
      answer: 0,
      why: '2% of 249900 is 4998 paise. 249900 − 4998 = 244902 paise, which is ₹2,449.02.',
    },
  ],
}

export default lesson
