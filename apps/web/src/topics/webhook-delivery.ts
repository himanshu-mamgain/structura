import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Webhook delivery: we POST each event to a customer's URL and must not lose it, flood it or let
// one broken endpoint starve everyone else. The simulator computes the retry times, whether and
// when the event gets through, and how many workers a broken endpoint ties up.

const POOL = 500 // delivery workers shared by every customer
const BREAK_AFTER = 5 // consecutive failures that open the circuit
const OPEN_S = 60 // the circuit stays open this long, then one probe goes out
const BASE_S = 30 // exponential retry: 30 s, then 60 s, 120 s, ...
const FIXED_S = 60 // fixed retry: every 60 s
const DOWN_UNTIL_S = 600 // "Down for 10 minutes"

// Seconds a worker is held by one attempt, and when the endpoint starts answering.
const ENDPOINTS: Record<string, { hold: number; upAt: number; what: string }> = {
  Healthy: { hold: 0.3, upAt: 0, what: '200 OK in 300 ms' },
  'Down for 10 minutes': { hold: 0.1, upAt: DOWN_UNTIL_S, what: 'connection refused' },
  'Slow (10 s timeout)': { hold: 10, upAt: Infinity, what: 'no answer within the 10 s timeout' },
  'Always returns 500': { hold: 0.2, upAt: Infinity, what: '500 Internal Server Error' },
}

// 0, 30, 90, 210, ...: each wait is double the last one. Or every 60 s.
function schedule(policy: string, attempts: number): number[] {
  const times = [0]
  for (let i = 1; i < attempts; i++) {
    times.push(times[i - 1] + (policy.startsWith('Fixed') ? FIXED_S : BASE_S * 2 ** (i - 1)))
  }
  return times
}

const clock = (s: number) => (s < 120 ? `${s} s` : s < 7200 ? `${Number((s / 60).toFixed(1))} min` : `${Number((s / 3600).toFixed(1))} h`)

// A real signature: HMAC-SHA256 of "<timestamp>.<body>" with the endpoint's secret "whsec_demo_9f2c1a".
const BODY = '{"id":"evt_1QxK9aLm","type":"invoice.paid","data":{"invoice":"in_0042","amount":49900}}'
const SIGNATURE = '8ddd699ebc11c98161c212c222f1a8cd1316897eb735f4890ba765955e499554'
const TIMESTAMP = 1765585800

const simulator: Simulator = {
  fields: [
    { id: 'endpoint', label: 'The customer\'s endpoint', options: Object.keys(ENDPOINTS) },
    { id: 'policy', label: 'Retry policy', options: ['Exponential (30 s, 60 s, 120 s…)', 'Fixed (every 60 s)'] },
    { id: 'attempts', label: 'Attempts before giving up', options: ['5', '8'] },
    { id: 'breaker', label: 'Circuit breaker per endpoint', options: ['On (open after 5 failures)', 'Off'] },
    { id: 'rate', label: 'Events a second for this customer', options: ['10', '1k'] },
  ],
  defaults: {
    endpoint: 'Down for 10 minutes',
    policy: 'Exponential (30 s, 60 s, 120 s…)',
    attempts: '8',
    breaker: 'On (open after 5 failures)',
    rate: '10',
  },
  run({ endpoint, policy, attempts, breaker, rate }) {
    const ep = ENDPOINTS[endpoint] ?? ENDPOINTS.Healthy
    const max = Number(attempts) === 5 ? 5 : 8
    const rps = rate === '1k' ? 1000 : 10
    const guard = breaker.startsWith('On')
    const times = schedule(policy, max)

    // The first attempt at or after the time the endpoint answers again is the one that works.
    const okAt = times.findIndex((t) => t >= ep.upAt)
    const delivered = okAt >= 0
    const tries = delivered ? okAt + 1 : max
    const lastT = times[tries - 1]
    const healthy = ep.upAt === 0
    const fails = healthy ? 0 : delivered ? okAt : max

    const steps: Trace['steps'] = [
      {
        text: `Payments marks invoice in_0042 as paid and writes the event to the Event Store, in the same database transaction as the invoice change. If the transaction rolls back, no event exists, so no customer is told about something that did not happen.`,
        nodes: ['Event Source', 'Event Store'],
        data: `INSERT INTO events (event_id, type, payload)\nVALUES ('evt_1QxK9aLm', 'invoice.paid', '{"invoice":"in_0042","amount":49900}')`,
      },
      {
        text: `The Dispatcher reads the new event and asks the Subscription DB who listens to invoice.paid. Acme has registered one endpoint. The Dispatcher writes one delivery task for it and puts it on the Delivery Queue. One event with many subscribers makes many tasks, so each customer succeeds or fails alone.`,
        nodes: ['Event Store', 'Dispatcher', 'Subscription DB', 'Delivery Queue'],
        data: `SELECT url, secret FROM subscriptions WHERE event_type = 'invoice.paid'\n→ https://api.acme.example/hooks (1 row)\ndelivery task: { delivery_id: 'dlv_88f1', event_id: 'evt_1QxK9aLm', attempt: 1 }`,
      },
      {
        text: `A Delivery Worker takes the task and signs the body. The signature is an HMAC-SHA256 (a keyed hash) of the timestamp, a dot and the body, made with a secret only we and Acme know. Acme recomputes it to prove the call is ours, and checks the timestamp is fresh to stop replays.`,
        nodes: ['Delivery Queue', 'Delivery Workers'],
        data: `POST /hooks\nContent-Type: application/json\nWebhook-Id: evt_1QxK9aLm\nWebhook-Timestamp: ${TIMESTAMP}\nWebhook-Signature: v1=${SIGNATURE}\n\n${BODY}`,
      },
    ]

    if (guard && !healthy) {
      steps.push({
        text: `Before each call, the worker reads Acme's state in Circuit State. At first it is closed, so the call goes out. After ${BREAK_AFTER} failures in a row it turns open for ${OPEN_S} s: workers stop calling and park the tasks, then one probe call tests the endpoint.`,
        nodes: ['Delivery Workers', 'Circuit State'],
        data: `GET circuit:acme → closed (0 failures)\nrule: ${BREAK_AFTER} failures in a row → open for ${OPEN_S} s → one probe`,
      })
    }

    steps.push({
      text: healthy
        ? `The worker POSTs to the Customer Endpoint. Acme answers 200 OK in ${ENDPOINTS.Healthy.hold * 1000} ms, so the task is done after one attempt. Any 2xx status counts as success, and a worker never waits for Acme's own processing.`
        : `The worker POSTs to the Customer Endpoint and gets: ${ep.what}. Anything that is not 2xx, and any timeout, counts as a failure. The worker writes the failure to the Delivery Log and asks the Retry Scheduler to try again later.`,
      nodes: healthy ? ['Delivery Workers', 'Customer Endpoint', 'Delivery Log'] : ['Delivery Workers', 'Customer Endpoint', 'Delivery Log', 'Retry Scheduler'],
      data: healthy
        ? `attempt 1 → 200 OK (${ENDPOINTS.Healthy.hold * 1000} ms)\nstatus: delivered`
        : `attempt 1 → ${ep.what}\nstatus: retrying, attempt 2 due at +${clock(times[1])}`,
    })

    if (!healthy) {
      const rows = times
        .map((t, i) => `attempt ${i + 1} at ${clock(t).padEnd(7)} ${i < tries - 1 ? '✗ ' + ep.what : delivered ? '✓ 200 OK' : '✗ ' + ep.what}`)
        .slice(0, tries)
        .join('\n')
      steps.push({
        text: policy.startsWith('Fixed')
          ? `The Retry Scheduler holds the task until it is due, then puts it back on the Delivery Queue. The policy is fixed: one retry every ${FIXED_S} s, up to ${max} attempts in all. Simple, but a struggling endpoint gets hit at a steady rate.`
          : `The Retry Scheduler holds the task until it is due. Each wait doubles: ${BASE_S} s, ${BASE_S * 2} s, ${BASE_S * 4} s… (${BASE_S} × 2 to the power of attempts so far, minus one). Real systems add up to 20% random jitter so many tasks do not all retry at the same second.`,
        nodes: ['Retry Scheduler', 'Delivery Queue', 'Delivery Workers', 'Customer Endpoint'],
        data: `${rows}\n(up to ${max} attempts; ${endpoint === 'Down for 10 minutes' ? `Acme is back at ${DOWN_UNTIL_S} s = ${clock(DOWN_UNTIL_S)}` : 'Acme never recovers'})`,
      })

      if (delivered) {
        steps.push({
          text: `Attempt ${tries} at ${clock(lastT)} reaches Acme, which is back. It is signed again with a fresh timestamp, so it passes the freshness check. The Delivery Log shows ${fails} failures, then success, and the customer lost nothing.`,
          nodes: ['Delivery Workers', 'Customer Endpoint', 'Delivery Log'],
          data: `attempt ${tries} → 200 OK\nstatus: delivered after ${clock(lastT)}\nfailed attempts: ${fails}`,
        })
      } else {
        steps.push({
          text: `Attempt ${max} fails too, at ${clock(lastT)}. The policy gives up: the task moves to the Dead Letter Queue with every attempt's status. An alert tells Acme (and us) that the endpoint is failing, and Acme can replay the event from the dashboard once it is fixed.`,
          nodes: ['Delivery Workers', 'Dead Letter Queue', 'Delivery Log'],
          data: `status: failed after ${max} attempts over ${clock(lastT)}\nmoved to dead-letter queue: dlv_88f1\nreplay: POST /v1/deliveries/dlv_88f1/replay`,
        })
      }
    }

    // Worker load: the noisy-neighbour effect.
    const need = Math.round(rps * ep.hold)
    const share = Math.min(100, Math.round((need / POOL) * 100))
    if (healthy) {
      steps.push({
        text: `At ${shortNumber(rps)} events a second and ${ENDPOINTS.Healthy.hold * 1000} ms an attempt, Acme needs ${rps} × ${ENDPOINTS.Healthy.hold} = ${need} workers busy at once, ${share}% of the ${POOL}-worker pool. Fine: other customers still have room.`,
        nodes: ['Delivery Workers', 'Customer Endpoint'],
        data: `${shortNumber(rps)}/s × ${ENDPOINTS.Healthy.hold} s = ${need} busy workers of ${POOL}`,
      })
    } else if (guard) {
      const stuck = need > POOL * 0.2
      steps.push({
        text: stuck
          ? `Every call to Acme holds a worker for ${ep.hold} s, so ${shortNumber(rps)} events a second would need ${shortNumber(need)} workers, against a pool of ${POOL}. For about ${ep.hold} s Acme fills the pool. Then ${BREAK_AFTER} failures are counted, the circuit opens, and from then on tasks are parked without holding any worker. Other customers recover.`
          : `${shortNumber(rps)} events a second at ${ep.hold} s each is ${need} workers (${share}% of the pool) at most. After ${BREAK_AFTER} failures the circuit opens and the tasks are parked, so the workers are free again within moments. About one probe call every ${OPEN_S} s checks whether Acme is back.`,
        nodes: ['Delivery Workers', 'Circuit State', 'Customer Endpoint'],
        data: `${shortNumber(rps)}/s × ${ep.hold} s = ${shortNumber(need)} workers wanted, pool = ${POOL}\ncircuit:acme → open (${BREAK_AFTER} failures)\nworkers held by Acme after that: about 0 (1 probe every ${OPEN_S} s)`,
      })
    } else {
      steps.push({
        text: need > POOL
          ? `With no circuit breaker, every event for Acme holds a worker for ${ep.hold} s. ${shortNumber(rps)} events a second need ${rps} × ${ep.hold} = ${shortNumber(need)} workers, but the pool has ${POOL}. Acme takes the whole pool, and every other customer's webhooks wait behind it. This is the noisy neighbour problem.`
          : `With no circuit breaker, Acme holds ${rps} × ${ep.hold} = ${need} workers, ${share}% of the pool of ${POOL}, for as long as it keeps failing. Retries add more. At a higher rate it would take the whole pool.`,
        nodes: ['Delivery Workers', 'Delivery Queue', 'Customer Endpoint'],
        data: `${shortNumber(rps)}/s × ${ep.hold} s = ${shortNumber(need)} workers wanted, pool = ${POOL}\nshare of pool: ${share}%${need > POOL ? ' (everything else is queued)' : ''}`,
      })
    }

    steps.push({
      text: `Delivery is at-least-once: if Acme's 200 OK is lost on the way back, we retry and Acme sees the event twice. So the Webhook-Id header (the event id) is the same on every attempt, and Acme must store the ids it has handled and skip repeats.`,
      nodes: ['Customer Endpoint', 'Delivery Log'],
      data: `Acme: INSERT INTO handled_events (event_id) VALUES ('evt_1QxK9aLm')\n  ON CONFLICT DO NOTHING → 0 rows = already handled, return 200`,
    })

    const result = healthy ? 'delivered at once' : delivered ? `delivered at ${clock(lastT)} (attempt ${tries})` : `dead-lettered after ${max} attempts (${clock(lastT)})`
    return {
      input: `${endpoint}, ${policy.startsWith('Fixed') ? 'fixed retries' : 'exponential retries'}, ${max} attempts, circuit ${guard ? 'on' : 'off'}, ${shortNumber(rps)} events/s → ${result}${healthy ? '' : need > POOL && !guard ? `, pool starved (${shortNumber(need)} wanted of ${POOL})` : ''}`,
      steps,
    }
  },
}

export const webhookDelivery: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'webhook-delivery',
  title: 'Webhook Delivery System',
  blurb: 'How to send events to customers\' URLs reliably: retries, signatures, dead letters and one bad endpoint',
  guides: ['polling-vs-webhooks', 'primer-asynchronism', 'scale-api-best-practices-webhooks-deprecation-and-design', 'primer-availability-patterns'],
  takeaways: [
    'A webhook is an HTTP POST from us to a URL the customer registered, so instead of polling, the customer is told when something happens.',
    'Write the event in the same transaction as the change, then deliver from a queue: an event is never lost and never sent for a rolled-back change.',
    'Delivery is at-least-once: retry on any non-2xx or timeout, and let the receiver dedupe on the event id.',
    'Retry with exponential backoff and jitter, give up after a set time, and park the failures in a dead-letter queue the customer can replay.',
    'Sign every call with an HMAC of the timestamp and body, so the receiver knows it is ours and fresh.',
    'Isolate customers: a per-endpoint circuit breaker and a worker limit stop one slow endpoint from using the whole pool.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [],
    nodes: [
      { id: 'source', label: 'Event Source', shape: 'ellipse', color: 'blue', group: null },
      { id: 'events', label: 'Event Store', shape: 'rectangle', color: 'green', group: null },
      { id: 'dispatcher', label: 'Dispatcher', shape: 'rectangle', color: 'violet', group: null },
      { id: 'subs', label: 'Subscription DB', shape: 'rectangle', color: 'green', group: null },
      { id: 'queue', label: 'Delivery Queue', shape: 'rectangle', color: 'yellow', group: null },
      { id: 'workers', label: 'Delivery Workers', shape: 'rectangle', color: 'orange', group: null },
      { id: 'circuit', label: 'Circuit State', shape: 'rectangle', color: 'red', group: null },
      { id: 'retry', label: 'Retry Scheduler', shape: 'rectangle', color: 'orange', group: null },
      { id: 'endpoint', label: 'Customer Endpoint', shape: 'cloud', color: 'blue', group: null },
      { id: 'dlq', label: 'Dead Letter Queue', shape: 'rectangle', color: 'yellow', group: null },
      { id: 'log', label: 'Delivery Log', shape: 'rectangle', color: 'green', group: null },
    ],
    edges: [
      { from: 'source', to: 'events', label: 'write event with the change', dashed: false },
      { from: 'events', to: 'dispatcher', label: 'new event', dashed: false },
      { from: 'dispatcher', to: 'subs', label: 'who listens?', dashed: false },
      { from: 'dispatcher', to: 'queue', label: 'one task per endpoint', dashed: false },
      { from: 'queue', to: 'workers', label: 'pull a task', dashed: false },
      { from: 'workers', to: 'circuit', label: 'is the endpoint open?', dashed: true },
      { from: 'workers', to: 'endpoint', label: 'POST + signature', dashed: false },
      { from: 'workers', to: 'log', label: 'record each attempt', dashed: false },
      { from: 'workers', to: 'retry', label: 'on failure: retry later', dashed: true },
      { from: 'retry', to: 'queue', label: 're-queue when due', dashed: true },
      { from: 'workers', to: 'dlq', label: 'after the last attempt', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'events',
        name: 'events',
        columns: [
          { name: 'event_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'account_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'type', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'payload', type: 'jsonb', pk: false, fk: null, nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(created_at) — the dispatcher reads new events in order'],
      },
      {
        id: 'subscriptions',
        name: 'subscriptions',
        columns: [
          { name: 'subscription_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'account_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'url', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'secret', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'event_types', type: 'text[]', pk: false, fk: null, nullable: false, unique: false },
          { name: 'enabled', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(account_id, enabled) — find an account\'s live endpoints'],
      },
      {
        id: 'deliveries',
        name: 'deliveries',
        columns: [
          { name: 'delivery_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'event_id', type: 'text', pk: false, fk: 'events.event_id', nullable: false, unique: false },
          { name: 'subscription_id', type: 'bigint', pk: false, fk: 'subscriptions.subscription_id', nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'attempts', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'next_attempt_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(status, next_attempt_at) — the retry scheduler finds what is due', '(event_id, subscription_id) unique — one task per event and endpoint'],
      },
      {
        id: 'delivery_attempts',
        name: 'delivery_attempts',
        columns: [
          { name: 'delivery_id', type: 'text', pk: true, fk: 'deliveries.delivery_id', nullable: false, unique: false },
          { name: 'attempt_no', type: 'int', pk: true, fk: null, nullable: false, unique: false },
          { name: 'sent_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'http_status', type: 'int', pk: false, fk: null, nullable: true, unique: false },
          { name: 'duration_ms', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'error', type: 'text', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [
      { from: 'events', to: 'deliveries', kind: 'one-to-many', label: 'fans out to' },
      { from: 'subscriptions', to: 'deliveries', kind: 'one-to-many', label: 'receives' },
      { from: 'deliveries', to: 'delivery_attempts', kind: 'one-to-many', label: 'is tried as' },
    ],
  },
  explanation: {
    title: 'Webhook Delivery System',
    summary:
      'A webhook is a call your system makes to a URL the customer gave you, to tell them something happened. Sending one is easy; sending millions without losing any is hard, because customers\' servers are slow, down or wrong. A good system writes each event safely, delivers it from a queue, signs it, retries with growing waits, parks what still fails, and stops one broken endpoint from slowing everyone else.',
    sections: [
      {
        heading: 'Overview',
        body: 'Without webhooks, a customer must poll: call your API every few seconds and ask "anything new?". Most calls return nothing, and news arrives late. With a webhook, the customer registers a URL once, and you send an HTTP POST when something happens, like "invoice.paid".\n\nThe hard part is that you do not control the receiver. Their server may be down for a deploy, answer in 30 seconds, or return an error. Your promise is "we will keep trying, and never lose the event". That needs a durable queue, retries, a record of every attempt and protection for the other customers.',
      },
      {
        heading: 'Requirements',
        body: '- Customers register an HTTPS URL and the event types they want.\n- Every event is delivered at least once; none is lost, even if our servers restart.\n- Failed deliveries are retried for hours or days, with growing waits.\n- Each call is signed, so the receiver can check it.\n- One slow or broken endpoint must not delay other customers.\n- Customers can see every attempt and replay a failed event.\n- Not required: exactly-once delivery (the receiver dedupes) and strict global ordering.',
      },
      {
        heading: 'Capacity estimates',
        body: 'An example with 100 million deliveries a day.\n- Average rate: 100 million ÷ 86,400 s ≈ 1,157 a second. Peak at 5 times the average ≈ 5.8k a second.\n- Workers: each attempt takes about 300 ms on average, so 5.8k × 0.3 s ≈ 1.7k calls in flight at peak. Run about 2k workers for headroom.\n- Log size: one attempt row of about 1 KB × 100 million = about 100 GB a day, so 30 days of history is about 3 TB. Keep recent days in the database and move the rest to cheap storage.\n- Network out: 2 KB × 100 million = 200 GB a day ≈ 2.4 MB a second on average.',
      },
      {
        heading: 'Step by step',
        body: '1. Event Source writes the event to the Event Store, in the same transaction as the business change.\n2. The Dispatcher reads the new event and asks the Subscription DB which endpoints want it.\n3. The Dispatcher puts one task per endpoint on the Delivery Queue.\n4. A Delivery Worker takes a task and checks Circuit State for that endpoint.\n5. The worker signs the body and POSTs it to the Customer Endpoint.\n6. A 2xx answer means success: the worker records it in the Delivery Log.\n7. Any other answer or a timeout is a failure: the worker records it and hands the task to the Retry Scheduler.\n8. The Retry Scheduler puts the task back on the Delivery Queue when it is due.\n9. After the last attempt, the task goes to the Dead Letter Queue for the customer to replay.',
      },
      {
        heading: 'Components',
        body: '- Event Source: the service where the change happens; it writes the event in the same transaction.\n- Event Store: the durable list of events, the source of truth for replays.\n- Dispatcher: turns one event into one delivery task for each subscribed endpoint.\n- Subscription DB: the URLs, secrets and event types each customer registered.\n- Delivery Queue: holds tasks until a worker is free; it absorbs bursts.\n- Delivery Workers: send the signed POST, with a short timeout, and record the result.\n- Circuit State: a fast store with each endpoint\'s recent failures and whether its circuit is open.\n- Retry Scheduler: holds failed tasks until their next attempt time, then re-queues them.\n- Customer Endpoint: the customer\'s server; we do not control it.\n- Dead Letter Queue: tasks that failed every attempt, kept so they can be replayed.\n- Delivery Log: every attempt with status, time and error, shown to the customer.',
      },
      {
        heading: 'Key decisions',
        body: '- Write the event with the change (the outbox idea): sending straight from the request handler can lose the event, or announce a change that rolled back.\n- At-least-once, not exactly-once: a lost 200 OK forces a retry, so duplicates happen. Send a stable event id and make the receiver dedupe.\n- Exponential backoff with jitter: it gives a broken endpoint room to recover. Fixed retries keep hitting it at a steady rate.\n- Short timeout (5 to 10 s): a worker must not wait on a slow server. Ask receivers to answer 200 first and process later.\n- Per-endpoint circuit breaker: after 5 failures in a row, stop calling for 60 s, then probe.\n- Ordering: retries break order, so put a sequence number or timestamp in the payload and let the receiver fetch current state if unsure.\n- Sign with HMAC over timestamp and body, and sign each retry again with a fresh timestamp.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Workers are stateless; add more as the queue grows. Partition the queue by endpoint so one endpoint\'s backlog does not block the rest.\n- A noisy customer: cap in-flight calls per endpoint (say 20), and open the circuit when it fails. Keep the pool\'s other slots free.\n- A queue or worker crash: the task stays in the queue or the deliveries table, and another worker takes it. A duplicate send is possible, which the event id covers.\n- Retry storms: after a long outage, thousands of parked tasks become due together. Spread them with jitter and release a circuit slowly.\n- Dead endpoints: after days of failures, disable the subscription and email the customer.\n- Security: only call public HTTPS addresses. Block private IPs and redirects, or a customer could make you call your own internal servers (SSRF, server-side request forgery).',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How do you guarantee an event is not lost?\n- Exactly-once or at-least-once, and why?\n- How do you retry, and for how long?\n- How does the receiver know a call is really from you?\n- What if one customer\'s endpoint is very slow?\n- How do you keep order, or do you?\n- How would you let a customer replay events?\n- How do you stop webhooks being used to attack your own network?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Sign the call and verify it',
        language: 'javascript',
        source: `import { createHmac, timingSafeEqual } from 'node:crypto'

// Sender: sign "<timestamp>.<body>" with the endpoint's secret.
export function sign(secret, body, timestamp = Math.floor(Date.now() / 1000)) {
  const mac = createHmac('sha256', secret).update(\`\${timestamp}.\${body}\`).digest('hex')
  return { timestamp, signature: \`v1=\${mac}\` }
}

// Receiver: recompute, compare in constant time, and refuse old timestamps (replays).
export function verify(secret, body, timestamp, signature, toleranceS = 300) {
  if (Math.abs(Date.now() / 1000 - timestamp) > toleranceS) return false
  const expected = sign(secret, body, timestamp).signature
  const a = Buffer.from(expected)
  const b = Buffer.from(signature)
  return a.length === b.length && timingSafeEqual(a, b)
}`,
        versions: [
          {
            language: 'java',
            source: `import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;

class WebhookSignature {
  static String sign(String secret, String body, long timestamp) throws Exception {
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    byte[] out = mac.doFinal((timestamp + "." + body).getBytes(StandardCharsets.UTF_8));
    return "v1=" + HexFormat.of().formatHex(out);
  }

  static boolean verify(String secret, String body, long timestamp, String signature, long toleranceS) throws Exception {
    if (Math.abs(System.currentTimeMillis() / 1000 - timestamp) > toleranceS) return false; // replay
    byte[] expected = sign(secret, body, timestamp).getBytes(StandardCharsets.UTF_8);
    return MessageDigest.isEqual(expected, signature.getBytes(StandardCharsets.UTF_8)); // constant time
  }
}`,
          },
        ],
      },
      {
        title: 'A worker: attempt, circuit breaker, retry time',
        language: 'javascript',
        source: `const MAX_ATTEMPTS = 8
const BREAK_AFTER = 5 // failures in a row
const OPEN_MS = 60_000

// Wait before the next attempt: 30 s, 60 s, 120 s... plus up to 20% jitter.
export function nextDelayMs(attempt) {
  const base = 30_000 * 2 ** (attempt - 1)
  return Math.round(base * (1 + Math.random() * 0.2))
}

export async function deliver(task, { circuits, log, retry, dlq, send }) {
  const c = circuits.get(task.endpointId) ?? { failures: 0, openUntil: 0 }
  if (c.openUntil > Date.now()) return retry(task, c.openUntil - Date.now()) // parked, no worker held

  let ok = false
  let status = 0
  try {
    const res = await send(task, AbortSignal.timeout(10_000)) // 10 s timeout
    status = res.status
    ok = status >= 200 && status < 300
  } catch {
    // timeout or connection error: status stays 0
  }
  await log(task, status)

  if (ok) {
    circuits.set(task.endpointId, { failures: 0, openUntil: 0 })
    return 'delivered'
  }
  c.failures += 1
  if (c.failures >= BREAK_AFTER) c.openUntil = Date.now() + OPEN_MS
  circuits.set(task.endpointId, c)

  if (task.attempt >= MAX_ATTEMPTS) return dlq(task) // give up: dead-letter queue
  return retry({ ...task, attempt: task.attempt + 1 }, nextDelayMs(task.attempt))
}`,
        versions: [
          {
            language: 'typescript',
            source: `type Task = { deliveryId: string; endpointId: string; attempt: number }
type Circuit = { failures: number; openUntil: number }

const MAX_ATTEMPTS = 8
const BREAK_AFTER = 5 // failures in a row
const OPEN_MS = 60_000

// Wait before the next attempt: 30 s, 60 s, 120 s... plus up to 20% jitter.
export function nextDelayMs(attempt: number): number {
  const base = 30_000 * 2 ** (attempt - 1)
  return Math.round(base * (1 + Math.random() * 0.2))
}

export async function deliver(
  task: Task,
  d: {
    circuits: Map<string, Circuit>
    log: (t: Task, status: number) => Promise<void>
    retry: (t: Task, delayMs: number) => Promise<void>
    dlq: (t: Task) => Promise<void>
    send: (t: Task, signal: AbortSignal) => Promise<{ status: number }>
  },
) {
  const c = d.circuits.get(task.endpointId) ?? { failures: 0, openUntil: 0 }
  if (c.openUntil > Date.now()) return d.retry(task, c.openUntil - Date.now()) // parked, no worker held

  let status = 0
  try {
    status = (await d.send(task, AbortSignal.timeout(10_000))).status // 10 s timeout
  } catch {
    // timeout or connection error: status stays 0
  }
  await d.log(task, status)

  if (status >= 200 && status < 300) {
    d.circuits.set(task.endpointId, { failures: 0, openUntil: 0 })
    return 'delivered'
  }
  c.failures += 1
  if (c.failures >= BREAK_AFTER) c.openUntil = Date.now() + OPEN_MS
  d.circuits.set(task.endpointId, c)

  if (task.attempt >= MAX_ATTEMPTS) return d.dlq(task) // give up: dead-letter queue
  return d.retry({ ...task, attempt: task.attempt + 1 }, nextDelayMs(task.attempt))
}`,
          },
        ],
      },
      {
        title: 'Receiver: answer fast, dedupe on the event id (SQL)',
        language: 'sql',
        source: `-- The receiver stores each event id it has handled. A repeat inserts 0 rows.
CREATE TABLE handled_events (event_id text PRIMARY KEY, handled_at timestamptz DEFAULT now());

INSERT INTO handled_events (event_id) VALUES ('evt_1QxK9aLm')
ON CONFLICT (event_id) DO NOTHING;
-- 1 row inserted: process the event. 0 rows: a duplicate, so return 200 and skip it.

-- Sender side: the retry scheduler finds tasks that are due, one worker at a time.
SELECT delivery_id FROM deliveries
WHERE status = 'retrying' AND next_attempt_at <= now()
ORDER BY next_attempt_at
LIMIT 100
FOR UPDATE SKIP LOCKED;`,
      },
    ],
    related: ['Webhooks', 'At-least-once delivery', 'Exponential backoff and jitter', 'HMAC signatures', 'Circuit breaker', 'Dead-letter queue', 'Idempotent receivers'],
  },
  simulator,
}
