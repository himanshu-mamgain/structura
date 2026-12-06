import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// The simulator sends one real reminder the way Studia's push functions do: "11:00 · 4 things on
// today's plan", from a timer, through the web-push library, to a browser's push service.
// The numbers are the protocol's: an aes128gcm message adds 103 bytes (a 86-byte header: 16 salt + 4
// record size + 1 key-id length + 65 public key; a 16-byte tag; 1 padding byte), push services must
// accept at least 4,096 bytes (RFC 8030), and the reminder is held for TTL = 10,800 s (3 hours).

const OVERHEAD = 103
const LIMIT = 4096
const TTL_S = 3 * 60 * 60
const SMALL = JSON.stringify({ id: 'plan:2026-12-07:am', title: '11:00 · 4 things on today\'s plan', body: '2 DSA problems, 1 Structura topic, 1 SQL question', url: '/today', tag: 'plan-am' })
const BIG_BYTES = 6144

const DEVICES = ['Android phone (Chrome)', 'Laptop (Chrome)', 'iPhone, in a Safari tab', 'iPhone, added to the Home Screen']
const PERMISSION = ['Allow', 'Block']
const ONLINE = ['Online now', 'Offline for 2 hours', 'Offline for 5 hours']
const SUBSCRIPTION = ['Still valid', 'User cleared the site\'s data']
const PAYLOAD = ['Short reminder (title, text, link)', 'Whole day\'s plan (6 KB)']

const endpointOf = (device: string) =>
  device.startsWith('iPhone')
    ? 'https://web.push.apple.com/QGuQyavXutnMH…'
    : 'https://fcm.googleapis.com/fcm/send/dX3kq9Rs…'
const serviceOf = (device: string) => (device.startsWith('iPhone') ? "Apple's push service" : "Google's push service (FCM)")

const simulator: Simulator = {
  fields: [
    { id: 'device', label: 'Device', options: DEVICES },
    { id: 'permission', label: 'Notification permission', options: PERMISSION },
    { id: 'online', label: 'At 11:00 the device is', options: ONLINE },
    { id: 'subscription', label: 'Subscription', options: SUBSCRIPTION },
    { id: 'payload', label: 'What is sent', options: PAYLOAD },
  ],
  defaults: { device: DEVICES[0], permission: PERMISSION[0], online: ONLINE[1], subscription: SUBSCRIPTION[0], payload: PAYLOAD[0] },
  run(values) {
    const device = DEVICES.includes(values.device) ? values.device : DEVICES[0]
    const allowed = values.permission !== PERMISSION[1]
    const online = ONLINE.includes(values.online) ? values.online : ONLINE[0]
    const gone = values.subscription === SUBSCRIPTION[1]
    const big = values.payload === PAYLOAD[1]
    const steps: Trace['steps'] = []
    const endpoint = endpointOf(device)

    if (device === DEVICES[2]) {
      steps.push({
        text: 'The learner opens the Today page in an ordinary Safari tab on an iPhone and taps "Turn on reminders". On iPhone and iPad, Web Push works only for a site added to the Home Screen (iOS 16.4 or later). In a tab, PushManager doesn\'t exist, so there is nothing to subscribe with.',
        nodes: ['Learner (browser)', 'Permission granted?'],
        data: "'PushManager' in window   → false (Safari tab on iOS)\nThe page shows: \"On an iPhone, add Studia to your Home Screen first (Share → Add to Home Screen), then open it from there.\"",
      })
      return { input: 'iPhone Safari tab → no Web Push; add to the Home Screen first', steps }
    }

    steps.push({
      text: `The learner taps "Turn on reminders". The page asks the browser for permission with Notification.requestPermission(), and the browser shows its own prompt. ${allowed ? 'The learner taps Allow.' : 'The learner taps Block.'}`,
      nodes: ['Learner (browser)', 'Permission granted?'],
      data: `await Notification.requestPermission()   → '${allowed ? 'granted' : 'denied'}'`,
    })
    if (!allowed) {
      steps.push({
        text: 'Permission is "denied", and the page can\'t ask again: browsers show the prompt only once. The learner has to change it in the browser\'s site settings. This is why good sites explain the value first, and ask only after a tap on their own button.',
        nodes: ['Learner (browser)', 'Permission granted?'],
        data: "Notification.permission   → 'denied'\nrequestPermission() now returns 'denied' at once, with no prompt.",
      })
      return { input: `${device} · permission blocked → no subscription`, steps }
    }

    steps.push({
      text: `The page's Service Worker asks the browser to subscribe, passing the site's VAPID public key. The browser registers with ${serviceOf(device)} and returns a subscription: an endpoint URL that only this browser listens on, and two keys (p256dh and auth) for encrypting messages to it.`,
      nodes: ['Service Worker', 'Push Service (FCM, Mozilla, Apple)', 'VAPID Keys (public + private)'],
      data: `reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID_PUBLIC_KEY })\n→ {\n  "endpoint": "${endpoint}",\n  "keys": { "p256dh": "BNcRdreALRFX…(65 bytes)", "auth": "tBHItJI5svbpez7KI4CCXg" }\n}`,
    })
    steps.push({
      text: 'The page sends the subscription, and the texts and times of the next 7 days of reminders, to the Push Function, which saves them in the Subscriptions DB. No progress is sent: only what each notification will say, and when.',
      nodes: ['Learner (browser)', 'Push Function (save subscription)', 'Subscriptions DB (push_records)'],
      data: 'POST /functions/v1/studia-push\n{ "subscription": { … }, "queue": [ { "id": "plan:2026-12-07:am", "at": 1796619600000, "title": "11:00 · 4 things on today\'s plan", "url": "/today" }, … 20 more ] }\n→ 200 { "ok": true, "queued": 21 }',
    })

    const plain = big ? BIG_BYTES : new TextEncoder().encode(SMALL).length
    const encrypted = plain + OVERHEAD
    steps.push({
      text: `At 11:00 the Timer (pg_cron) calls the send function. The Sender (web-push library) finds the reminder due, encrypts it with this browser's two keys (${plain.toLocaleString('en-US')} bytes become ${encrypted.toLocaleString('en-US')}: aes128gcm adds 103), and signs a short token with the VAPID private key so the push service knows who's sending.`,
      nodes: ['Timer (pg_cron, every 15 min)', 'Sender (web-push library)', 'VAPID Keys (public + private)'],
      data: `webpush.sendNotification(subscription, payload, { TTL: ${TTL_S} })\nPOST ${endpoint}\nTTL: ${TTL_S}\nUrgency: normal\nContent-Encoding: aes128gcm\nAuthorization: vapid t=eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9…, k=BOEn6…\nbody: ${encrypted.toLocaleString('en-US')} bytes (encrypted)`,
    })

    if (big && encrypted > LIMIT) {
      steps.push({
        text: `The push service refuses it: ${encrypted.toLocaleString('en-US')} bytes is over the 4,096 bytes push services must accept. Push messages are for a title, a line of text and a link. Send that, and let the page load the full plan when it opens.`,
        nodes: ['Sender (web-push library)', 'Push Service (FCM, Mozilla, Apple)'],
        data: `← 413 Payload Too Large\nweb-push throws WebPushError { statusCode: 413 }`,
      })
      return { input: `${device} · ${encrypted.toLocaleString('en-US')} bytes → 413, too big for a push`, steps }
    }

    if (gone) {
      steps.push({
        text: 'The push service answers 410 Gone: the learner cleared the site\'s data, so this subscription no longer exists. It will never work again, so the send function deletes it. A browser that subscribes again gets a new endpoint.',
        nodes: ['Sender (web-push library)', 'Push Service (FCM, Mozilla, Apple)', 'Subscriptions DB (push_records)'],
        data: '← 410 Gone\ncatch (e) { if (e.statusCode === 404 || e.statusCode === 410) DELETE FROM push_records WHERE key = $1 }',
      })
      return { input: `${device} · subscription gone → 410, deleted`, steps }
    }

    steps.push({
      text: `${serviceOf(device)} answers 201 Created: it has the message. That only means "accepted", not "shown". It can't read the text (it's encrypted), and it now holds the message for up to the TTL, 10,800 s (3 hours).`,
      nodes: ['Sender (web-push library)', 'Push Service (FCM, Mozilla, Apple)'],
      data: `← 201 Created\nLocation: ${endpoint.replace(/send\/.*|QG.*/, '')}…/message/…`,
    })

    if (online === ONLINE[2]) {
      steps.push({
        text: 'The phone was off for 5 hours. The 3-hour TTL ran out at 14:00, so the push service dropped the message. The learner never sees it, and the server is never told. A TTL that long is right for a reminder about today; tomorrow\'s plan is sent separately.',
        nodes: ['Push Service (FCM, Mozilla, Apple)', 'Notification on screen'],
        data: '11:00 accepted · 14:00 TTL ends → dropped · 16:00 phone back online: nothing arrives',
      })
      return { input: `${device} · offline 5 h, TTL 3 h → dropped silently`, steps }
    }

    const when = online === ONLINE[1] ? '13:00, when the phone comes back online' : 'a second later'
    steps.push({
      text: `At ${when}, the push service delivers the message. The browser wakes the Service Worker (even with no tab open), which decrypts it and must show a notification: userVisibleOnly means silent pushes aren't allowed.`,
      nodes: ['Push Service (FCM, Mozilla, Apple)', 'Service Worker', 'Notification on screen'],
      data: `self.addEventListener('push', (e) => {\n  const d = e.data.json()   // ${SMALL.slice(0, 60)}…\n  e.waitUntil(self.registration.showNotification(d.title, { body: d.body, tag: d.tag, data: { url: d.url } }))\n})`,
    })
    steps.push({
      text: 'The learner taps it. The Service Worker\'s notificationclick handler focuses an open tab or opens a new one, at /studia/today: the link is resolved inside the app\'s own folder.',
      nodes: ['Notification on screen', 'Service Worker', 'Learner (browser)'],
      data: "notificationclick → clients.openWindow('https://himanshu-mamgain.github.io/studia/today')",
    })
    return { input: `${device} · ${online.toLowerCase()} → shown${online === ONLINE[1] ? ' at 13:00 (within the 3-hour TTL)' : ''}`, steps }
  },
}

export const webPush: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'web-push',
  title: 'Web Push Notifications',
  blurb: 'How a website sends notifications to a closed browser: service workers, VAPID, encryption and web-push',
  guides: [],
  takeaways: [
    'Web Push has three parties: your server, the browser maker\'s push service (Google, Mozilla, Apple), and the browser\'s service worker that shows the message.',
    'A subscription is an endpoint URL plus two keys; there are no accounts or device tokens, and 404 or 410 means it is gone for good.',
    'VAPID keys identify your site: the browser subscribes with the public key, and every send is signed with the private key.',
    'Every message is encrypted for one browser (aes128gcm), so the push service can\'t read it, and each subscriber needs its own request.',
    'The web-push library does the encryption, the signing and the HTTP call; storing subscriptions, scheduling and retries are yours.',
    'Delivery isn\'t guaranteed: 201 means accepted, a message waiting longer than its TTL is dropped, and iPhones get Web Push only from a Home Screen app.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'browser', label: 'The browser' },
      { id: 'server', label: 'Your server' },
      { id: 'push', label: 'The browser maker' },
    ],
    nodes: [
      { id: 'learner', label: 'Learner (browser)', shape: 'ellipse', color: 'blue', group: null },
      { id: 'perm', label: 'Permission granted?', shape: 'diamond', color: 'violet', group: 'browser' },
      { id: 'sw', label: 'Service Worker', shape: 'rectangle', color: 'violet', group: 'browser' },
      { id: 'screen', label: 'Notification on screen', shape: 'rectangle', color: 'blue', group: 'browser' },
      { id: 'fn', label: 'Push Function (save subscription)', shape: 'rectangle', color: 'violet', group: 'server' },
      { id: 'db', label: 'Subscriptions DB (push_records)', shape: 'rectangle', color: 'green', group: 'server' },
      { id: 'timer', label: 'Timer (pg_cron, every 15 min)', shape: 'rectangle', color: 'orange', group: 'server' },
      { id: 'sender', label: 'Sender (web-push library)', shape: 'rectangle', color: 'orange', group: 'server' },
      { id: 'vapid', label: 'VAPID Keys (public + private)', shape: 'rectangle', color: 'green', group: 'server' },
      { id: 'pushsvc', label: 'Push Service (FCM, Mozilla, Apple)', shape: 'cloud', color: 'violet', group: 'push' },
    ],
    edges: [
      { from: 'learner', to: 'perm', label: 'requestPermission()', dashed: false },
      { from: 'perm', to: 'sw', label: 'granted', dashed: false },
      { from: 'sw', to: 'pushsvc', label: 'subscribe(VAPID public key)', dashed: false },
      { from: 'pushsvc', to: 'sw', label: 'endpoint + keys', dashed: true },
      { from: 'learner', to: 'fn', label: 'subscription + reminders', dashed: false },
      { from: 'fn', to: 'db', label: 'save', dashed: false },
      { from: 'timer', to: 'sender', label: 'every 15 min', dashed: false },
      { from: 'sender', to: 'db', label: 'due reminders', dashed: false },
      { from: 'vapid', to: 'sender', label: 'sign', dashed: true },
      { from: 'sender', to: 'pushsvc', label: 'POST endpoint (encrypted)', dashed: false },
      { from: 'pushsvc', to: 'sw', label: 'deliver within TTL', dashed: false },
      { from: 'sw', to: 'screen', label: 'showNotification()', dashed: false },
      { from: 'screen', to: 'learner', label: 'tap → open page', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'push_subscriptions',
        name: 'push_subscriptions',
        columns: [
          { name: 'endpoint_hash', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'endpoint', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'p256dh', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'auth', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'uuid', pk: false, fk: null, nullable: true, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(user_id): every device of one user'],
      },
      {
        id: 'scheduled_pushes',
        name: 'scheduled_pushes',
        columns: [
          { name: 'id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'endpoint_hash', type: 'text', pk: false, fk: 'push_subscriptions.endpoint_hash', nullable: false, unique: false },
          { name: 'send_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'title', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'body', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'url', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'sent_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(send_at) WHERE sent_at IS NULL: the timer finds what is due'],
      },
    ],
    relations: [{ from: 'push_subscriptions', to: 'scheduled_pushes', kind: 'one-to-many', label: 'receives' }],
  },
  explanation: {
    title: 'Web Push Notifications',
    summary:
      'Web Push lets a website show a notification even when none of its tabs is open. The browser subscribes through its maker\'s push service (Google, Mozilla or Apple) and gets an endpoint URL and two keys. Your server stores them, and when a message is due it encrypts it for that browser, signs it with the site\'s VAPID private key and POSTs it to the endpoint. The push service holds it until the device is online (up to the TTL) and wakes the browser\'s service worker, which shows it. The web-push library does the encryption, signing and sending.',
    sections: [
      {
        heading: 'Overview',
        body: 'Three parties take part:\n- Your server decides what to send and when.\n- The push service, run by the browser\'s maker, delivers messages to devices that are often asleep or offline.\n- The browser\'s service worker (a script the browser keeps for your site) wakes up and shows the notification.\n\nYour server never talks to the device directly: it talks to the push service, which keeps one connection open to each device for every site.\n\nThe example is a real one: Studia\'s 11:00 reminder, "4 things on today\'s plan", sent from a Supabase timer through the web-push library. Try the simulator: block the permission, leave the phone offline past the TTL, clear the site\'s data, or send a 6 KB message.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Ask permission once, at a moment the user understands.\n- Show a reminder at 11:00, 17:00 and 21:30, even with no tab open.\n- Open the right page when the notification is tapped.\n- Forget subscriptions that stopped working.\n\nHow well:\n- No one but the learner\'s browser can read a message, not even the push service.\n- Only this site can send to its subscribers.',
      },
      {
        heading: 'Capacity estimates',
        body: '- One reminder is 161 bytes of JSON; encrypted with aes128gcm it gains 103 bytes (an 86-byte header, a 16-byte tag, 1 padding byte): 264 bytes on the wire.\n- Push services must accept at least 4,096 bytes; a bigger message gets 413 Payload Too Large.\n- 10k subscribers × 3 reminders a day = 30k POST requests a day, each encrypted separately: about 0.35 a second on average, but 10k at once at 11:00. Spread them over the 15-minute window, or send in parallel batches.\n- TTL 10,800 s (3 hours): a phone offline for 2 hours still gets the 11:00 reminder at 13:00; one offline for 5 hours doesn\'t.',
      },
      {
        heading: 'Step by step',
        body: '1. The Learner (browser) taps "Turn on reminders"; Permission granted? is asked with Notification.requestPermission().\n2. The Service Worker subscribes with the VAPID public key; the Push Service (FCM, Mozilla, Apple) returns an endpoint and two keys.\n3. The page sends the subscription and upcoming reminders to the Push Function (save subscription), which stores them in the Subscriptions DB (push_records).\n4. The Timer (pg_cron, every 15 min) runs the Sender (web-push library), which finds what is due.\n5. The sender encrypts each message for its browser, signs it with the VAPID Keys (public + private) and POSTs it to the endpoint.\n6. The push service holds it until the device is online (up to the TTL), then wakes the Service Worker.\n7. The worker shows the Notification on screen; a tap opens the page.',
      },
      {
        heading: 'Components',
        body: '- Learner (browser): the person, and the page that asks permission and subscribes.\n- Permission granted?: the browser\'s one-time prompt: granted, denied, or not asked yet.\n- Service Worker: the site\'s background script; subscribes, receives pushes, shows and handles notifications.\n- Notification on screen: the operating system\'s notification, shown by the service worker.\n- Push Function (save subscription): your endpoint that stores subscriptions and the reminders they should get.\n- Subscriptions DB (push_records): endpoints, keys and queued reminders, keyed by a hash of the endpoint.\n- Timer (pg_cron, every 15 min): wakes the sender on a schedule.\n- Sender (web-push library): encrypts, signs and POSTs each message, and deletes subscriptions that answer 404 or 410.\n- VAPID Keys (public + private): the site\'s key pair; the public half goes to browsers, the private half signs every send.\n- Push Service (FCM, Mozilla, Apple): the browser maker\'s relay; holds messages until the device is online, up to the TTL.',
      },
      {
        heading: 'Key decisions',
        body: '- Ask for permission after a tap on your own button, with a reason ("Get your 11:00 plan"), never on page load: a denial is permanent.\n- Send small messages (title, a line, a link) and let the page fetch the rest.\n- Choose the TTL per message: a reminder for today, 3 hours; a breaking alert, minutes; a weekly digest, a day.\n- Key subscriptions by a hash of the endpoint, and delete them on 404 or 410.\n- Keep one VAPID key pair for good: changing it breaks every subscription.',
      },
      {
        heading: 'Scaling and failure',
        body: '- 429 Too Many Requests: slow down and retry after the Retry-After header.\n- 5xx or a timeout: retry later; the reminder stays due until it is sent or too old.\n- 413: the message is too big; trim it.\n- The browser renews its subscription (pushsubscriptionchange): the service worker re-subscribes and sends the new endpoint.\n- Many subscribers: encryption is per browser, so there\'s no broadcast. Send in parallel batches, or let a queue feed several senders.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- What is a push subscription, and what is in it?\n- Why does a site need VAPID keys?\n- Can the push service read your messages?\n- What happens if the phone is off for a day?\n- How do you know a subscription is dead?\n- Why can\'t you send one request to reach all subscribers?\n- Does Web Push work on an iPhone?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Subscribing, in the page',
        language: 'javascript',
        source: `// Ask only after the learner taps your button: a "Block" can't be asked again.
async function turnOnReminders() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return show('On an iPhone, add the site to your Home Screen first, then open it from there.')
  }
  if ((await Notification.requestPermission()) !== 'granted') return show('Notifications are blocked.')

  const reg = await navigator.serviceWorker.ready
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true, // every push must show a notification
    applicationServerKey: base64UrlToBytes(VAPID_PUBLIC_KEY), // ties the subscription to your site
  })
  // { endpoint, keys: { p256dh, auth } }: send it with the reminders it should get.
  await fetch(PUSH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), queue: upcomingReminders() }) })
}

function base64UrlToBytes(text) {
  const b64 = (text + '='.repeat((4 - (text.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}`,
        versions: [
          {
            language: 'typescript',
            source: `async function turnOnReminders(): Promise<void> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return show('On an iPhone, add the site to your Home Screen first, then open it from there.')
  }
  if ((await Notification.requestPermission()) !== 'granted') return show('Notifications are blocked.')

  const reg = await navigator.serviceWorker.ready
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToBytes(VAPID_PUBLIC_KEY),
  })
  await fetch(PUSH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription: sub.toJSON(), queue: upcomingReminders() }),
  })
}

function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const b64 = (text + '='.repeat((4 - (text.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}`,
          },
        ],
      },
      {
        title: 'The service worker: show it, open the page',
        language: 'javascript',
        source: `// sw.js: runs even with no tab open. The browser wakes it for each push.
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {}
  event.waitUntil(
    self.registration.showNotification(data.title || 'Reminder', {
      body: data.body,
      tag: data.tag, // a newer push with the same tag replaces an unread one
      data: { url: data.url || '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  // Resolve "/today" inside the site's folder (the worker's scope), e.g. /studia/today.
  const url = new URL(event.notification.data.url.replace(/^\\//, ''), self.registration.scope)
  event.waitUntil(self.clients.openWindow(url.href))
})`,
      },
      {
        title: 'Sending, with the web-push library',
        language: 'javascript',
        source: `// npx web-push generate-vapid-keys   → prints the public and private key, once.
import webpush from 'web-push'

webpush.setVapidDetails('mailto:you@example.com', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY)

async function sendDue(record, notice) {
  try {
    // Encrypts for this browser (aes128gcm), signs a VAPID token, POSTs to the endpoint.
    await webpush.sendNotification(record.subscription, JSON.stringify(notice), {
      TTL: 3 * 60 * 60, // seconds the push service may hold it; the library's default is 4 weeks
      urgency: 'normal',
    })
    return 'sent' // 201: accepted, not necessarily shown
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) return 'gone' // delete the subscription
    if (err.statusCode === 413) return 'too-big' // over 4,096 bytes
    return 'retry' // 429 or 5xx: try again next run
  }
}`,
        versions: [
          {
            language: 'java',
            source: `// With the nl.martijndwars:web-push library (and Bouncy Castle for the crypto).
import nl.martijndwars.webpush.*;
import org.bouncycastle.jce.provider.BouncyCastleProvider;

Security.addProvider(new BouncyCastleProvider());
PushService push = new PushService(System.getenv("VAPID_PUBLIC_KEY"), System.getenv("VAPID_PRIVATE_KEY"), "mailto:you@example.com");

String sendDue(Subscription sub, String noticeJson) throws Exception {
  Notification n = new Notification(sub, noticeJson, Urgency.NORMAL, 3 * 60 * 60); // TTL in seconds
  HttpResponse res = push.send(n); // encrypts, signs, POSTs
  int status = res.getStatusLine().getStatusCode();
  if (status == 404 || status == 410) return "gone"; // delete the subscription
  if (status == 413) return "too-big";
  return status == 201 ? "sent" : "retry";
}`,
          },
          {
            language: 'python',
            source: `# With pywebpush.
import json, os
from pywebpush import webpush, WebPushException

def send_due(subscription: dict, notice: dict) -> str:
    try:
        webpush(
            subscription_info=subscription,  # { "endpoint": ..., "keys": { "p256dh": ..., "auth": ... } }
            data=json.dumps(notice),
            vapid_private_key=os.environ["VAPID_PRIVATE_KEY"],
            vapid_claims={"sub": "mailto:you@example.com"},
            ttl=3 * 60 * 60,
        )
        return "sent"
    except WebPushException as e:
        status = e.response.status_code if e.response is not None else None
        if status in (404, 410):
            return "gone"  # delete the subscription
        return "too-big" if status == 413 else "retry"`,
          },
        ],
      },
    ],
    related: ['Notification system', 'Message queue', 'Retry with backoff', 'Job scheduler'],
  },
  simulator,
}
