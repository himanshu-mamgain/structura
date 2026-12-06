# Web Push Notifications

> 💡 **TL;DR**: Web Push lets a website show a notification on your phone or laptop even when none of its tabs is open. Your browser subscribes through its maker's **push service** and gets back an address only it listens on, plus two keys. Your server encrypts each message with those keys, signs it with the site's VAPID (Voluntary Application Server Identification) key, and POSTs it to that address. The push service holds it until the device is online, then wakes the site's **service worker**, which shows it. The `web-push` library does the encrypting, signing and sending for you; everything around it (storing subscriptions, scheduling, retries) is yours.

## What Web Push is

**Web Push** is the browser's version of the notifications that phone apps send. A site asks once for permission. After that it can reach you at 11:00 with "4 things on today's plan", even if the browser was closed all morning.

The problem it solves: a web page only runs while its tab is open. Without Web Push, a site can only tell you something while you are looking at it, or by email or SMS (Short Message Service: a text message). Those cost money, need your address or number, and leave the app.

Three parties take part, and none can skip another:

| Who | What it does | Example |
|---|---|---|
| Your server | Decides what to send and when, encrypts it, signs it | Studia's `studia-push-send` function, run by a timer |
| The push service | Run by the browser's maker. Keeps one connection to each device for all sites, holds messages while the device is offline | Google's FCM (Firebase Cloud Messaging) for Chrome, Mozilla's for Firefox, Apple's for Safari |
| The service worker | A script the browser keeps for your site and can start without a tab. It receives the message and shows it | Studia's `sw.js` |

A **service worker** is a JavaScript file your site registers once. The browser keeps it and can start it in the background for events like a push, then stop it again.

A **push service** is the relay between your server and the device. Your server never connects to a phone directly: phones sleep, change networks and sit behind routers. The browser maker already keeps one connection open to each device, so every site's messages go through it.

## How it works underneath

The whole flow, with Studia's 11:00 reminder as the example:

| Step | Who | What happens |
|---|---|---|
| 1 | Page | You tap "Turn on reminders". The page calls `Notification.requestPermission()` and the browser shows its prompt. You tap Allow. |
| 2 | Service worker | Calls `pushManager.subscribe()` with the site's VAPID public key. |
| 3 | Push service | Creates a subscription and returns it: an endpoint and two keys. |
| 4 | Page → your server | Sends the subscription and the next 7 days of reminder texts. The server saves them. |
| 5 | Timer | At 11:00, the send function finds the reminder that is due. |
| 6 | Your server | Encrypts the text for this one browser, signs a short token, and POSTs it to the endpoint with a TTL (time to live) of 3 hours. |
| 7 | Push service | Answers 201 Created and holds the message until the phone is online. |
| 8 | Service worker | Woken by the browser. Decrypts it and calls `showNotification()`. |
| 9 | You | Tap it. The worker opens `/studia/today`. |

### The subscription

A **subscription** is all your server ever learns about a browser. There is no user account, phone number or device ID in it:

```json
{
  "endpoint": "https://fcm.googleapis.com/fcm/send/dX3kq9Rs…",
  "expirationTime": null,
  "keys": {
    "p256dh": "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    "auth": "tBHItJI5svbpez7KI4CCXg"
  }
}
```

- `endpoint`: the address to POST to. Its host tells you the push service: `fcm.googleapis.com` is Google, `updates.push.services.mozilla.com` is Mozilla, `web.push.apple.com` is Apple. Treat it as a secret: anyone with it and the keys can try to send.
- `p256dh`: the browser's public key on the P-256 curve (a standard elliptic curve), 65 bytes. Your server encrypts to it.
- `auth`: a 16-byte random secret, mixed into the encryption so only this subscription can open the message.

### Encryption: the push service can't read it

Every message is encrypted for one browser using the scheme called `aes128gcm`, from Request for Comments (RFC) 8291, an internet standard. In plain words:

1. Your server makes a new, one-time key pair for this message.
2. It combines its one-time private key with the browser's `p256dh` key. This is ECDH (elliptic-curve Diffie-Hellman: two sides each mix their private key with the other's public key and get the same shared secret). It also mixes in `auth`.
3. From that secret it derives a 16-byte content key and encrypts the text with AES-GCM (Advanced Encryption Standard in Galois/Counter Mode: encryption that also detects tampering).
4. The browser repeats step 2 with its private key and gets the same secret, so it can open the message.

The push service sees only bytes. This is why there is no "send to everyone" call: each subscriber has its own keys, so each one needs its own encrypted copy and its own request.

**What encryption adds to the size.** The encrypted body has an 86-byte header (16-byte salt + 4-byte record size + 1-byte key length + 65-byte one-time public key), a 16-byte tag, and 1 padding byte: 86 + 16 + 1 = 103 bytes more than your text. Push services must accept at least 4,096 bytes of body (RFC 8030), so your text can be up to 4,096 − 103 = 3,993 bytes. Studia's reminder is 161 bytes of JSON, so it goes out as 161 + 103 = 264 bytes.

### VAPID keys: who is sending

**VAPID** (Voluntary Application Server Identification, RFC 8292) is how the push service knows a message comes from the site the browser subscribed to.

- You make one key pair once. The public key (65 bytes, base64url text of 87 characters) goes into the page. The private key (32 bytes, 43 characters) stays on the server as a secret.
- The browser subscribes with the public key. The push service ties the subscription to it.
- Every send carries a short token signed with the private key: a JWT (JSON Web Token: a small signed JSON object) signed with ES256 (the elliptic-curve signature on P-256). It says which push service it's for (`aud`), when it expires (`exp`, at most 24 hours ahead) and how to contact you (`sub`, a `mailto:` or `https:` address).
- A message signed with any other key is refused with 403 Forbidden. So a stolen subscription alone isn't enough to send to someone.

The header looks like this:

```http
POST /fcm/send/dX3kq9Rs… HTTP/1.1
Host: fcm.googleapis.com
TTL: 10800
Urgency: normal
Content-Encoding: aes128gcm
Authorization: vapid t=eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL2ZjbS5nb29nbGVhcGlzLmNvbSIsImV4cCI6MTc5NjY2MjgwMCwic3ViIjoibWFpbHRvOnlvdUBleGFtcGxlLmNvbSJ9.…, k=BOEn6…
```

`TTL: 10800` is 10,800 seconds = 3 hours (3 × 60 × 60). `Urgency` can be `very-low`, `low`, `normal` or `high`: a phone saving battery may hold low-urgency messages until it wakes for something else.

**Never change your VAPID keys.** Every subscription is tied to the old public key. New keys mean every browser must subscribe again, and the old subscriptions answer 403 until you delete them.

### What the push service answers

| Status | Meaning | What your server does |
|---|---|---|
| 201 Created | Accepted and queued. Not "shown". | Mark it sent |
| 400 Bad Request | A header is wrong | Fix the code |
| 403 Forbidden | The VAPID signature doesn't match the subscription's key | Check your keys |
| 404 Not Found / 410 Gone | The subscription no longer exists (permission removed, site data cleared, browser reinstalled) | Delete it. It will never work again |
| 413 Payload Too Large | Body over the limit | Send less: a title, a line, a link |
| 429 Too Many Requests | You are sending too fast | Wait for `Retry-After`, then retry |
| 5xx | The push service has a problem | Retry later |

### TTL: how long it waits

The **TTL** (time to live) is how many seconds the push service may hold a message while the device is offline. One example, the 11:00 reminder with `TTL: 10800`:

| Phone | What happens |
|---|---|
| Online | Shown within about a second |
| Offline 11:00 to 13:00 (2 hours) | Shown at 13:00: 2 hours is inside the 3-hour TTL |
| Offline 11:00 to 16:00 (5 hours) | Dropped at 14:00, when the TTL ends. Your server is never told |

Choose the TTL per message. A one-time code: 60 seconds (it is useless later anyway). Today's plan: a few hours. `TTL: 0` means "now or never": delivered only if the device is reachable right away.

### The service worker shows it

The browser wakes your service worker with a `push` event. With `userVisibleOnly: true` (required by Chrome and Safari) each push **must** show a notification. Push without one and Chrome shows its own "This site has been updated in the background" message instead; Safari may cancel the subscription after a few silent pushes.

```javascript
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {}
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag, // same tag = replace the unread one, not stack a second
      data: { url: data.url },
    }),
  )
})
```

`event.waitUntil()` keeps the worker alive until the notification is shown; without it the browser may stop the worker halfway.

## The web-push library

**web-push** is the most-used Node.js library for sending Web Push (`npm install web-push`, MIT licence). It does step 6 of the flow for you: the encryption, the VAPID token and the HTTP request. It also has a command line, which is what `npx web-push` runs.

### What `npx web-push` does

`npx` runs a package's command without installing it for good. The two commands you will use:

```bash
# Once per site: make the VAPID key pair. Prints a public and a private key.
npx web-push generate-vapid-keys

# Test one send from the terminal, with a subscription you copied from the browser.
npx web-push send-notification \
  --endpoint="https://fcm.googleapis.com/fcm/send/dX3kq9Rs…" \
  --key="BNcRdreALRFX…" --auth="tBHItJI5svbpez7KI4CCXg" \
  --payload='{"title":"Test","body":"Hello"}' \
  --vapid-subject="mailto:you@example.com" \
  --vapid-pubkey="BOEn6…" --vapid-pvtkey="…" --ttl=60
```

`generate-vapid-keys` is run once. The public key goes into your page's code (or a public build setting); the private key goes into your server's secrets. Never into a repository.

### Using it in code

This is the shape of every send function: set the keys once, then one `sendNotification` per subscription, and sort the errors by status code.

```javascript
import webpush from 'web-push'

webpush.setVapidDetails('mailto:you@example.com', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY)

async function sendOne(subscription, notice) {
  try {
    await webpush.sendNotification(subscription, JSON.stringify(notice), { TTL: 3 * 60 * 60, urgency: 'normal' })
    return 'sent'
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) return 'gone'
    if (err.statusCode === 413) return 'too-big'
    return 'retry'
  }
}
```

`TTL: 3 * 60 * 60` is 10,800 seconds (3 hours). `err.statusCode` is the push service's answer; web-push throws a `WebPushError` for anything that isn't 2xx (a status from 200 to 299).

### Where it's used

In Studia, Structura and DSA (data structures and algorithms) Atlas, each push send function is a Supabase Edge Function (a small server function that runs on Deno) that imports `npm:web-push@3.6.7`:

- `studia-push-send` sends the 11:00, 17:00 and 21:30 plan reminders.
- `structura-push-send` announces new topics.
- `dsa-atlas-reminders` sends the hourly review reminders.

A real bug from setting these up: the first sends failed with "Vapid subject is not a valid URL", because the secret held a bare email address. web-push checks that the subject is a `mailto:` or `https:` address. The fix was to add `mailto:` in code when it's missing.

### Its drawbacks

| Drawback | Why it matters | What to do |
|---|---|---|
| One request per subscriber | 10k subscribers = 10k encryptions and 10k HTTP requests. There's no broadcast or topic send | Send in parallel batches (for example 50 at a time), spread over minutes, or use a queue with several workers |
| No storage, scheduling or retries | It sends one message and returns. Who to send to, when, and what to do on 429 or 5xx is all your code | A table of subscriptions, a timer, and a retry rule (see [retries with backoff](/?topic=retry-backoff&read)) |
| Default TTL is 4 weeks | A reminder for 11:00 could show up next Tuesday | Always pass a `TTL` |
| Delivery isn't confirmed | 201 means the push service took it. You never learn if it was shown or tapped | Report taps from `notificationclick` to your own analytics |
| Node.js crypto | It uses Node's `crypto` and `https` modules. It runs on Node and on Deno through `npm:`; on runtimes without them (some edge workers) it fails | Use the runtime's Node compatibility, or a Web Crypto library such as `@block65/webcrypto-web-push` |
| Errors are exceptions | Every 404/410/413/429 is a thrown error, easy to swallow in a `catch` that logs and moves on | Branch on `err.statusCode` and delete dead subscriptions |
| Only Web Push | It can't send to native apps. A native iOS app needs APNs (Apple Push Notification service), an Android app needs FCM's own API | A notification service that picks the channel per device |

Libraries with the same job exist in other languages: `pywebpush` (Python), `nl.martijndwars:web-push` (Java), `webpush-go` (Go). All follow the same three steps.

## iPhone and iPad

Web Push works on iPhone and iPad from iOS 16.4 (iOS is Apple's phone operating system), with one big rule: only for a site **added to the Home Screen** (Share → Add to Home Screen) and opened from there. In an ordinary Safari tab, `PushManager` doesn't exist.

So an iPhone user must: open the site, add it to the Home Screen, open it from the icon, then tap your button. Your page should check for `PushManager` and, if it's missing on an iPhone, show those steps instead of a button that does nothing.

## What it costs and where it stops

- **Money:** sending is free. Google, Mozilla and Apple don't charge for their push services. You pay only for your own server and database.
- **Size:** about 4 KB (4,096 bytes) per message. Send a title, one line and a link; let the page load the rest.
- **Rate:** push services slow down senders that send too much (429). There is no published fixed number; plan for it.
- **No guarantee:** a message can be dropped (TTL ran out, phone off, battery saver), and you aren't told.
- **No silent data pushes:** every push must show something. For data sync without a notification, use a native app.
- **Permission once:** if the user taps Block, the page can never ask again. Only the user can undo it, in the browser's site settings.

## How to choose

| You need | Use | Why |
|---|---|---|
| A website or installed web app to reach users with no tab open | Web Push | Free, no app store, works on Chrome, Firefox, Edge and Safari |
| A native iOS or Android app | APNs or FCM directly | Web Push is for browsers only |
| Something the user must not miss (a bank alert, a one-time code) | SMS or email as well | Web Push can be dropped or blocked |
| Updates only while the page is open | WebSockets or SSE (Server-Sent Events) | Faster, no permission prompt, see [WebSockets](/?topic=websocket-scaling&read) |
| Many channels with preferences and retries | A [notification system](/?topic=notification-system&read) | Web Push becomes one channel inside it |
| Sending from Node or Deno | The `web-push` library | Saves writing the encryption and VAPID code yourself |

A simple rule: use Web Push for "nice to know now" messages to a web app. Back it up with email for anything that must arrive.

## ⚠️ Critical Mistakes

1. **Asking for permission when the page loads.** Most people tap Block on a prompt they didn't ask for, and a Block is permanent. Ask after a tap on your own button that says what they'll get.
2. **Keeping dead subscriptions.** Every 404 or 410 means the subscription will never work again. Not deleting it wastes a request on every send, forever.
3. **Forgetting the TTL.** web-push's default is 4 weeks: a stale reminder appears days later. Set it for every message.
4. **Putting the whole message in the push.** Over 4 KB gets 413. Send a short notice and a link.
5. **Pushing without showing a notification.** With `userVisibleOnly`, a silent push gets a generic browser message, and Safari may cancel the subscription.
6. **Changing the VAPID keys.** Every existing subscription stops working. Keep one pair for the life of the site.
7. **Putting the VAPID private key in the page or the repository.** Anyone with it can sign sends as your site. It belongs in server secrets only.
8. **Opening the wrong address on tap.** A site in a sub-folder (`/studia/`) must resolve the notification's link inside the worker's scope, or the tap opens the site root.
9. **Expecting it in an iPhone Safari tab.** It only works from the Home Screen.

## Interview Q&As

These were reported in real interviews. They ask for a whole notification system; Web Push is the browser channel inside it, and these answers focus on that part. The first asks for an LLD (low-level design: the classes and interfaces, not the servers).

**Q: design LLD of Notification Service. The notification will be sent to multiple platform such as SMS,WHATSAPP,PUSH notification** ([Adobe, LeetCode Discuss](https://leetcode.com/discuss/post/6789642/))

A: Make one `Channel` interface with `send(recipient, message)`, and one class per channel: `SmsChannel`, `WhatsAppChannel`, `WebPushChannel`. A `NotificationService` looks up the user's preferences and calls each channel. `WebPushChannel` holds the user's subscriptions (endpoint + keys), sends one encrypted request per subscription with a TTL, and deletes any that answer 404 or 410. The interviewer then asked about tracking: a push answers 201 when accepted, not when seen, so track taps with a `notificationclick` handler that reports to your server. Say this in the interview: "Each channel is a strategy behind one interface, and the push channel owns its own cleanup of dead subscriptions."

**Q: design a notification service that supports email, SMS, and push notifications** ([PhonePe, LeetCode Discuss](https://leetcode.com/discuss/post/5789558/))

A: Producers put a notification on a queue; a router reads the user's preferences and puts one job per channel on that channel's queue; each channel has its own workers and retry rules. For push, store subscriptions per user (a user with a phone and a laptop has 2). Workers send through `web-push` (or FCM/APNs for native apps), retry 429 and 5xx with backoff, and never retry 404/410. Pick the TTL from the message type: a payment alert 1 hour, an offer 1 day. Say this: "Push delivery is best-effort, so anything critical also goes by SMS or email."

**Q: Design a Multi-Channel Notification System** ([Replit, PracHub](https://prachub.com/interview-questions/design-a-multi-channel-notification-system-4))

A: The report asks for stable IDs for the logical notification and for each channel delivery, and to recheck rules at send time, since a scheduled notification accepted yesterday may no longer be allowed. For Web Push: give each delivery an ID like `notif-881:push:<endpoint hash>`, so a retry after a timeout doesn't send twice. Before sending, check the user's preferences again and that the subscription still exists. Store the push service's status per delivery (201, 410, 429) so support can see why one didn't arrive.

**Q: Design Emergency Notification System** ([Fora Travel, PracHub](https://prachub.com/interview-questions/design-emergency-notification-system))

A: The report lists mobile push, SMS, email, voice call and web banner. Web Push fits the "web banner" part for people who allowed it, with `Urgency: high` and a short TTL (minutes: an hour-old evacuation alert is harmful). But it is not enough alone: it can be blocked, dropped or delayed. Send on every channel at once, and use SMS or voice for anyone who hasn't confirmed. 100k recipients means 100k encrypted push requests, so fan out across many workers.

Follow-ups interviewers push with:

**Q: Why can't you send one request to reach every subscriber?**

A: Each message is encrypted with that browser's own keys (`p256dh` and `auth`), so each subscriber needs a different body. Web Push has no topics. For 10k subscribers, that's 10k requests; at 50 in parallel, each taking about 100 ms, it takes about 20 seconds (10k ÷ 50 × 0.1 s).

**Q: Can the push service read your messages?**

A: No. The body is encrypted with aes128gcm for one browser. The push service sees the endpoint, the size, the TTL and your VAPID public key, not the text.

**Q: What if the phone is off for a day?**

A: The push service holds the message for its TTL. If the TTL is 3 hours, the message is dropped after 3 hours and you aren't told. Use a TTL that matches how long the message stays useful.

**Q: What stops someone who stole a subscription from spamming the user?**

A: VAPID. The subscription is tied to your public key, and every send must carry a token signed by your private key. Without it, the push service answers 403.

**Q: How would you test it?**

A: Unit-test the send function with a fake `sendNotification` that returns 201, 410, 413 and 429, and check what happens to each subscription. End to end, subscribe a real browser, copy its subscription, and send with `npx web-push send-notification`.

## Related topics

- [Notification system](/?topic=notification-system&read): Web Push as one channel among email, SMS and native push.
- [Distributed job scheduler](/?topic=job-scheduler&read): the timer that decides when each reminder is due.
- [Retries with backoff](/?topic=retry-backoff&read): what to do with 429 and 5xx answers.
- [WebSockets vs HTTP](/?topic=websocket-scaling&read): live updates while the page is open.

## Sources

- [RFC 8030: Generic Event Delivery Using HTTP Push](https://www.rfc-editor.org/rfc/rfc8030)
- [RFC 8291: Message Encryption for Web Push](https://www.rfc-editor.org/rfc/rfc8291)
- [RFC 8292: Voluntary Application Server Identification (VAPID) for Web Push](https://www.rfc-editor.org/rfc/rfc8292)
- [MDN: Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API)
- [web-push on GitHub](https://github.com/web-push-libs/web-push)
- [WebKit: Web Push for Web Apps on iOS and iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

## Why This Matters

Most web apps that want users to come back need a way to reach them when the tab is closed. Web Push is free and works on every major browser, but it hides real design choices: per-subscriber encryption means no broadcast, TTL means messages can vanish, and dead subscriptions must be cleaned up. Knowing what the push service does, and what the `web-push` library does and doesn't do, lets you design the notification channel in an interview and build it at work.
