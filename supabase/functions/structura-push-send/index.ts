import { afterSend, dueNotices, freshTopics, isGone, newTopicsNotice, payload, type PushRecord, type QueuedNotice, type TopicSummary } from '../_shared/push.ts'
import { fromTimer } from '../_shared/http.ts'
import { meta, records } from '../_shared/store.ts'
import { sendNotification, vapid } from '../_shared/vapid.ts'

// Every 15 minutes (a pg_cron timer, see the studia repo's migration): sends each subscribed browser
// the reminders that have come due, and announces topics added since the last run. Topics come from
// the live site's /topics.json (written at build time).

const SITE = (Deno.env.get('STRUCTURA_URL') ?? 'https://himanshu-mamgain.github.io/structura').replace(/\/$/, '')

Deno.serve(async (req) => {
  if (!fromTimer(req)) return new Response('Not allowed', { status: 401 })
  if (!vapid()) return new Response('Push is not set up', { status: 503 })
  const store = records<PushRecord>('structura')
  const remembered = meta('structura')
  const now = Date.now()

  // New topics: compared with what was announced before. The first run only remembers.
  let fresh: TopicSummary[] = []
  try {
    const response = await fetch(`${SITE}/topics.json`, { headers: { 'Cache-Control': 'no-cache' } })
    if (response.ok) {
      const topics = (await response.json()) as TopicSummary[]
      const announced = await remembered.get<string[]>('announced')
      fresh = announced ? freshTopics(topics, announced) : []
      if (!announced || fresh.length) await remembered.setJSON('announced', topics.map((t) => t.id))
    }
  } catch {
    // No topic list this time: try again next run.
  }
  const broadcast = fresh.length ? newTopicsNotice(fresh, now) : null

  let count = 0
  let sentCount = 0
  for await (const { key, record } of store.all()) {
    count++
    const due: QueuedNotice[] = [...dueNotices(record, now), ...(broadcast && record.newTopics ? [broadcast] : [])]
    if (!due.length) continue
    const sent: string[] = []
    let gone = false
    for (const notice of due) {
      try {
        // Held by the push service for up to 6 hours if the phone is offline.
        await sendNotification(record.subscription, payload(notice), { TTL: 6 * 60 * 60 })
        sent.push(notice.id)
      } catch (error) {
        if (isGone((error as { statusCode?: number }).statusCode)) {
          gone = true
          break
        }
        // Anything else may be temporary: it stays due and is retried next run.
      }
    }
    if (gone) await store.delete(key)
    else await store.setJSON(key, afterSend(record, sent, now))
    sentCount += sent.length
  }
  const summary = `structura-push-send: ${count} subscriptions, ${sentCount} sent${fresh.length ? `, announced ${fresh.map((t) => t.id).join(', ')}` : ''}`
  console.log(summary)
  return new Response(summary)
})
