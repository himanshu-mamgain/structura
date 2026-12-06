import { keyFor, parseQueue, parseSubscription, payload, type PushRecord, upsert } from '../_shared/push.ts'
import { json, preflight } from '../_shared/http.ts'
import { records } from '../_shared/store.ts'
import { sendNotification, vapid } from '../_shared/vapid.ts'

// Structura's push function (was /api/push on Netlify), called by the app (apps/web/src/pwa/push.ts):
//   GET     the public key to subscribe with
//   POST    { subscription, queue, newTopics }  save or update this browser's reminders
//   POST    { subscription, test: true }        push a test notification now
//   POST    { subscription, previousEndpoint }  the browser renewed its subscription
//   DELETE  { endpoint }                        stop, and forget this browser
// Only reminder texts and times arrive here, never progress.

Deno.serve(async (req) => {
  const early = preflight(req)
  if (early) return early
  const keys = vapid()
  if (!keys) return json(req, { error: 'Push is not configured on this site.' }, 503)
  if (req.method === 'GET') return json(req, { publicKey: keys.publicKey })
  if (req.method !== 'POST' && req.method !== 'DELETE') return json(req, { error: 'Method not allowed' }, 405)
  if (Number(req.headers.get('content-length') ?? 0) > 64 * 1024) return json(req, { error: 'Too large' }, 413)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return json(req, { error: 'Expected JSON' }, 400)
  const store = records<PushRecord>('structura')
  const now = Date.now()

  if (req.method === 'DELETE') {
    if (typeof body.endpoint !== 'string') return json(req, { error: 'Expected an endpoint' }, 400)
    await store.delete(keyFor(body.endpoint))
    return json(req, { ok: true })
  }

  const subscription = parseSubscription(body.subscription)
  if (!subscription) return json(req, { error: 'Not a push subscription' }, 400)
  const key = keyFor(subscription.endpoint)

  if (body.test === true) {
    try {
      await sendNotification(subscription, payload({ id: `test:${now}`, kind: 'test', at: now, title: 'Notifications are on', body: 'Structura will remind you here. Tap to open it.', url: '/' }), { TTL: 600 })
      return json(req, { ok: true })
    } catch (error) {
      return json(req, { error: `The push service said ${(error as { statusCode?: number }).statusCode ?? 'no'}.` }, 502)
    }
  }

  if (typeof body.previousEndpoint === 'string') {
    // Same browser, new subscription: carry its reminders over.
    const oldKey = keyFor(body.previousEndpoint)
    const old = await store.get(oldKey)
    if (old) {
      await store.setJSON(key, { ...old, subscription, updatedAt: now })
      await store.delete(oldKey)
    }
    return json(req, { ok: true })
  }

  const record = upsert(await store.get(key), subscription, parseQueue(body.queue, now), body.newTopics !== false, now)
  await store.setJSON(key, record)
  return json(req, { ok: true, queued: record.queue.length })
})
