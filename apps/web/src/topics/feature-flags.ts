import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, json, stableHash, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Feature flags: change behaviour without a deploy. The simulator really runs the same
// evaluation an SDK does (kill switch, allow list, country rule, then a hash bucket from 0 to
// 9,999), and counts a rollout over 100k synthetic users, so every number on screen is computed.
// The hash is FNV-1a (stableHash). Real products use other hashes (SHA-1, murmur3); the idea is the same.

const FLAG = 'new-checkout'
const ALLOW = ['u_0001', 'u_0002']
const RULE_COUNTRIES = ['IN']
const RPS = 5000 // requests a second, for the kill-switch exposure maths
const SERVERS = 500
const POLL_S = 30
const PUSH_S = 0.5

const CLIENT = 'Client (User Request)'
const APP = 'App Server'
const SDK = 'Flag SDK (rules in memory)'
const EVAL = 'Evaluator (rules + hash bucket)'
const ADMIN = 'Admin Dashboard (flag owner)'
const SVC = 'Flag Service (control plane)'
const STORE = 'Flag Store (database)'
const STREAM = 'Update Stream (SSE push)'
const AUDIT = 'Audit Log'
const EVENTS = 'Exposure Events (metrics)'

/** A user's bucket: 0 to 9,999, the same for the same flag and user on every server. */
export const bucketOf = (flag: string, userId: string) => stableHash(`${flag}:${userId}`) % 10000

interface Config {
  enabled: boolean
  rolloutPct: number
}

/** The rules, in order. The first one that matches decides. */
export function evaluate(userId: string, country: string, cfg: Config) {
  const bucket = bucketOf(FLAG, userId)
  if (!cfg.enabled) return { on: false, reason: 'kill switch is off', bucket }
  if (ALLOW.includes(userId)) return { on: true, reason: 'allow list', bucket }
  if (RULE_COUNTRIES.includes(country)) return { on: true, reason: `country rule (${country})`, bucket }
  if (bucket < cfg.rolloutPct * 100) return { on: true, reason: `rollout (bucket ${bucket} < ${cfg.rolloutPct * 100})`, bucket }
  return { on: false, reason: `default (bucket ${bucket} ≥ ${cfg.rolloutPct * 100})`, bucket }
}

/** How many of 100k made-up users a rollout switches on, and whether the older group stays on. */
export function countOn(pct: number, fromPct = 0) {
  let on = 0
  let kept = 0
  let before = 0
  for (let i = 0; i < 100000; i++) {
    const b = bucketOf(FLAG, `u_${i}`)
    if (b < pct * 100) on++
    if (fromPct && b < fromPct * 100) {
      before++
      if (b < pct * 100) kept++
    }
  }
  return { on, before, kept }
}

const SCENARIOS = ['Check one user', 'Raise the rollout', 'Kill switch after a bad release'] as const

const simulator: Simulator = {
  fields: [
    { id: 'scenario', label: 'What happens', options: [...SCENARIOS] },
    { id: 'user', label: 'User id', placeholder: 'u_2077' },
    { id: 'country', label: 'User country', options: ['US', 'IN', 'DE'] },
    { id: 'rollout', label: 'Rollout (share of users)', options: ['10%', '25%', '50%'] },
    { id: 'delivery', label: 'How servers learn of changes', options: ['Push (stream)', 'Poll every 30 s'] },
  ],
  defaults: { scenario: 'Check one user', user: 'u_2077', country: 'US', rollout: '10%', delivery: 'Push (stream)' },
  run({ scenario, user, country, rollout, delivery }) {
    const uid = (user || 'u_2077').trim() || 'u_2077'
    const pct = Number((rollout || '10%').replace(/\D/g, '')) || 10
    const push = delivery !== 'Poll every 30 s'
    const delayS = push ? PUSH_S : POLL_S
    const input = `${scenario}, user ${uid} (${country}), rollout ${pct}%, ${push ? 'push' : `poll every ${POLL_S} s`}`
    const steps: Trace['steps'] = []

    if (scenario === SCENARIOS[1]) {
      const from = pct === 10 ? 10 : pct === 25 ? 10 : 25
      const to = pct === 10 ? 25 : pct
      const a = countOn(to, from)
      const mine = bucketOf(FLAG, uid)
      const was = mine < from * 100
      const now = mine < to * 100
      steps.push(
        {
          text: `The flag owner opens the dashboard and moves "${FLAG}" from ${from}% to ${to}% of users. No code is deployed.`,
          nodes: [ADMIN, SVC],
          data: `PATCH /flags/${FLAG}\n{"rolloutPct": ${to}, "expectedVersion": 41}`,
        },
        {
          text: `The service checks the change, saves it as version 42, and writes who changed what to the audit log.`,
          nodes: [SVC, STORE, AUDIT],
          data: `flags.${FLAG}: rollout_bp ${from * 100} → ${to * 100}, version 41 → 42\naudit: "priya changed rolloutPct ${from} → ${to}"`,
        },
        {
          text: push
            ? `The service publishes version 42 on the update stream. Every server holds one open connection (${SERVERS} servers = ${SERVERS} connections) and gets the change in about ${PUSH_S} s.`
            : `Servers ask for the rules every ${POLL_S} s. ${SERVERS} servers ÷ ${POLL_S} s is about ${(SERVERS / POLL_S).toFixed(1)} requests a second, and a change takes ${POLL_S / 2} s on average and up to ${POLL_S} s to arrive.`,
          nodes: push ? [SVC, STREAM, SDK] : [SDK, SVC],
          data: push ? `event: put\ndata: {"key":"${FLAG}","version":42,"rolloutBp":${to * 100}}` : `GET /rules?since=41 → 200 (version 42)\nnext poll in ${POLL_S} s`,
        },
        {
          text: `Each user has a fixed bucket from 0 to 9,999: hash("${FLAG}:user") mod 10000. A rollout of ${to}% means "bucket below ${to * 100}". Of 100k made-up users, ${shortNumber(a.on)} are now on (${(a.on / 1000).toFixed(1)}%).`,
          nodes: [SDK, EVAL],
          data: `users with bucket < ${to * 100}: ${a.on.toLocaleString()} of 100,000\nusers with bucket < ${from * 100} (the old ${from}%): ${a.before.toLocaleString()}`,
        },
        {
          text: `The change is sticky. All ${a.kept.toLocaleString()} of the ${a.before.toLocaleString()} users who had the feature at ${from}% still have it at ${to}%, because "below ${from * 100}" is inside "below ${to * 100}". Nobody flips back and forth. Your user ${uid} has bucket ${mine}: ${was ? 'on' : 'off'} before, ${now ? 'on' : 'off'} now.`,
          nodes: [EVAL, APP, CLIENT],
          data: `kept: ${a.kept} of ${a.before}  (${a.kept === a.before ? '100%' : 'less than 100%'})\n${uid}: bucket ${mine}, ${from}%: ${was ? 'on' : 'off'}, ${to}%: ${now ? 'on' : 'off'}`,
        },
      )
      return { input, steps }
    }

    if (scenario === SCENARIOS[2]) {
      const bad = Math.round(RPS * (pct / 100) * delayS)
      const other = Math.round(RPS * (pct / 100) * (push ? POLL_S : PUSH_S))
      steps.push(
        {
          text: `A release with the flag on at ${pct}% starts throwing errors. ${pct}% of ${shortNumber(RPS)} requests a second use the new code path, and they fail.`,
          nodes: [CLIENT, APP, EVENTS],
          data: `${RPS} req/s × ${pct}% = ${Math.round(RPS * pct / 100)} req/s on the new path\nerror rate on the new path: 40%`,
        },
        {
          text: `The on-call engineer does not roll back the code. They flip the kill switch in the dashboard: one click, no deploy.`,
          nodes: [ADMIN, SVC],
          data: `PATCH /flags/${FLAG}\n{"enabled": false}`,
        },
        {
          text: `The service saves version 43 and records the change in the audit log, with who and when.`,
          nodes: [SVC, STORE, AUDIT],
          data: `flags.${FLAG}: enabled true → false, version 42 → 43\naudit: "kill switch off by on-call"`,
        },
        {
          text: push
            ? `The stream pushes version 43 to every server in about ${PUSH_S} s.`
            : `Servers only learn at their next poll, up to ${POLL_S} s later.`,
          nodes: push ? [SVC, STREAM, SDK] : [SDK, SVC],
          data: push ? `event: put\ndata: {"key":"${FLAG}","version":43,"enabled":false}` : `GET /rules?since=42 → 200 (version 43), within ${POLL_S} s`,
        },
        {
          text: `Until a server has the new rules, it keeps serving the new path. Worst case: ${RPS} req/s × ${pct}% × ${delayS} s = ${bad.toLocaleString()} requests still hit the bad code. With ${push ? `polling it would be ${other.toLocaleString()}` : `push it would be ${other.toLocaleString()}`}.`,
          nodes: [SDK, EVAL, APP],
          data: `exposed requests = rps × share on × delay\n= ${RPS} × ${pct / 100} × ${delayS} = ${bad.toLocaleString()}\n${push ? 'polling' : 'push'} would give: ${other.toLocaleString()}`,
        },
        {
          text: `After the update, the first rule, the kill switch, says "off" for everyone, even users on the allow list. Every request gets the old, safe page. The error rate returns to normal.`,
          nodes: [EVAL, APP, CLIENT],
          data: `evaluate(${uid}) → off, reason: kill switch is off\nerror rate: 40% → 0% of the ${pct}%`,
        },
      )
      return { input, steps }
    }

    // Check one user
    const cfg: Config = { enabled: true, rolloutPct: pct }
    const r = evaluate(uid, country, cfg)
    steps.push(
      {
        text: `${uid} from ${country} opens the checkout page. The request reaches an App Server, which needs to know which page to show.`,
        nodes: [CLIENT, APP],
        data: `GET /checkout\nX-User: ${uid}   country: ${country}`,
      },
      {
        text: `The App Server asks its SDK: "${FLAG}" on or off for this user? This is a function call in the same process, not a network call. The rules were downloaded earlier and sit in memory.`,
        nodes: [APP, SDK],
        data: `variation("${FLAG}", { id: "${uid}", country: "${country}" }, false)\nrules in memory: version 42, ${pct}% rollout`,
      },
      {
        text: `The Evaluator tries the rules in order and stops at the first match: kill switch, allow list (${ALLOW.join(', ')}), country rule (${RULE_COUNTRIES.join(', ')}), then the percentage rollout.`,
        nodes: [SDK, EVAL],
        data: `1. enabled?          yes\n2. allow list?       ${ALLOW.includes(uid) ? 'MATCH' : 'no'}\n3. country in [${RULE_COUNTRIES}]? ${RULE_COUNTRIES.includes(country) ? 'MATCH' : 'no'}\n4. rollout ${pct}%`,
      },
      {
        text: `For the rollout, the Evaluator hashes "${FLAG}:${uid}" and takes the result mod 10000. ${uid} gets bucket ${r.bucket}. The rollout turns on buckets below ${pct * 100}. The same user always gets the same bucket, on every server.`,
        nodes: [EVAL],
        data: `hash("${FLAG}:${uid}") mod 10000 = ${r.bucket}\n${r.bucket} < ${pct * 100}?  ${r.bucket < pct * 100 ? 'yes → on' : 'no → off'}`,
      },
      {
        text: `Result: ${r.on ? 'on' : 'off'}, because of the ${r.reason}. The App Server returns the ${r.on ? 'new' : 'old'} checkout page.`,
        nodes: [EVAL, APP, CLIENT],
        data: json({ flag: FLAG, user: uid, value: r.on, reason: r.reason, bucket: r.bucket }),
      },
      {
        text: `The SDK queues an exposure event (which flag, which value, which user). It is batched and sampled, so it adds no wait to the request. Later, analysts compare the "on" group with the "off" group.`,
        nodes: [APP, EVENTS],
        data: `{"flag":"${FLAG}","value":${r.on},"user":"${uid}","version":42}\nbatch: send every 10 s or 100 events`,
      },
    )
    return { input, steps }
  },
}

export const featureFlags: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'feature-flags',
  title: 'Feature Flags',
  blurb: 'Turn features on for 1%, 10% or everyone, and off again in a second, without a deploy',
  guides: ['primer-asynchronism', 'primer-availability-vs-consistency'],
  takeaways: [
    'A feature flag is an if-statement whose answer comes from config, so you can change behaviour without a deploy.',
    'Evaluate in the SDK from rules kept in memory, never with a network call per check: it takes microseconds and still works when the flag service is down.',
    'Pick a user\'s bucket with hash(flag + user id) mod 10000: the same user gets the same answer on every server, and raising 10% to 25% never switches anyone off.',
    'Rules run in order and the first match wins: kill switch, allow list, targeting, rollout, default.',
    'Push (a stream) delivers a kill switch in about half a second; polling every 30 s leaves it up to 60 times longer.',
    'Flags are code paths that must be deleted: every old flag is extra complexity and a risk if someone flips it by mistake.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'data', label: 'Data plane (serves users)' },
      { id: 'control', label: 'Control plane (changes flags)' },
    ],
    nodes: [
      { id: 'client', label: CLIENT, shape: 'ellipse', color: 'blue', group: null },
      { id: 'app', label: APP, shape: 'rectangle', color: 'violet', group: 'data' },
      { id: 'sdk', label: SDK, shape: 'rectangle', color: 'red', group: 'data' },
      { id: 'eval', label: EVAL, shape: 'diamond', color: 'violet', group: 'data' },
      { id: 'events', label: EVENTS, shape: 'rectangle', color: 'orange', group: 'data' },
      { id: 'admin', label: ADMIN, shape: 'ellipse', color: 'blue', group: 'control' },
      { id: 'svc', label: SVC, shape: 'rectangle', color: 'violet', group: 'control' },
      { id: 'store', label: STORE, shape: 'rectangle', color: 'green', group: 'control' },
      { id: 'stream', label: STREAM, shape: 'rectangle', color: 'yellow', group: 'control' },
      { id: 'audit', label: AUDIT, shape: 'rectangle', color: 'green', group: 'control' },
    ],
    edges: [
      { from: 'client', to: 'app', label: 'request', dashed: false },
      { from: 'app', to: 'sdk', label: 'variation(flag, user)', dashed: false },
      { from: 'sdk', to: 'eval', label: 'rules + user', dashed: false },
      { from: 'eval', to: 'app', label: 'on / off', dashed: false },
      { from: 'app', to: 'client', label: 'old or new page', dashed: false },
      { from: 'app', to: 'events', label: 'exposure (batched)', dashed: true },
      { from: 'admin', to: 'svc', label: 'change flag', dashed: false },
      { from: 'svc', to: 'store', label: 'save new version', dashed: false },
      { from: 'svc', to: 'audit', label: 'who changed what', dashed: false },
      { from: 'svc', to: 'stream', label: 'publish version', dashed: false },
      { from: 'stream', to: 'sdk', label: 'push update', dashed: false },
      { from: 'sdk', to: 'svc', label: 'first load / poll', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'flags',
        name: 'flags',
        columns: [
          { name: 'key', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'description', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'enabled', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
          { name: 'rollout_bp', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'default_value', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
          { name: 'version', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'owner', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'expires_at', type: 'date', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'rules',
        name: 'rules',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'flag_key', type: 'text', pk: false, fk: 'flags.key', nullable: false, unique: false },
          { name: 'position', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'attribute', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'operator', type: "enum('in','not_in','equals')", pk: false, fk: null, nullable: false, unique: false },
          { name: 'values', type: 'jsonb', pk: false, fk: null, nullable: false, unique: false },
          { name: 'serve', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(flag_key, position)'],
      },
      {
        id: 'audit_log',
        name: 'audit_log',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'flag_key', type: 'text', pk: false, fk: 'flags.key', nullable: false, unique: false },
          { name: 'actor', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'before', type: 'jsonb', pk: false, fk: null, nullable: true, unique: false },
          { name: 'after', type: 'jsonb', pk: false, fk: null, nullable: false, unique: false },
          { name: 'at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [
      { from: 'flags', to: 'rules', kind: 'one-to-many', label: 'is decided by' },
      { from: 'flags', to: 'audit_log', kind: 'one-to-many', label: 'is recorded in' },
    ],
  },
  explanation: {
    title: 'Feature Flags',
    summary:
      'A feature flag is a switch in config that decides, per user, which code path runs. You can ship code turned off, show it to 1% of users, then 10%, then everyone, and turn it off in a second if it breaks. The key design choices: evaluate inside the app from rules in memory, pick users by a stable hash, and push changes instead of polling.',
    sections: [
      {
        heading: 'Overview',
        body: 'Without flags, "release" and "deploy" are the same event: the new code goes live for everyone at once, and undoing it means another deploy. A feature flag splits them. The code ships, wrapped in an if-statement: if the flag is on for this user, run the new path, else the old one. The flag\'s value is stored in a service, so a product manager or on-call engineer can change it from a dashboard. This gives gradual rollouts, tests with internal staff first, A/B tests and a kill switch (a flag that turns a feature off fast). The hard parts are speed (a check happens on every request), safety (the flag service must never be able to take your app down) and consistency (the same user should see the same thing every time).',
      },
      {
        heading: 'Requirements',
        body: '- Change a flag without a deploy, and have all servers see it within seconds.\n- Target by user id, country or plan, and roll out to a percentage of users.\n- The same user gets the same answer every time, on every server.\n- Checking a flag adds almost no latency: well under 1 ms.\n- If the flag service is down, the app keeps working with the last known rules.\n- Every change is recorded: who, what, when.\n- About 2,000 flags and 1 million flag checks a second across the fleet.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Rule size: 2,000 flags × about 1 KB = about 2 MB for the whole ruleset, small enough to keep in memory on every server.\n- Checks: 1 million checks a second ÷ 500 servers = 2k checks a second per server. Each check runs in microseconds because it is local. A network call of 2 ms per check, times 20 flags per request, would add 40 ms to every request.\n- Push connections: 500 servers = 500 open streams. That is a small load for one service.\n- Polling: 500 servers ÷ 30 s = about 16.7 requests a second.\n- Exposure events: 5k requests a second sampled at 1% = 50 events a second.\n- Rollout accuracy: with 100k users, a 10% rollout switched on 10,045 users (10.05%) in the simulator.\n- Kill switch: 5k requests a second × 10% on × 0.5 s push delay = 250 bad requests, against 15,000 with a 30 s poll.',
      },
      {
        heading: 'Step by step',
        body: '1. A Client (User Request) reaches an App Server.\n2. The App Server calls the Flag SDK (rules in memory) with the flag key and the user.\n3. The SDK hands the rules and the user to the Evaluator (rules + hash bucket).\n4. The Evaluator checks the kill switch, allow list, targeting rules, and then hashes the flag key and user id into a bucket for the rollout.\n5. The App Server shows the old or new page to the Client (User Request) and sends a batched event to Exposure Events (metrics).\n6. In the Admin Dashboard (flag owner), someone changes the flag. The Flag Service (control plane) checks it and saves a new version in the Flag Store (database).\n7. The Flag Service writes the Audit Log, and publishes the new version on the Update Stream (SSE push).\n8. The stream pushes it to every Flag SDK (rules in memory) in about half a second. A fresh server loads all rules from the service first.',
      },
      {
        heading: 'Components',
        body: '- Client (User Request): a browser or app whose request is gated by a flag.\n- App Server: your normal service; it asks the SDK and runs the old or new code.\n- Flag SDK (rules in memory): a library inside the app server that keeps all rules in memory, and keeps the last good copy if the service is unreachable.\n- Evaluator (rules + hash bucket): the code that applies the rules in order and computes the user\'s bucket.\n- Exposure Events (metrics): records which user saw which value, so you can compare groups and measure impact.\n- Admin Dashboard (flag owner): the page where a person changes a flag.\n- Flag Service (control plane): checks changes, saves them, and tells the servers. It does not sit in the request path.\n- Flag Store (database): the source of truth: flags, rules and versions.\n- Update Stream (SSE push): a long-lived connection (server-sent events) that sends each change to every server at once.\n- Audit Log: an append-only record of who changed which flag, with before and after.',
      },
      {
        heading: 'Key decisions',
        body: '- Local vs remote evaluation: asking the flag service on every check adds a network wait and makes it a point of failure. Local evaluation from cached rules costs microseconds and survives an outage. Use remote evaluation only when rules must stay secret (browsers).\n- Hash bucketing vs random: a random choice per request makes one user see both versions. hash(flag + user id) mod 10000 is stable, and needs no stored assignment.\n- Include the flag key in the hash: otherwise the same 10% of users would be first for every flag.\n- Push vs poll: poll is simple and cheap to run, but a kill switch takes up to the poll interval. Push is faster and costs open connections. Many products push and also poll as a backup.\n- Rule order: first match wins, with the kill switch first, so nothing can override an emergency off.\n- Default value: the SDK needs a safe fallback for when no rules were ever loaded.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Flag service down: servers keep the last rules in memory. Only new servers lack them, so give the SDK a file or CDN snapshot to start from.\n- Stale servers: each server may be on a different version for a second or two. Keep changes safe for that, and include the version in exposure events.\n- Flag debt: every flag adds a code path and a test case. Give each flag an owner and an expiry date, and delete it after the rollout is 100%.\n- Dependent flags: two flags that depend on each other can reach a combination nobody tested. Limit this.\n- Bad config: validate before saving, and allow one-click rollback to the previous version.\n- Sensitive rules: do not send other users\' data or secret targeting rules to a browser; evaluate on the server and send back only the result.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why evaluate in the SDK instead of calling the service for each check?\n- How do you make a user\'s experience stable across servers and across a rollout from 10% to 25%?\n- How does a kill switch reach 500 servers in under a second? What if the stream breaks?\n- What happens on startup if the flag service is unreachable?\n- How do you audit changes, require approvals and schedule a rollout?\n- How do you stop old flags from piling up?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Evaluate a flag: rules in order, then a hash bucket',
        language: 'javascript',
        source: `// FNV-1a: a small hash from text to a 32-bit number.
function fnv1a(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}
// 0 to 9,999: the same flag and user always give the same bucket, on every server.
const bucket = (flag, userId) => fnv1a(\`\${flag}:\${userId}\`) % 10000

export function isOn(flag, user, cfg) {
  if (!cfg.enabled) return false // 1. kill switch
  if (cfg.allow.includes(user.id)) return true // 2. allow list
  if (cfg.countries.includes(user.country)) return true // 3. targeting rule
  return bucket(flag, user.id) < cfg.rolloutPct * 100 // 4. rollout (10% = buckets 0..999)
}

const cfg = { enabled: true, allow: ['u_0001'], countries: ['IN'], rolloutPct: 10 }
console.log(bucket('new-checkout', 'u_2077')) // 462
console.log(isOn('new-checkout', { id: 'u_2077', country: 'US' }, cfg)) // true
console.log(isOn('new-checkout', { id: 'u_1042', country: 'US' }, cfg)) // false (bucket 6245)`,
        versions: [
          {
            language: 'java',
            source: `import java.util.List;

public class Flags {
  record Config(boolean enabled, List<String> allow, List<String> countries, int rolloutPct) {}
  record User(String id, String country) {}

  // FNV-1a, as an unsigned 32-bit number.
  static long fnv1a(String text) {
    int h = 0x811c9dc5;
    for (char c : text.toCharArray()) { h ^= c; h *= 16777619; }
    return h & 0xffffffffL;
  }

  static long bucket(String flag, String userId) { return fnv1a(flag + ":" + userId) % 10000; }

  static boolean isOn(String flag, User u, Config cfg) {
    if (!cfg.enabled()) return false; // kill switch
    if (cfg.allow().contains(u.id())) return true; // allow list
    if (cfg.countries().contains(u.country())) return true; // targeting rule
    return bucket(flag, u.id()) < cfg.rolloutPct() * 100L; // rollout
  }

  public static void main(String[] args) {
    Config cfg = new Config(true, List.of("u_0001"), List.of("IN"), 10);
    System.out.println(bucket("new-checkout", "u_2077")); // 462
    System.out.println(isOn("new-checkout", new User("u_2077", "US"), cfg)); // true
  }
}`,
          },
        ],
      },
      {
        title: 'Keep the SDK rules fresh: stream first, poll as a backup',
        language: 'javascript',
        source: `// Runs inside the app server. It never throws into the request path:
// if the service is down, the last good rules stay in memory.
let rules = { version: 0, flags: {} }

async function load() {
  const res = await fetch(\`\${FLAG_URL}/rules?since=\${rules.version}\`)
  if (res.ok) rules = await res.json() // replace the whole object in one step
}

export async function start() {
  await load().catch(() => {}) // first load; fall back to a bundled snapshot if this fails
  const es = new EventSource(\`\${FLAG_URL}/stream\`) // server-sent events
  es.addEventListener('put', (e) => {
    const next = JSON.parse(e.data)
    if (next.version > rules.version) rules = next // ignore old or repeated messages
  })
  es.onerror = () => {} // the browser reconnects by itself
  setInterval(() => load().catch(() => {}), 60_000) // backup in case a push is missed
}

export const flags = () => rules.flags`,
      },
      {
        title: 'Is a rollout sticky? Check it',
        language: 'javascript',
        source: `// Everyone on at 10% must still be on at 25%.
// Run this against the fnv1a bucket function from the first example.
let on10 = 0, on25 = 0, kept = 0
for (let i = 0; i < 100000; i++) {
  const b = bucket('new-checkout', \`u_\${i}\`)
  const a = b < 1000, c = b < 2500
  if (a) on10++
  if (c) on25++
  if (a && c) kept++
}
console.log(on10, on25, kept === on10) // 10045 25018 true`,
      },
    ],
    related: ['Rate limiter', 'Distributed cache', 'Service discovery', 'Circuit breaker', 'API gateway'],
  },
  simulator,
}
