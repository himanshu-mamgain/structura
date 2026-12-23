import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator follows one write ("Asha changes her display name") through a
// primary and two followers, then replays what the user sees. All times are in milliseconds and all
// numbers come from the constants below, so a change to one input changes every step.
//
//   t = 0       the write reaches the primary
//   t = 1       the primary has committed it to its own disk, and told the user (asynchronous mode)
//   t = 2       the log sender wakes up (it batches for 1 ms) and sends the change
//   F1 is in the same region (1 ms one way), F2 is in another region (35 ms one way)
//   F2's apply thread is 300 ms behind: it is busy replaying a big batch (a bulk update)

const COMMIT_MS = 1
const SEND_DELAY_MS = 1
const ONE_WAY = { f1: 1, f2: 35 }
const APPLY_MS = 2
const BACKLOG = { f1: 0, f2: 300 }
const RELOAD_FIRST = 50 // first reload, this long after the user is told "saved"
const RELOAD_EVERY = 100
const RELOADS = 4
const HEARTBEAT_MS = 1000
const MISSED = 3
const PROMOTE_MS = 2000 // pick the follower, promote it, point the router at it

const L = {
  client: 'Users (web and mobile)',
  app: 'App Servers',
  router: 'Read/Write Router',
  tracker: 'Last-Write Tracker',
  primary: 'Primary (accepts writes)',
  wal: 'Replication Log (WAL)',
  f1: 'Follower 1 (same region)',
  f2: 'Follower 2 (other region)',
  manager: 'Failover Manager',
}

const MODES = [
  'Asynchronous: tell the user as soon as the primary has saved it',
  'Semi-synchronous: wait until one follower has the log',
  'Synchronous: wait until every follower has the log',
]
const ROUTES = [
  'Every read goes to the primary',
  'Reads spread over the followers (round robin)',
  'Followers, but your own recent write is read from the primary',
]
const FAILS = ['No failure', 'The primary dies at 1.5 ms', 'The primary dies at 10 ms']
const CRASH_AT = [0, 1.5, 10]

const ms = (x: number) => `${Number.isInteger(x) ? x : x.toFixed(1)} ms`

const simulator: Simulator = {
  fields: [
    { id: 'mode', label: 'When the user is told "saved"', options: MODES },
    { id: 'route', label: 'Where reads go', options: ROUTES },
    { id: 'fail', label: 'What goes wrong', options: FAILS },
  ],
  defaults: { mode: MODES[0], route: ROUTES[1], fail: FAILS[0] },
  run(values) {
    const mode = MODES.includes(values.mode) ? MODES.indexOf(values.mode) : 0
    const route = ROUTES.includes(values.route) ? ROUTES.indexOf(values.route) : 1
    const fail = FAILS.includes(values.fail) ? FAILS.indexOf(values.fail) : 0
    const crashAt = CRASH_AT[fail]

    // When the change reaches each follower, and when a read on it can see it.
    const sendAt = COMMIT_MS + SEND_DELAY_MS
    const arrive = { f1: sendAt + ONE_WAY.f1, f2: sendAt + ONE_WAY.f2 }
    const visible = { f1: arrive.f1 + APPLY_MS + BACKLOG.f1, f2: arrive.f2 + APPLY_MS + BACKLOG.f2 }
    // The ack from a follower is back at the primary one trip later.
    const ackBack = { f1: arrive.f1 + ONE_WAY.f1, f2: arrive.f2 + ONE_WAY.f2 }
    const ackAt = [COMMIT_MS, Math.min(ackBack.f1, ackBack.f2), Math.max(ackBack.f1, ackBack.f2)][mode]
    const waitFor = ['nobody', 'the first follower to answer (Follower 1)', 'both followers (Follower 2 is the slow one)'][mode]

    const steps: Trace['steps'] = []
    steps.push({
      text: `Asha changes her display name. The App Servers send the write through the Read/Write Router to the Primary, which saves it to its own disk and writes a record in the Replication Log (WAL). That takes ${ms(COMMIT_MS)}. The Primary is the only node that accepts writes.`,
      nodes: [L.client, L.app, L.router, L.primary, L.wal],
      data: `UPDATE users SET display_name = 'Asha K.' WHERE id = 4217;\nWAL record at LSN 0/3A4F1C8: users.id=4217 display_name 'Asha' → 'Asha K.'\ncommitted on the primary at t = ${ms(COMMIT_MS)}`,
    })

    if (fail > 0) {
      const has = { f1: arrive.f1 <= crashAt, f2: arrive.f2 <= crashAt }
      const sent = sendAt <= crashAt
      const acked = ackAt <= crashAt
      const anyone = has.f1 || has.f2
      steps.push({
        text: `The log sender batches for ${ms(SEND_DELAY_MS)} and sends at t = ${ms(sendAt)}. It reaches Follower 1 (same region, ${ms(ONE_WAY.f1)} away) at ${ms(arrive.f1)} and Follower 2 (other region, ${ms(ONE_WAY.f2)} away) at ${ms(arrive.f2)}. But the Primary dies at t = ${ms(crashAt)}. ${
          !sent
            ? 'It dies before the sender wakes up, so the change never leaves the machine.'
            : has.f1
              ? 'Follower 1 already has the change; Follower 2 does not, because the data was still on its way.'
              : 'The data was still on the way.'
        }`,
        nodes: [L.primary, L.wal, L.f1, L.f2],
        data: `primary dies at t = ${ms(crashAt)}\nFollower 1 has LSN 0/3A4F1C8: ${has.f1 ? 'yes' : 'no'}\nFollower 2 has LSN 0/3A4F1C8: ${has.f2 ? 'yes' : 'no'}`,
      })
      steps.push({
        text: `${MODES[mode].split(':')[0]} mode waits for ${waitFor}, so "saved" would be sent at t = ${ms(ackAt)}. ${
          acked
            ? `The Primary died after that, so the user was told "saved".`
            : `The Primary died first, so the user was never told "saved": they see an error or a timeout, and the app can retry.`
        }`,
        nodes: [L.primary, L.router, L.app, L.client],
        data: `"saved" would be sent at t = ${ms(ackAt)}\nuser told "saved": ${acked ? 'yes' : 'no'}`,
      })
      const lost = acked && !has.f1
      steps.push({
        text: `The Failover Manager sends a heartbeat to the Primary every ${HEARTBEAT_MS} ms and misses ${MISSED} in a row, so it decides the Primary is dead after ${(HEARTBEAT_MS * MISSED) / 1000} seconds. It picks the follower with the most of the log, which is Follower 1, promotes it, and points the Read/Write Router at it. That takes ${PROMOTE_MS / 1000} more seconds. Writes fail for about ${(HEARTBEAT_MS * MISSED + PROMOTE_MS) / 1000} seconds; reads on the followers keep working.`,
        nodes: [L.manager, L.primary, L.f1, L.f2, L.router],
        data: `detect: ${MISSED} × ${HEARTBEAT_MS} ms = ${HEARTBEAT_MS * MISSED} ms\npromote: ${PROMOTE_MS} ms\nwrites down for about ${HEARTBEAT_MS * MISSED + PROMOTE_MS} ms\nnew primary: Follower 1 (most log)`,
      })
      steps.push({
        text: lost
          ? `Follower 1 never got the change, so the new Primary does not have "Asha K.". Asha was told "saved", yet the name is gone: an acknowledged write was lost. When the old Primary comes back it holds a write nobody else has; it must throw it away (or be rebuilt as a follower) or the copies would differ. This is the price of asynchronous mode: fast, but a crash can lose the last few milliseconds of acknowledged writes.`
          : acked
            ? `The new Primary has the change (the log reached Follower 1 before the crash), so nothing was lost this time. That was luck: it depends on the log being on the wire in time. Asynchronous mode only gives this by chance; the semi-synchronous modes give it every time.`
            : anyone
              ? `The user was never told "saved", but Follower 1 has the change, so the name may change after all. This is the "unknown outcome" case: the app must retry in a way that is safe to repeat (an idempotent write). Nothing that was acknowledged is lost.`
              : `The user was never told "saved", and no follower has the change, so it is gone. Nothing that was acknowledged is lost: the app retries against the new Primary. This is why waiting for a follower before saying "saved" is safe.`,
        nodes: [L.f1, L.router, L.client],
        data: `acknowledged writes lost: ${lost ? 1 : 0}\nnew primary has "Asha K.": ${has.f1 ? 'yes' : 'no'}`,
      })
      return { input: `${MODES[mode].split(':')[0]} · ${FAILS[fail].toLowerCase()}`, steps }
    }

    steps.push({
      text: `The sender batches for ${ms(SEND_DELAY_MS)}, then sends the change at t = ${ms(sendAt)}. It reaches Follower 1 (same region, ${ms(ONE_WAY.f1)} away) at ${ms(arrive.f1)} and Follower 2 (other region, ${ms(ONE_WAY.f2)} away) at ${ms(arrive.f2)}. Each follower stores it in its own log and sends an acknowledgement back.`,
      nodes: [L.wal, L.f1, L.f2, L.primary],
      data: `sent at ${ms(sendAt)}\nFollower 1 receives at ${ms(sendAt)} + ${ms(ONE_WAY.f1)} = ${ms(arrive.f1)}; its ack is back at ${ms(ackBack.f1)}\nFollower 2 receives at ${ms(sendAt)} + ${ms(ONE_WAY.f2)} = ${ms(arrive.f2)}; its ack is back at ${ms(ackBack.f2)}`,
    })

    steps.push({
      text: `${MODES[mode].split(':')[0]} mode waits for ${waitFor}. Asha is told "saved" at t = ${ms(ackAt)}, so her write took ${ms(ackAt)}. ${
        mode === 0
          ? 'Nothing waits for the followers, so writes stay fast, but the followers are behind.'
          : mode === 1
            ? 'One follower close by is enough, so the cost is one short round trip. If that follower dies, the Primary picks another.'
            : `The Primary also waits for the far follower, a round trip of ${ms(2 * ONE_WAY.f2)}. Every write now takes ${ms(ackAt)}, and if Follower 2 is down, writes stop.`
      }`,
      nodes: [L.primary, L.router, L.app, L.client],
      data: `async:      ${ms(COMMIT_MS)}\nsemi-sync:  ${ms(Math.min(ackBack.f1, ackBack.f2))}\nsync:       ${ms(Math.max(ackBack.f1, ackBack.f2))}\nthis run:   ${ms(ackAt)}`,
    })

    steps.push({
      text: `A follower has the log when the data arrives, but a read only sees the change after it has replayed it: ${ms(APPLY_MS)} to apply, plus any backlog. Follower 1 has no backlog, so a read there sees "Asha K." from t = ${ms(visible.f1)}. Follower 2 is busy replaying a bulk update and is ${BACKLOG.f2} ms behind, so it shows the old name until t = ${ms(visible.f2)}. Even synchronous mode only promises that the log is stored, not that it is already replayed.`,
      nodes: [L.f1, L.f2],
      data: `Follower 1: ${ms(arrive.f1)} + ${ms(APPLY_MS)} apply + ${BACKLOG.f1} backlog = visible at ${ms(visible.f1)}\nFollower 2: ${ms(arrive.f2)} + ${ms(APPLY_MS)} apply + ${BACKLOG.f2} backlog = visible at ${ms(visible.f2)}\nFollower 2 is stale for ${ms(visible.f2 - ackAt)} after "saved"`,
    })

    // Asha reloads her profile four times, 50 ms after "saved" and then every 100 ms.
    let stale = 0
    let onPrimary = 0
    const rows: string[] = []
    for (let k = 0; k < RELOADS; k++) {
      const t = ackAt + RELOAD_FIRST + RELOAD_EVERY * k
      const follower = k % 2 === 0 ? 'f1' : 'f2'
      const to = route === 0 || route === 2 ? 'primary' : follower
      let fresh = true
      if (to !== 'primary') fresh = t >= visible[to]
      if (to === 'primary') onPrimary++
      if (!fresh) stale++
      rows.push(`t = ${ms(t)}  → ${to === 'primary' ? 'Primary' : to === 'f1' ? 'Follower 1' : 'Follower 2'}  → ${fresh ? '"Asha K." (new)' : '"Asha" (old)'}`)
    }
    steps.push({
      text:
        route === 0
          ? `Asha reloads her profile ${RELOADS} times. The Read/Write Router sends every read to the Primary, so she always sees "Asha K.". It is always correct, but the Primary now serves all the reads as well as all the writes, so it cannot be offloaded.`
          : route === 1
            ? `Asha reloads her profile ${RELOADS} times. The Read/Write Router spreads reads over the followers, one then the other. ${stale > 0 ? `${stale} of ${RELOADS} reloads hit Follower 2 before it replayed the change, so Asha sees her old name after being told "saved". This is replication lag.` : 'All of them land after the change became visible, so she sees the new name.'} Each follower serves half the reads, which is how replicas add read capacity.`
            : `Asha reloads her profile ${RELOADS} times. The Read/Write Router asks the Last-Write Tracker when she last wrote. It was ${ms(ackAt)} after the write, less than 10 seconds ago, so her reads go to the Primary and she sees "Asha K." every time. Other users' reads still go to the followers, so the Primary only serves reads for people who just wrote.`,
      nodes: route === 2 ? [L.client, L.app, L.router, L.tracker, L.primary] : route === 0 ? [L.client, L.app, L.router, L.primary] : [L.client, L.app, L.router, L.f1, L.f2],
      data: `${rows.join('\n')}\nstale reads: ${stale} of ${RELOADS}\nreads served by the Primary: ${onPrimary} of ${RELOADS}`,
    })

    return { input: `${MODES[mode].split(':')[0]} · ${ROUTES[route].split(' (')[0].toLowerCase()}`, steps }
  },
}

export const databaseReplication: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'database-replication',
  title: 'Database Replication: Primary, Followers and Lag',
  blurb: 'Keep copies of a database on more than one machine: asynchronous vs synchronous commits, replication lag, read-your-writes and failover',
  guides: ['primer-availability-vs-consistency', 'primer-consistency-patterns', 'read-replica-pattern', 'scale-replication', 'scale-read-consistency-with-database-replicas-at-shopify'],
  takeaways: [
    'Replication copies every change from one primary to followers, so a read can be served by any copy and a crash does not end the service.',
    'Asynchronous replication is fast but can lose the last few milliseconds of acknowledged writes; waiting for one follower first removes that loss at the cost of one round trip.',
    'Followers lag. A user who writes and then reads from a follower can see the old value; send their reads to the primary for a short while after they write.',
    'Replicas add read capacity, not write capacity: every follower still has to apply every write.',
    'Failover needs three things: notice the primary is dead, pick the follower with the most log, and stop the old primary from accepting writes.',
    'Watch the lag: it is the number that tells you how stale a read is and how much a failover would lose.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'a', label: 'Region A' },
      { id: 'b', label: 'Region B' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'app', label: L.app, shape: 'rectangle', color: 'violet', group: null },
      { id: 'router', label: L.router, shape: 'rectangle', color: 'violet', group: null },
      { id: 'tracker', label: L.tracker, shape: 'rectangle', color: 'red', group: null },
      { id: 'primary', label: L.primary, shape: 'rectangle', color: 'green', group: 'a' },
      { id: 'wal', label: L.wal, shape: 'rectangle', color: 'yellow', group: 'a' },
      { id: 'f1', label: L.f1, shape: 'rectangle', color: 'green', group: 'a' },
      { id: 'f2', label: L.f2, shape: 'rectangle', color: 'green', group: 'b' },
      { id: 'manager', label: L.manager, shape: 'rectangle', color: 'orange', group: null },
    ],
    edges: [
      { from: 'client', to: 'app', label: 'save profile, load profile', dashed: false },
      { from: 'app', to: 'router', label: 'SQL: a write or a read', dashed: false },
      { from: 'router', to: 'tracker', label: 'note when a user last wrote', dashed: false },
      { from: 'router', to: 'primary', label: 'writes, and reads that must be fresh', dashed: false },
      { from: 'router', to: 'f1', label: 'reads that can be a little old', dashed: false },
      { from: 'router', to: 'f2', label: 'reads that can be a little old', dashed: false },
      { from: 'primary', to: 'wal', label: 'append each change', dashed: false },
      { from: 'wal', to: 'f1', label: 'stream the log, about 1 ms', dashed: false },
      { from: 'wal', to: 'f2', label: 'stream the log, about 35 ms', dashed: false },
      { from: 'f1', to: 'primary', label: 'ack: log received', dashed: true },
      { from: 'f2', to: 'primary', label: 'ack: log received', dashed: true },
      { from: 'manager', to: 'primary', label: 'heartbeat every second', dashed: true },
      { from: 'manager', to: 'f1', label: 'promote the follower with most log', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'users',
        name: 'users',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'display_name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'updated_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'last_writes',
        name: 'last_writes',
        columns: [
          { name: 'user_id', type: 'bigint', pk: true, fk: 'users.id', nullable: false, unique: false },
          { name: 'written_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'lsn', type: 'pg_lsn', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['TTL 10 seconds: the entry disappears once reads may go to followers again'],
      },
      {
        id: 'replica_status',
        name: 'replica_status',
        columns: [
          { name: 'replica_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'region', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'role', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'received_lsn', type: 'pg_lsn', pk: false, fk: null, nullable: false, unique: false },
          { name: 'replayed_lsn', type: 'pg_lsn', pk: false, fk: null, nullable: false, unique: false },
          { name: 'lag_ms', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'last_heartbeat', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(role): find the primary and the promotion candidates'],
      },
    ],
    relations: [{ from: 'users', to: 'last_writes', kind: 'one-to-one', label: 'last write' }],
  },
  explanation: {
    title: 'Database Replication: Primary, Followers and Lag',
    summary:
      'Replication keeps copies of a database on several machines. One machine, the primary, takes every write and sends each change, in order, to the others, called followers. Followers serve reads and take over if the primary dies. The trade-offs are in the details: how long the primary waits for followers before saying "saved", how stale a follower can be, and what a failover can lose.',
    sections: [
      {
        heading: 'Overview',
        body: 'One database machine has three problems. It can die, and then the whole service is down. It can be too busy: most apps read far more than they write, and one machine answers every read. And it can be far away from some of your users.\n\nReplication fixes all three the same way: keep copies. The primary is the only copy that takes writes. It writes each change into a log, and followers read that log and replay the same changes in the same order. A read can now go to any copy, and if the primary dies, a follower can be promoted.\n\nThe catch is time. A change takes a little while to reach a follower, so a follower can be behind. That gap is **replication lag**, and most of this topic is about living with it.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Take every write on one primary, in one order, so the copies cannot disagree.\n- Serve reads from followers so the primary is free for writes.\n- Replace a dead primary quickly, with as little lost data as the business allows.\n\nHow well it must work:\n- Writes in a few milliseconds.\n- Lag measured in milliseconds, and visible on a dashboard.\n- No acknowledged write lost on a normal crash, for data that matters (money, orders).',
      },
      {
        heading: 'Capacity estimates',
        body: '- A write at the primary: 1 ms to save to disk. Asynchronous mode answers at 1 ms.\n- A follower in the same region, 1 ms away: the log arrives at 3 ms and its acknowledgement is back at 4 ms. Semi-synchronous mode answers at 4 ms.\n- A follower in another region, 35 ms away: the log arrives at 37 ms and its acknowledgement is back at 72 ms. Synchronous mode answers at 72 ms, 72 times slower than asynchronous.\n- Read capacity: with 1 primary and 2 followers, reads spread over 3 machines, so about 3 times the reads of one machine if the primary also serves reads, or 2 times if it serves none.\n- Write capacity does not grow: all 3 machines apply every write.\n- Failover time: 3 missed heartbeats at 1 second each is 3 seconds to notice, plus 2 seconds to promote, so about 5 seconds without writes.',
      },
      {
        heading: 'Step by step',
        body: '1. Users (web and mobile) send a save request to the App Servers, which send the SQL write to the Read/Write Router.\n2. The Read/Write Router sends writes to the Primary (accepts writes). It also notes in the Last-Write Tracker when this user wrote.\n3. The Primary (accepts writes) saves the change to its disk and appends a record to the Replication Log (WAL).\n4. The Replication Log (WAL) streams the record to Follower 1 (same region) and Follower 2 (other region).\n5. Each follower stores the record and sends an acknowledgement back to the Primary (accepts writes).\n6. The Primary tells the user "saved". In asynchronous mode this happens at step 3; in semi-synchronous mode after the first acknowledgement; in synchronous mode after all of them.\n7. Each follower replays the record on its own copy of the data. After that, a read there shows the change.\n8. For a read, the Read/Write Router asks the Last-Write Tracker. A user who wrote recently reads from the Primary; everyone else reads from Follower 1 (same region) or Follower 2 (other region).\n9. The Failover Manager checks the Primary with a heartbeat. If it is dead, it promotes the follower with the most log and points the Read/Write Router at it.',
      },
      {
        heading: 'Components',
        body: '- Users (web and mobile): save and load their profile.\n- App Servers: run the application and send SQL to the router.\n- Read/Write Router: decides where each query goes: writes to the primary, reads to a follower or, for fresh data, to the primary.\n- Last-Write Tracker: remembers for a few seconds when each user last wrote, so their next reads can be fresh.\n- Primary (accepts writes): the only copy that takes writes; it decides the order of changes.\n- Replication Log (WAL): the ordered record of every change; followers replay it. WAL means write-ahead log.\n- Follower 1 (same region): a copy close to the primary, with little lag; the first choice to promote.\n- Follower 2 (other region): a copy in another region, which serves nearby users and survives the loss of a whole region, but is further behind.\n- Failover Manager: checks the primary\'s heartbeat and promotes a follower when it fails.',
      },
      {
        heading: 'Key decisions',
        body: '- Asynchronous, semi-synchronous or synchronous. Async is fastest and can lose the last few milliseconds in a crash. Semi-sync (one follower must have the log) loses nothing acknowledged if one machine fails. Sync with every follower is safest and slowest, and one dead follower stops all writes.\n- Where reads go. The primary is always right but cannot be offloaded. Followers scale reads but can be stale. A mix (own recent writes from the primary) is the usual choice.\n- How to notice a dead primary. A short timeout fails over fast but can promote a follower while the old primary is only slow, which gives two primaries. A long timeout is safer and the outage is longer.\n- Whom to promote. The follower with the most log, so the fewest changes are lost.\n- Statement or log shipping. Shipping the physical log is exact; replaying SQL statements can give different results (random(), now()).',
      },
      {
        heading: 'Scaling and failure',
        body: '- Read load too high: add followers. Each one adds read capacity but also adds work for the primary, which sends the log to each.\n- Write load too high: followers do not help. Split the data across several primaries (sharding).\n- A follower falls behind: reads on it are stale. Take it out of rotation when its lag passes a limit, such as 1 second.\n- The primary dies: promote the follower with the most log; the others follow the new primary. In async mode the last few acknowledged writes can be missing.\n- Split brain: the old primary was only slow, wakes up and accepts writes while the new one does too. Stop it with fencing: the new primary gets a higher number (a term), and the old one is cut off from storage or the network.\n- A whole region fails: the follower in the other region becomes primary, with the lag as the data loss.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- You added a read replica. What breaks? (Stale reads: read-your-writes.)\n- How do you stop a user seeing their own change disappear?\n- Async or sync replication, and what does each cost?\n- How do you fail over, and how do you avoid two primaries?\n- Do replicas help write throughput? (No: sharding does.)\n- How would you measure and alert on lag?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Send reads to the right copy',
        language: 'javascript',
        source: `// Writes go to the primary. A read goes to a follower, unless this user wrote in the last
// 10 seconds, or the follower is too far behind. lastWrite is a map from user id to a time.
const FRESH_MS = 10_000
const MAX_LAG_MS = 1_000

function pickNode(op, userId, { primary, followers, lastWrite, lagMs }) {
  if (op === 'write') return primary
  const wroteRecently = Date.now() - (lastWrite.get(userId) ?? 0) < FRESH_MS
  if (wroteRecently) return primary
  const ok = followers.filter((f) => lagMs(f) < MAX_LAG_MS)
  if (ok.length === 0) return primary // every follower is too old
  return ok[Math.floor(Math.random() * ok.length)]
}`,
        versions: [
          {
            language: 'java',
            source: `// Writes go to the primary. A read goes to a follower, unless this user wrote in the last
// 10 seconds, or the follower is too far behind.
static final long FRESH_MS = 10_000, MAX_LAG_MS = 1_000;

Node pickNode(String op, long userId, Node primary, List<Node> followers,
              Map<Long, Long> lastWrite, ToLongFunction<Node> lagMs) {
  if (op.equals("write")) return primary;
  long last = lastWrite.getOrDefault(userId, 0L);
  if (System.currentTimeMillis() - last < FRESH_MS) return primary;
  List<Node> ok = followers.stream().filter(f -> lagMs.applyAsLong(f) < MAX_LAG_MS).toList();
  if (ok.isEmpty()) return primary;
  return ok.get(ThreadLocalRandom.current().nextInt(ok.size()));
}`,
          },
          {
            language: 'python',
            source: `# Writes go to the primary. A read goes to a follower, unless this user wrote in the last
# 10 seconds, or the follower is too far behind.
import random, time
FRESH_S, MAX_LAG_MS = 10, 1000

def pick_node(op, user_id, primary, followers, last_write, lag_ms):
    if op == "write":
        return primary
    if time.time() - last_write.get(user_id, 0) < FRESH_S:
        return primary
    ok = [f for f in followers if lag_ms(f) < MAX_LAG_MS]
    return random.choice(ok) if ok else primary`,
          },
        ],
      },
      {
        title: 'Measure the lag in PostgreSQL',
        language: 'sql',
        source: `-- On the primary: one row per follower. The three lag columns are how long the follower
-- took to write, flush and replay the log (replay is what a read can see).
SELECT application_name, state, sync_state,
       write_lag, flush_lag, replay_lag,
       pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS bytes_behind
FROM pg_stat_replication;

-- On a follower: how old is the newest change it has replayed?
SELECT now() - pg_last_xact_replay_timestamp() AS replay_delay;`,
      },
      {
        title: 'Pick the follower to promote',
        language: 'javascript',
        source: `// The follower with the highest log position has lost the fewest changes.
// lsn is a number here; in PostgreSQL you would compare pg_lsn values.
function chooseNewPrimary(followers) {
  const alive = followers.filter((f) => f.alive)
  if (alive.length === 0) throw new Error('no follower to promote')
  return alive.reduce((best, f) => (f.receivedLsn > best.receivedLsn ? f : best))
}

// After promoting, bump the term (a fencing number) so the old primary is refused if it wakes up.
function promote(node, term) {
  return { ...node, role: 'primary', term: term + 1 }
}`,
        versions: [
          {
            language: 'python',
            source: `# The follower with the highest log position has lost the fewest changes.
def choose_new_primary(followers):
    alive = [f for f in followers if f["alive"]]
    if not alive:
        raise RuntimeError("no follower to promote")
    return max(alive, key=lambda f: f["received_lsn"])

# After promoting, bump the term (a fencing number) so the old primary is refused if it wakes up.
def promote(node, term):
    return {**node, "role": "primary", "term": term + 1}`,
          },
        ],
      },
    ],
    related: ['Redis replication', 'Leader election', 'Database sharding', 'Isolation levels', 'Distributed transactions', 'Key-value store'],
  },
  simulator,
}
