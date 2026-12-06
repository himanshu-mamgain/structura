import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'A message with no tab open',
      text: 'A web page only runs while its tab is open. Web Push lets a site show a notification anyway, like Studia\'s 11:00 plan. You allow it once, and the site can reach you after that.',
      focus: ['Learner (browser)', 'Notification on screen'],
    },
    {
      title: 'Ask at the right moment',
      text: 'The page asks with Notification.requestPermission(). If you tap Block, the page can never ask again. So good sites ask only after you tap their own button.',
      focus: ['Permission granted?'],
      example: "await Notification.requestPermission()   → 'granted'",
      remember: 'A Block is permanent: ask after a tap, with a reason.',
    },
    {
      title: 'The push service is the relay',
      text: 'Your server never talks to the phone. The browser\'s maker (Google, Mozilla, Apple) keeps one connection to each device. Your server sends to that push service, and it delivers.',
      focus: ['Push Service (FCM, Mozilla, Apple)'],
    },
    {
      title: 'A subscription: an address and two keys',
      text: 'The service worker subscribes and gets back an endpoint URL and two keys, p256dh and auth. The page sends them to your server, which saves them. There is no account or phone number in it.',
      focus: ['Service Worker', 'Push Function (save subscription)', 'Subscriptions DB (push_records)'],
      example: '{ "endpoint": "https://fcm.googleapis.com/fcm/send/dX3k…", "keys": { "p256dh": "BNcR…", "auth": "tBHI…" } }',
    },
    {
      title: 'VAPID proves who is sending',
      text: 'Your site has one VAPID key pair. The browser subscribes with the public key. Every send is signed with the private key, so a stolen subscription alone can\'t be used to spam.',
      focus: ['VAPID Keys (public + private)', 'Sender (web-push library)'],
      remember: 'Never change the VAPID keys: every subscription would break.',
    },
    {
      title: 'Encrypted for one browser',
      text: 'Each message is encrypted with that browser\'s keys, so the push service can\'t read it. That is why there\'s no "send to all": each subscriber needs its own request.',
      focus: ['Sender (web-push library)'],
      example: '161 bytes of text + 103 bytes of encryption = 264 bytes (limit 4,096)',
    },
    {
      title: 'TTL: how long it waits',
      text: 'The push service holds a message while the phone is offline, for up to its TTL (time to live). With a 3-hour TTL, a phone offline for 2 hours still gets it. Offline for 5 hours, it is dropped, and you are not told.',
      focus: ['Push Service (FCM, Mozilla, Apple)'],
      example: 'TTL: 10800   (3 × 60 × 60 seconds)',
    },
    {
      title: 'The worker shows it',
      text: 'The browser wakes your service worker with a push event. It must show a notification. When you tap it, the worker opens the right page.',
      focus: ['Service Worker', 'Notification on screen'],
    },
    {
      title: 'The web-push library',
      text: 'web-push does the encryption, the VAPID signature and the request. Storing subscriptions, scheduling and retries are still yours. Delete a subscription when it answers 404 or 410.',
      focus: ['Sender (web-push library)', 'Timer (pg_cron, every 15 min)'],
      example: 'npx web-push generate-vapid-keys',
      remember: '201 means accepted, not shown.',
    },
  ],
  quiz: [
    {
      question: 'Why can\'t a server send one request to reach all of its 10k subscribers?',
      options: [
        'Push services allow only one request a second',
        'Each message is encrypted with a different browser\'s keys',
        'VAPID tokens work for one subscriber only',
        'Browsers block messages sent to many people',
      ],
      answer: 1,
      why: 'Every subscription has its own p256dh and auth keys, so each subscriber gets a different encrypted body and its own request.',
    },
    {
      question: 'The push service answers 410 Gone. What should the server do?',
      options: [
        'Retry in 5 minutes',
        'Send it again with a longer TTL',
        'Switch to new VAPID keys',
        'Delete the subscription: it will never work again',
      ],
      answer: 3,
      why: '404 and 410 mean the subscription no longer exists, for example after the user cleared the site\'s data. Retrying can\'t help.',
    },
    {
      question: 'A reminder is sent at 11:00 with a 3-hour TTL. The phone is offline until 16:00. What happens?',
      options: [
        'The push service drops it at 14:00, and the server is not told',
        'It shows at 16:00',
        'The server gets 410 at 14:00',
        'It shows the next morning',
      ],
      answer: 0,
      why: 'The TTL ends at 14:00 (11:00 + 3 hours), so the push service drops the message. Web Push gives no delivery report.',
    },
  ],
}

export default lesson
