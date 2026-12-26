# Feature Flags

> 💡 **TL;DR**: A **feature flag** (also called a feature toggle) is an if-statement whose answer comes from a setting you can change while the app runs. The code for a new feature ships turned off. Then you switch it on for your team, for 1% of users, for 10%, for everyone, and you can switch it off again in about a second if it breaks. No deploy is needed for any of those steps. The design rests on three ideas: check the flag **inside the app** from rules kept in memory, choose users with a **stable hash** so each user always sees the same thing, and **push** changes to servers so a kill switch is fast.

## What it is, and what problem it solves

A **deploy** puts new code on your servers. A **release** shows that code to users. Without flags these are one event: the moment the code is deployed, every user gets it. If it is broken, the only way back is another deploy, which can take 10 to 30 minutes while users keep hitting the bug.

A feature flag splits the two. The new code is deployed but wrapped in a check:

```js
if (flags.isOn('new-checkout', user)) {
  showNewCheckout()
} else {
  showOldCheckout()
}
```

The answer to `isOn` comes from a **flag service**, a small system that stores each flag's rules. A product manager or on-call engineer changes the rules from a web page (the **dashboard**). This gives you:

- **Gradual rollout.** Turn the feature on for 1% of users, watch the error rate, then 10%, 50%, 100%.
- **Targeting.** Show it first to your own staff, to users in one country, or to paying customers.
- **A kill switch.** One flag that turns a feature off fast, without a deploy, when it misbehaves.
- **Experiments.** Show version A to half the users and version B to the other half, and compare results (an A/B test).

What would you do without it? You would use long-lived branches, big-bang releases and rollbacks by redeploy. Each release becomes risky, so teams release less often, and each release is bigger.

## At a glance

| Idea | What it means | Number in our example |
|---|---|---|
| Flag key | The name of the flag in code | `new-checkout` |
| Rule | One condition checked in order; the first match decides | 4 rules: kill switch, allow list, country, rollout |
| Bucket | A number from 0 to 9,999 given to each user for each flag | user `u_2077` has bucket 462 |
| Rollout percentage | Share of users who get the feature, as buckets below a limit | 10% = buckets 0 to 999 |
| Kill switch | A master off switch, checked first | `enabled: false` |
| SDK (software development kit) | A library inside your app server that keeps the rules and answers flag checks | one per server |
| Push | The service sends each change to servers over an open connection | arrives in about 0.5 s |
| Poll | Servers ask for changes on a timer | every 30 s = up to 30 s late |
| Exposure event | A record of which user saw which value | sampled and batched |

## How it works underneath

### The two planes

Think of the system in two halves.

- The **control plane** is where people change flags: the dashboard, the flag service, the database (the **flag store**) and the audit log. It can be slow and can go down for a while without hurting users.
- The **data plane** is where users are served: your app servers with the SDK inside. It must be fast and must never fail because the control plane failed.

The SDK is the bridge. When a server starts, the SDK downloads all rules for all flags from the flag service (in our example, 2,000 flags × about 1 KB = about 2 MB) and keeps them in memory. After that, `isOn` is a function call in the same process. No network is involved.

### Why check locally

Suppose every `isOn` called the flag service over the network. A network call within one data centre takes about 2 ms. A page that checks 20 flags would wait 20 × 2 ms = 40 ms. At 1 million checks a second, the flag service would be the busiest, and most fragile, system you own. If it stopped, every request would fail or slow down.

With local evaluation, a check takes microseconds, and the flag service can be down for an hour: servers still answer from the last rules they received. The cost is that rules take a moment to reach servers, which is the next section.

The exception is a browser or phone app. You should not send all rules (including other users' emails or secret targeting) to a browser. For those clients, the app server evaluates the flags for that one user and sends back only the results, such as `{"new-checkout": true}`.

### The rules, in order

For each check, the **evaluator** (the code that applies the rules) goes through the rules from top to bottom and stops at the first one that matches:

| Order | Rule | Question it asks | Example |
|---|---|---|---|
| 1 | Kill switch | Is the flag enabled at all? If not, answer off. | `enabled: false` |
| 2 | Allow list | Is this user id on the list? If so, answer on. | `u_0001`, `u_0002` (our own staff) |
| 3 | Targeting rule | Does an attribute match? If so, answer on. | country is `IN` |
| 4 | Rollout | Is the user's bucket below the limit? If so, answer on. | bucket < 1000 for 10% |
| 5 | Default | Nothing matched. | off |

The kill switch is first so that nothing, not even the allow list, can override an emergency off.

### Buckets: the same user, the same answer

How do you give a feature to "10% of users"? Choosing at random on each request is wrong: the same user would see the new page on one request and the old page on the next. Storing a list of who is in the 10% works, but needs a database lookup per check.

The standard answer is a **hash**: a function that turns any text into a number, always the same number for the same text. The evaluator computes:

`bucket = hash("new-checkout:" + userId) mod 10000`

(`mod` is the remainder after division.) The result is a number from 0 to 9,999. A rollout of 10% means "on if the bucket is below 1,000", because 1,000 is 10% of 10,000. In our example the hash is **FNV-1a** (a simple, fast hash). Real products use other hashes, for example SHA-1 (a secure hash) or murmur3 (a fast hash), but the idea is the same.

Real values from our simulator:

| User | Text hashed | Bucket | 10% (below 1,000) | 25% (below 2,500) |
|---|---|---|---|---|
| `u_2077` | `new-checkout:u_2077` | 462 | on | on |
| `u_5530` | `new-checkout:u_5530` | 3059 | off | off |
| `u_1042` | `new-checkout:u_1042` | 6245 | off | off |
| `u_8815` | `new-checkout:u_8815` | 9996 | off | off |

Two properties follow:

1. **Stable.** Every server computes the same bucket for the same user, with no shared state. The user sees the same page on every request and every device.
2. **Sticky when you raise the rollout.** Buckets below 1,000 are also below 2,500. So everyone on at 10% is still on at 25%. We checked this over 100k users: 10,045 were on at 10%, 25,018 at 25%, and all 10,045 stayed on. Nobody flips off because you widened the rollout.

Why is the flag key part of the hash? If you hashed only the user id, the same 10% of users would be the first group for every flag. Those users would take every risky change, and their results could not be compared fairly. Putting `new-checkout` in the text gives each flag its own shuffle.

### Getting changes to the servers

Local rules are only useful if changes arrive quickly. There are two ways.

| Method | How it works | Delay for 500 servers | Cost |
|---|---|---|---|
| Poll | Each server asks "anything new since version 41?" on a timer | up to the timer: 30 s (15 s on average) | 500 ÷ 30 s = about 16.7 requests a second |
| Push | Each server keeps one connection open, and the service sends changes down it. SSE (server-sent events, a one-way stream over HTTP) is a common choice | about 0.5 s | 500 open connections |

The delay matters most for a kill switch. In our example, 5k requests a second hit a bad release that is on for 10% of users. The number of requests that still use the bad code after you press the switch is: requests a second × share on × delay.

| Delivery | Calculation | Bad requests after the click |
|---|---|---|
| Push | 5,000 × 0.10 × 0.5 s | 250 |
| Poll every 30 s (worst case) | 5,000 × 0.10 × 30 s | 15,000 |

Most real systems push, and also poll slowly (for example every 60 s) as a backup in case a push is lost. A message carries a **version number**. The SDK ignores any message whose version is not newer than the one it has, so repeated or out-of-order messages do no harm.

## One example from start to end

At 10:00, the team deploys the new checkout code, flag off. At 10:05, the flag owner sets the rollout to 10%.

| Step | What happens |
|---|---|
| 1 | Owner sets `new-checkout` rollout to 10% in the dashboard. |
| 2 | The flag service checks the change, saves version 42 in the flag store, and writes the audit log: who, what, when. |
| 3 | The service publishes version 42 on the update stream. 500 servers have the new rules in about 0.5 s. |
| 4 | User `u_2077` (US) requests `/checkout`. The app server calls `variation("new-checkout", user)`. |
| 5 | The evaluator checks: enabled yes; allow list no; country US is not `IN`; bucket 462 < 1,000, so on. |
| 6 | The user gets the new checkout. An exposure event is queued. |
| 7 | User `u_1042` requests it: bucket 6245 ≥ 1,000, so off, and gets the old page. |
| 8 | At 10:30 the error rate looks good. The owner raises the rollout to 25%. `u_2077` is still on. |
| 9 | At 10:40 errors spike. The on-call engineer flips the kill switch: version 43, `enabled: false`. Within 0.5 s every server serves the old checkout to everyone. |

## Code you can run

The first block is the evaluator. It hashes the text with FNV-1a (a loop that mixes each character into a 32-bit number), then applies the rules in order. `cfg.rolloutPct * 100` turns a percentage into a bucket limit: 10% becomes 1,000.

```js
function fnv1a(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}
const bucket = (flag, userId) => fnv1a(`${flag}:${userId}`) % 10000

export function isOn(flag, user, cfg) {
  if (!cfg.enabled) return false
  if (cfg.allow.includes(user.id)) return true
  if (cfg.countries.includes(user.country)) return true
  return bucket(flag, user.id) < cfg.rolloutPct * 100
}

const cfg = { enabled: true, allow: ['u_0001'], countries: ['IN'], rolloutPct: 10 }
console.log(bucket('new-checkout', 'u_2077')) // 462
console.log(isOn('new-checkout', { id: 'u_2077', country: 'US' }, cfg)) // true
console.log(isOn('new-checkout', { id: 'u_1042', country: 'US' }, cfg)) // false
```

The second block is the SDK's update loop. It loads the rules once, listens on a stream, and also polls every 60 s as a backup. It keeps the old rules if anything fails, so a flag service outage never reaches users. `next.version > rules.version` drops old or repeated messages.

```js
let rules = { version: 0, flags: {} }

async function load() {
  const res = await fetch(`${FLAG_URL}/rules?since=${rules.version}`)
  if (res.ok) rules = await res.json()
}

export async function start() {
  await load().catch(() => {})
  const es = new EventSource(`${FLAG_URL}/stream`)
  es.addEventListener('put', (e) => {
    const next = JSON.parse(e.data)
    if (next.version > rules.version) rules = next
  })
  setInterval(() => load().catch(() => {}), 60_000)
}
```

## How to choose

| Question | Choose | Why |
|---|---|---|
| Server code, many checks a second | Local evaluation in an SDK | Microseconds and survives an outage |
| Browser or mobile app | Evaluate on the server, send results | Do not leak rules or other users' data |
| Kill switch must act in seconds | Push (stream) with a slow poll backup | Poll alone is up to the whole interval late |
| Small team, a few flags | A config file or environment variable | A flag service is more than you need |
| Same user must see the same thing | Hash of flag key and user id | Stable and needs no storage |
| Users who are not logged in | Hash of a device or cookie id | There is no user id to hash |
| Experiment with measured results | Add exposure events and a fixed split | You must know who saw what |
| Build or buy | Buy (LaunchDarkly, Unleash, GrowthBook, Flagsmith) for large teams, build for simple needs | Targeting UI, audit and SDKs are a lot of work |

## ⚠️ Critical Mistakes

1. **Calling the flag service on every check.** It adds a network wait to every request and makes the flag service a single point of failure. Keep rules in memory.
2. **No safe default.** If the SDK has never loaded rules (a new server, an outage), `isOn` must return a value you chose in code, usually the old behaviour.
3. **Random choice per request.** The same user sees the feature appear and vanish. Use a hash of a stable id.
4. **Leaving the flag key out of the hash.** The same 10% of users become the guinea pigs for every flag.
5. **Never deleting flags.** Each flag is another code path and another case to test. Give every flag an owner and an expiry date, and remove it once it is at 100%.
6. **No audit log.** When something breaks at 3 a.m., "who changed what" is the first question.
7. **Sending all rules to browsers.** Targeting rules can contain emails and internal names. Evaluate on the server.
8. **Testing only with the flag on.** The off path is still your fallback during a kill switch. Test both.
9. **Flags that depend on flags.** Two flags that only work together can reach a state nobody tested. Keep them independent where you can.

## Interview Q&As

**Q: Design a Feature Flag Service with Percentage Rollouts and Allow/Block Lists** ([Stripe, PracHub](https://prachub.com/interview-questions/design-a-feature-flag-service-with-percentage-rollouts-and-allow-block-lists))

A: Split into a control plane (dashboard, flag service, store, audit log) and a data plane (SDK in each app server). The SDK downloads all rules (about 2 MB for 2,000 flags) and checks locally. Rules run in order: block list (off) and allow list (on) first, then the rollout bucket `hash(flag + user) mod 10000 < pct × 100`. Changes reach servers by push in about 0.5 s with a slow poll as backup. Say this in the interview: "checks never leave the process, and users are bucketed by hash so they stay in the same group."

**Q: Design a Feature-Flag Evaluation System** ([CVS Health (a US health-care company), PracHub](https://prachub.com/interview-questions/design-a-feature-flag-evaluation-system))

A: Define the precedence in writing: kill switch, then allow list, then targeting rules, then percentage, then default. Evaluation is a pure function of the config snapshot and the user, so it is easy to test: same inputs, same output. Keep the snapshot versioned, so you can say which version made a decision. Say this in the interview: "the evaluator has no side effects, and the default value is part of the call."

**Q: Design a frontend shopping cart and feature flags** ([Disney, PracHub](https://prachub.com/interview-questions/design-a-frontend-shopping-cart-and-feature-flags)) (a close variant: it is about a front end, not the flag service)

A: On the front end, ask your own server for the flags of the current user once per page load (or per session) and cache the result, instead of shipping all rules. Gate each UI part by key, with a default that shows the old behaviour. Keep the cart state independent of flags, so turning a flag off does not lose items. Say this in the interview: "the browser gets answers, not rules."

**Q: Design feedback and feature rollout platform** ([Amazon, PracHub](https://prachub.com/interview-questions/design-feedback-and-feature-rollout-platform)) (a close variant: it combines rollouts with user feedback)

A: Use cohorts (groups such as "beta users") as targeting rules, and roll out in stages: staff, 1%, 10%, 50%, all. Tie feedback and metrics to the flag value through exposure events, so you can compare the "on" group with the "off" group before widening. Say this in the interview: "no stage widens until the metrics for the previous stage look good."

**Q: Why does the SDK check locally and not call the service?**

A: A call costs about 2 ms, and a page with 20 flags would add 40 ms. At 1 million checks a second it also makes the flag service the biggest and most fragile part of the system. Local checks take microseconds and survive an outage, using the last rules in memory.

**Q: How do you keep a user in the same group, and not flip them when you raise 10% to 25%?**

A: Compute the bucket from a hash of the flag key and user id. The rollout is "bucket below the limit". The 10% set is inside the 25% set, so nobody leaves. In our test, all 10,045 users on at 10% stayed on at 25% (25,018 users).

**Q: What breaks at 10 times the load (10 million checks a second)?**

A: Nothing in the request path, because checks are local and scale with your servers. What grows is the number of stream connections (one per server or per SDK client) and the exposure events. Fan out the stream with a proxy layer or a CDN (content delivery network), and sample and batch exposure events (1% of 5k a second is 50 events a second).

**Q: What if the flag service is down when a server starts?**

A: Start from a bundled snapshot or a copy in a file or CDN, and fall back to the default value in code. Log it loudly, and retry in the background. An existing server keeps its last rules.

**Q: How would you test it?**

A: Unit-test the evaluator with a table of (config, user, expected answer), including rule order and the kill switch. Test stickiness: no user on at 10% is off at 25%. Test distribution: over 100k users, a 10% rollout should be near 10% (we got 10.05%). Test the SDK with the service killed.

**Q: Why not use a normal config file or environment variable?**

A: Those need a deploy or restart, cannot target by user, and have no audit. For a handful of static switches, they are fine. Flags are for runtime changes by non-engineers, per-user targeting and quick rollback.

## Related topics

- [Rate limiter](/?topic=rate-limiter&read): another check in front of a request, with rules kept close to the app.
- [Circuit breaker](/?topic=circuit-breaker&read): a way to stop calling a failing dependency automatically; a kill switch does it by hand.
- [Distributed cache](/?topic=distributed-cache&read): the rules in the SDK are a cache of the flag store.
- [API gateway](/?topic=api-gateway&read): a common place to evaluate edge flags.

## Sources

- Martin Fowler, "Feature Toggles": https://martinfowler.com/articles/feature-toggles.html
- OpenFeature, the open standard for flag SDKs: https://openfeature.dev/
- Unleash documentation, activation strategies: https://docs.getunleash.io/
- PracHub candidate reports linked above.

## Why This Matters

Releasing without flags means every release is a bet. With flags, a release is a dial you turn slowly while watching the numbers, and the way back is one click. The ideas inside are small and reusable: keep fast checks in memory, bucket users with a stable hash, version every change, and push the urgent ones. Interviewers ask this question because it tests exactly those trade-offs: speed against freshness, and safety when a dependency fails.
