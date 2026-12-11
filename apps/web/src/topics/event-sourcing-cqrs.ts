import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// One bank account, 1001, with 230 events already in its stream. Up to event 200 the balance was ₹9,150;
// events 201 to 230 add ₹3,250 net, so the balance at version 230 is ₹12,400.
// The simulator sends a command, shows how the state is rebuilt (with or without a snapshot), checks the
// version when two writers race, and shows what the read side shows while the projector keeps up, lags or is rebuilt.

const ACCOUNT = 1001
const VERSION = 230
const SNAP_VERSION = 200
const SNAP_BALANCE = 9150
const BALANCE = SNAP_BALANCE + 3250 // 12,400
const RATE = 50_000 // events a second one projector reads while replaying
const rupees = (n: number) => `${n < 0 ? '-' : ''}₹${Math.abs(n).toLocaleString('en-IN')}`

const COMMANDS = ['Withdraw ₹3,000', 'Deposit ₹5,000', 'Withdraw ₹20,000 (more than the balance)']
const SNAPS = ['Snapshot every 100 events', 'No snapshots']
const RACES = ['One writer', 'Second phone withdraws ₹10,000 at the same moment']
const VIEWS = ['Projector keeps up', 'Projector is 2 s behind', 'Rebuild the read DB (replay)']

const simulator: Simulator = {
  fields: [
    { id: 'command', label: 'Command', options: COMMANDS },
    { id: 'snap', label: 'Loading the account', options: SNAPS },
    { id: 'race', label: 'Who else is writing', options: RACES },
    { id: 'view', label: 'Read side', options: VIEWS },
  ],
  defaults: { command: COMMANDS[0], snap: SNAPS[0], race: RACES[0], view: VIEWS[0] },
  run(values) {
    const command = COMMANDS.includes(values.command) ? values.command : COMMANDS[0]
    const snapshots = values.snap !== SNAPS[1]
    const race = values.race === RACES[1]
    const view = VIEWS.includes(values.view) ? values.view : VIEWS[0]
    const steps: Trace['steps'] = []
    const amount = command === COMMANDS[0] ? -3000 : command === COMMANDS[1] ? 5000 : -20000
    const label = command.split(' (')[0]

    steps.push({
      text: `The Client App sends the command "${label}" for account ${ACCOUNT}. A command is a request that may be refused ("do this"). It is not an event, which is a fact that already happened.`,
      nodes: ['Client App', 'Command Service'],
      data: `POST /accounts/${ACCOUNT}/${amount < 0 ? 'withdraw' : 'deposit'}\n{ "amount": ${Math.abs(amount)}, "requestId": "req-7f3a" }`,
    })

    const loaded = snapshots ? VERSION - SNAP_VERSION : VERSION
    steps.push({
      text: snapshots
        ? `The Command Service rebuilds the account's current state. It loads the latest snapshot from the Snapshot Store (version ${SNAP_VERSION}, balance ${rupees(SNAP_BALANCE)}), then reads only the ${loaded} events after it from the Event Store and applies them. Balance now: ${rupees(BALANCE)} at version ${VERSION}.`
        : `The Command Service rebuilds the account's current state by reading all ${loaded} events from the Event Store, from event 1, and adding them up one by one. Balance now: ${rupees(BALANCE)} at version ${VERSION}. That is ${loaded} reads for one command. With a snapshot it would be ${VERSION - SNAP_VERSION}.`,
      nodes: snapshots ? ['Command Service', 'Snapshot Store', 'Event Store (append-only)'] : ['Command Service', 'Event Store (append-only)'],
      data: snapshots
        ? `SELECT state FROM snapshots WHERE stream_id = 'acct-${ACCOUNT}' ORDER BY version DESC LIMIT 1;  -- v${SNAP_VERSION}, balance ${SNAP_BALANCE}\nSELECT * FROM events WHERE stream_id = 'acct-${ACCOUNT}' AND version > ${SNAP_VERSION} ORDER BY version;  -- ${loaded} rows, net +3250\n→ balance ${BALANCE}, version ${VERSION}`
        : `SELECT * FROM events WHERE stream_id = 'acct-${ACCOUNT}' ORDER BY version;  -- ${loaded} rows\nfold: 0 + … → balance ${BALANCE}, version ${VERSION}`,
    })

    if (BALANCE + amount < 0) {
      steps.push({
        text: `The rule is "a balance may not go below zero". ${rupees(BALANCE)} - ₹20,000 would be ${rupees(BALANCE + amount)}, so the Command Service refuses. Nothing is written: a refused command leaves no event, because no fact happened. The client gets an error.`,
        nodes: ['Command Service', 'Version matches?', 'Client App'],
        data: `decide(balance ${BALANCE}, Withdraw 20000) → rejected: InsufficientFunds\nHTTP 422 { "error": "insufficient_funds", "balance": ${BALANCE} }\nevents appended: 0`,
      })
      return { input: `${label} · refused, no event written (balance stays ${rupees(BALANCE)})`, steps }
    }

    const newBalance = BALANCE + amount
    const eventType = amount < 0 ? 'MoneyWithdrawn' : 'MoneyDeposited'
    steps.push({
      text: `The command is allowed, so the Command Service decides on one new event: ${eventType} for ₹${Math.abs(amount).toLocaleString('en-IN')}. It does not change the balance yet. It will append the event, and only the event is saved.`,
      nodes: ['Command Service', 'Version matches?'],
      data: `decide(balance ${BALANCE}, ${label}) → [ ${eventType} { amount: ${Math.abs(amount)} } ]\nexpectedVersion: ${VERSION}`,
    })

    let version = VERSION
    let balance = BALANCE
    if (race) {
      version += 1
      balance = newBalance
      steps.push({
        text: `Another phone also read version ${VERSION} and tries to withdraw ₹10,000 at the same moment. Both appends say "expected version ${VERSION}". The Event Store has a unique key on (stream_id, version), so only one insert wins. This one wins and becomes version ${version}. The other gets a conflict.`,
        nodes: ['Version matches?', 'Event Store (append-only)'],
        data: `INSERT INTO events (stream_id, version, type, data) VALUES ('acct-${ACCOUNT}', ${version}, '${eventType}', '{"amount":${Math.abs(amount)}}');  ✓\nINSERT … VALUES ('acct-${ACCOUNT}', ${version}, 'MoneyWithdrawn', '{"amount":10000}');  ✗ duplicate key (stream_id, version)`,
      })
      const second = balance - 10000
      if (second < 0) {
        steps.push({
          text: `The losing writer reloads, sees version ${version} and balance ${rupees(balance)}, and decides again. ₹10,000 is more than ${rupees(balance)}, so it is refused. Without the version check both would have passed, and the balance would be ${rupees(BALANCE + amount - 10000)}. The check turned a lost update into a clean refusal.`,
          nodes: ['Version matches?', 'Client App'],
          data: `retry: balance ${balance}, version ${version}\ndecide(Withdraw 10000) → rejected: InsufficientFunds\nHTTP 409 then 422`,
        })
      } else {
        version += 1
        balance = second
        steps.push({
          text: `The losing writer reloads, sees version ${version} and balance ${rupees(balance + 10000)}, and decides again. ₹10,000 still fits, so its event is appended as version ${version}. Both withdrawals count, and the balance is ${rupees(balance)}.`,
          nodes: ['Version matches?', 'Event Store (append-only)'],
          data: `retry: expectedVersion ${version - 1}\nINSERT INTO events … version ${version}, 'MoneyWithdrawn', '{"amount":10000}';  ✓\nbalance ${rupees(balance)}`,
        })
      }
    } else {
      version += 1
      balance = newBalance
      steps.push({
        text: `The Command Service appends the event with "expected version ${VERSION}". Nobody else wrote, so the insert succeeds as version ${version}. Events are only ever added: no row is updated or deleted.`,
        nodes: ['Version matches?', 'Event Store (append-only)'],
        data: `INSERT INTO events (stream_id, version, type, data) VALUES ('acct-${ACCOUNT}', ${version}, '${eventType}', '{"amount":${Math.abs(amount)},"requestId":"req-7f3a"}');  ✓\nbalance after: ${balance}`,
      })
    }

    steps.push({
      text: `The new event goes out on the Event Bus (Kafka), in order, keyed by the account. The Projector reads it and updates the Read DB (balance view): it is the read model, a table built only to answer questions fast.`,
      nodes: ['Event Store (append-only)', 'Event Bus (Kafka)', 'Projector', 'Read DB (balance view)'],
      data: `topic account-events, key acct-${ACCOUNT}, offset 9,120,441\nUPDATE balances SET balance = ${balance}, version = ${version} WHERE account_id = ${ACCOUNT} AND version < ${version};`,
    })

    if (view === VIEWS[1]) {
      steps.push({
        text: `The Projector is 2 s behind (it is catching up after a busy minute). The client asks for the balance straight away and the Query Service reads the Read DB, which still shows version ${VERSION}: ${rupees(BALANCE)}. The write already succeeded, but the read is stale. This is eventual consistency: after about 2 s the view shows ${rupees(balance)}. Apps hide it by showing the balance from the command's reply, or by waiting for the version.`,
        nodes: ['Client App', 'Query Service', 'Read DB (balance view)'],
        data: `GET /accounts/${ACCOUNT}/balance → { "balance": ${BALANCE}, "version": ${VERSION} }   ← stale by 1 event\n2 s later → { "balance": ${balance}, "version": ${version} }`,
      })
      return { input: `${label} · projector 2 s behind → write done, read still shows ${rupees(BALANCE)}`, steps }
    }
    if (view === VIEWS[2]) {
      steps.push({
        text: `Now the team ships a new report and needs the Read DB rebuilt. The Replay Job reads every event from the Event Store from event 1 and feeds a fresh projection. This account's ${version} events replay in about ${((version / RATE) * 1000).toFixed(1)} ms. At 1.2 billion events in all, one reader at ${RATE.toLocaleString('en-US')} events a second needs 24k seconds (6.7 hours); 8 readers in parallel need about 50 minutes. The Event Store is the truth, so the read side can always be thrown away and made again.`,
        nodes: ['Replay Job (rebuild)', 'Event Store (append-only)', 'Read DB (balance view)'],
        data: `replay: ${version} events ÷ ${RATE} per s = ${((version / RATE) * 1000).toFixed(2)} ms\nrebuilt row: { account_id: ${ACCOUNT}, balance: ${balance}, version: ${version} }`,
      })
      return { input: `${label} · replay rebuilds the view from ${version} events → balance ${rupees(balance)}`, steps }
    }
    steps.push({
      text: `The client asks for the balance. The Query Service reads one row from the Read DB (balance view). It is already at version ${version}, so it returns ${rupees(balance)}. Reads never touch the Event Store, so a million reads cost the write side nothing.`,
      nodes: ['Client App', 'Query Service', 'Read DB (balance view)'],
      data: `GET /accounts/${ACCOUNT}/balance → { "balance": ${balance}, "version": ${version} }`,
    })
    return { input: `${label} · event ${version} appended, view up to date → ${rupees(balance)}`, steps }
  },
}

export const eventSourcingCqrs: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'event-sourcing-cqrs',
  title: 'Event Sourcing and CQRS',
  blurb: 'Store every change as an event, and keep a separate model for reads',
  guides: ['how-do-we-incorporate-event-sourcing-into-the-systems', 'differences-in-event-sourcing-system-design', 'scale-scalable-content-feed-using-event-sourcing-and-cqrs-patterns-at-brainl'],
  takeaways: [
    'Event sourcing saves what happened (MoneyWithdrawn ₹3,000), not just the latest state. The current state is the sum of the events.',
    'The event stream is append-only, so you get a full audit trail and can rebuild the state at any past moment.',
    'CQRS splits writes (commands, checked against the rules) from reads (a model shaped for the screen). Each side is scaled and stored in the way it needs.',
    'An expected-version check on every append turns two racing writers into one winner and one clean retry, not a lost update.',
    'Snapshots keep loading fast: load the latest snapshot plus the few events after it, not the whole history.',
    'The read side is eventually consistent and can always be thrown away and replayed from the events. Use these patterns only where history or very different read shapes pay for the extra work.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'write', label: 'Write side (commands)' },
      { id: 'read', label: 'Read side (queries)' },
    ],
    nodes: [
      { id: 'client', label: 'Client App', shape: 'ellipse', color: 'blue', group: null },
      { id: 'cmd', label: 'Command Service', shape: 'rectangle', color: 'violet', group: 'write' },
      { id: 'check', label: 'Version matches?', shape: 'diamond', color: 'violet', group: 'write' },
      { id: 'store', label: 'Event Store (append-only)', shape: 'rectangle', color: 'green', group: 'write' },
      { id: 'snap', label: 'Snapshot Store', shape: 'rectangle', color: 'green', group: 'write' },
      { id: 'bus', label: 'Event Bus (Kafka)', shape: 'rectangle', color: 'yellow', group: null },
      { id: 'proj', label: 'Projector', shape: 'rectangle', color: 'orange', group: 'read' },
      { id: 'replay', label: 'Replay Job (rebuild)', shape: 'rectangle', color: 'orange', group: 'read' },
      { id: 'readdb', label: 'Read DB (balance view)', shape: 'rectangle', color: 'green', group: 'read' },
      { id: 'query', label: 'Query Service', shape: 'rectangle', color: 'violet', group: 'read' },
    ],
    edges: [
      { from: 'client', to: 'cmd', label: 'POST command', dashed: false },
      { from: 'cmd', to: 'snap', label: 'load latest snapshot', dashed: false },
      { from: 'cmd', to: 'store', label: 'read events after it', dashed: false },
      { from: 'cmd', to: 'check', label: 'decide new events', dashed: false },
      { from: 'check', to: 'store', label: 'yes: append at expected version', dashed: false },
      { from: 'check', to: 'client', label: 'no: conflict, retry', dashed: true },
      { from: 'cmd', to: 'snap', label: 'save every 100 events', dashed: true },
      { from: 'store', to: 'bus', label: 'publish new events', dashed: false },
      { from: 'bus', to: 'proj', label: 'in order, per account', dashed: false },
      { from: 'proj', to: 'readdb', label: 'update the view', dashed: false },
      { from: 'client', to: 'query', label: 'GET balance', dashed: false },
      { from: 'query', to: 'readdb', label: 'read one row', dashed: false },
      { from: 'replay', to: 'store', label: 'read all events', dashed: false },
      { from: 'replay', to: 'readdb', label: 'rebuild from scratch', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'events',
        name: 'events',
        columns: [
          { name: 'stream_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'version', type: 'int', pk: true, fk: null, nullable: false, unique: false },
          { name: 'type', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'data', type: 'jsonb', pk: false, fk: null, nullable: false, unique: false },
          { name: 'request_id', type: 'text', pk: false, fk: null, nullable: true, unique: true },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(stream_id, version) primary key: the unique key that makes the version check work', '(request_id): a retried command is not appended twice'],
      },
      {
        id: 'snapshots',
        name: 'snapshots',
        columns: [
          { name: 'stream_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'version', type: 'int', pk: true, fk: null, nullable: false, unique: false },
          { name: 'state', type: 'jsonb', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(stream_id, version DESC): latest snapshot first'],
      },
      {
        id: 'balances',
        name: 'balances',
        columns: [
          { name: 'account_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'balance', type: 'numeric(12,2)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'version', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [{ from: 'events', to: 'snapshots', kind: 'one-to-many', label: 'summarised by' }],
  },
  explanation: {
    title: 'Event Sourcing and CQRS',
    summary:
      'Most apps save only the latest state: the balance is 12,400 and the old value is gone. Event sourcing saves every change as an event (MoneyDeposited ₹5,000) and works out the state by adding them up. CQRS (command query responsibility segregation) gives writes and reads separate models, so reads can be fast and shaped for the screen. Together you get a full history, easy replays and independent scaling, and you pay with eventual consistency and more moving parts.',
    sections: [
      {
        heading: 'Overview',
        body: 'A normal bank table has one row per account: balance 12,400. When a withdrawal runs, the row is overwritten, and the reason for the change is lost. With event sourcing the truth is the list of events: "deposited 5,000", "withdrew 3,000"… The balance is just their sum.\n\nCQRS is a second idea that fits well. A command (a request to change something, such as "withdraw ₹3,000") goes to one model that checks the rules. A query (a request to read) goes to another model, usually a table built to answer one screen fast. The two are joined by the events: each new event updates the read model.\n\nThey are separate ideas. You can use CQRS with ordinary tables, and you can store events without separate read models. They are often used together because the event stream is a perfect feed for the read side.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Accept commands (deposit, withdraw) and refuse the ones that break a rule (balance below zero).\n- Keep every change as an event, in order, never edited or deleted.\n- Never lose an update when two writers act on the same account at once.\n- Answer balance and history queries fast, without scanning events.\n- Rebuild any view, or the state at any past time, from the events.\n\nWhat it may give up: reads can be a moment behind the writes (eventual consistency).',
      },
      {
        heading: 'Capacity estimates',
        body: '- 5 million accounts × 20 events a month = 100 million events a month.\n- 100 million ÷ (30 × 86,400 s = 2.592 million s) ≈ 39 events a second on average, and about 390 at a 10× peak. A single Postgres can append that easily.\n- At about 300 bytes an event: 30 GB a month and about 360 GB a year (1.2 billion events). Plan to archive old streams to cheap storage.\n- One account gets 20 events a month, so about 240 a year. Loading 240 events is fine, but a busy account (a shop wallet with 100k events) needs snapshots: with one every 100 events, a load reads at most 100 events plus one snapshot.\n- Replay: one projector reads about 50k events a second. 1.2 billion ÷ 50k = 24k seconds ≈ 6.7 hours. With 8 parallel readers (partitioned by account) it takes about 50 minutes.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client App sends a command to the Command Service.\n2. The Command Service loads the account: the latest state from the Snapshot Store, then the events after it from the Event Store (append-only).\n3. It decides: if the rules allow, it produces new events. If not, it refuses and writes nothing.\n4. The append goes through the Version matches? check: the insert says "I expect the stream to be at version N". If someone else got there first, the unique key rejects it and the client retries.\n5. The new events are published on the Event Bus (Kafka), in order for each account.\n6. The Projector reads the events and updates the Read DB (balance view).\n7. The Client App asks the Query Service for the balance, which reads one row from the Read DB (balance view).\n8. To add a new view later, the Replay Job (rebuild) reads all events from the Event Store (append-only) and fills a new read table.',
      },
      {
        heading: 'Components',
        body: '- Client App: sends commands and asks queries.\n- Command Service: loads an account from its events, applies the business rules, and produces new events.\n- Version matches?: the optimistic check on append: expected version must equal the stream\'s current version.\n- Event Store (append-only): the source of truth. One stream per account, events only added, never changed.\n- Snapshot Store: saved copies of an account\'s state at a version, so loading skips old events.\n- Event Bus (Kafka): carries new events to every reader, in order for each key.\n- Projector: turns events into read-model rows. It must be safe to run twice on the same event.\n- Replay Job (rebuild): reads the full history to build a new or repaired read model.\n- Read DB (balance view): a table shaped for the questions the screens ask.\n- Query Service: answers reads from the read model. It never writes.',
      },
      {
        heading: 'Key decisions',
        body: '- Event sourcing or just CQRS: if you only need fast, different read shapes, CQRS with ordinary tables is far simpler. Use event sourcing when history, audit or "what was the state on 3 March" is a real need (money, orders, compliance).\n- Event store: Postgres with a unique (stream_id, version) key is enough for most; a purpose-built store (EventStoreDB) or Kafka only if you need its features. Don\'t use Kafka alone as the store: it has no per-stream version check.\n- Snapshots: every N events, in the background. They are a cache, so they can be deleted and rebuilt.\n- Event design: events are facts in the past tense, with their meaning and the data needed (MoneyWithdrawn, not BalanceChanged). Once written they are never edited, so you add new versions of an event, not change old ones.\n- Consistency of the read side: accept it, and show the balance from the command\'s reply or wait for the projector to reach the version.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Write scaling: streams are independent, so shard the Event Store by stream id. Only one stream is ever locked in a command.\n- Read scaling: add read replicas or a different store for each view (search index, cache, report table), fed from the same events.\n- Projector crash: it saves its position (the last event it handled) and carries on from there. Events can arrive twice, so updates use "WHERE version < new version" and are safe to repeat.\n- Projector lag: watch the gap between the newest event and the projector\'s position. A growing lag is the main alarm of this design.\n- Bad event or bug in a projector: fix the code and replay. You can never fix the events themselves; you add a correcting event (a refund), like a bank does.\n- Changing an event\'s shape: upcast it when reading (turn old version-1 events into version 2 in code), so old data stays untouched.\n- Privacy rules (the right to be forgotten): immutable events conflict with deleting a person. Keep personal data outside the events (a key to it) or encrypt it per person and delete the key.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why not just update the row and keep an audit table?\n- Two phones withdraw at the same time: what happens?\n- A stream has 500k events: how do you load it?\n- The read model is wrong: how do you fix it?\n- How do you change an event\'s shape after a year?\n- Is event sourcing the same as CQRS?\n- How do you handle the user who reads their balance right after a write?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Append with an expected version (SQL)',
        language: 'sql',
        source: `-- One row per event. The primary key is the version check:
-- two writers can't both insert version 231 for the same stream.
CREATE TABLE events (
  stream_id  text        NOT NULL,
  version    int         NOT NULL,
  type       text        NOT NULL,
  data       jsonb       NOT NULL,
  request_id text        UNIQUE,   -- a retried command can't be appended twice
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stream_id, version)
);

-- The Command Service loaded the account at version 230, so it appends version 231.
-- If another writer got there first, this fails with a duplicate-key error: reload and decide again.
INSERT INTO events (stream_id, version, type, data, request_id)
VALUES ('acct-1001', 231, 'MoneyWithdrawn', '{"amount":3000}', 'req-7f3a');`,
      },
      {
        title: 'Decide, apply and retry on a conflict',
        language: 'javascript',
        source: `// apply(): fold ONE event into the state. decide(): look at the state and a command, return new events.
const apply = (s, e) =>
  e.type === 'MoneyDeposited' ? { balance: s.balance + e.amount, version: s.version + 1 }
  : e.type === 'MoneyWithdrawn' ? { balance: s.balance - e.amount, version: s.version + 1 }
  : s

function decide(state, cmd) {
  if (cmd.type === 'Withdraw' && state.balance < cmd.amount) throw new Error('insufficient_funds')
  return [{ type: cmd.type === 'Withdraw' ? 'MoneyWithdrawn' : 'MoneyDeposited', amount: cmd.amount }]
}

async function handle(streamId, cmd) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const snap = (await snapshots.latest(streamId)) ?? { balance: 0, version: 0 }
    const events = await store.read(streamId, snap.version) // only events after the snapshot
    const state = events.reduce(apply, snap)
    const fresh = decide(state, cmd)
    try {
      await store.append(streamId, state.version, fresh) // fails if the stream moved on
      return fresh.reduce(apply, state)
    } catch (e) {
      if (e.code !== 'VERSION_CONFLICT') throw e // someone else wrote: loop, reload, decide again
    }
  }
  throw new Error('too_many_conflicts')
}`,
        versions: [
          {
            language: 'python',
            source: `# apply(): fold ONE event into the state. decide(): look at the state and a command, return new events.
def apply(state, e):
    if e["type"] == "MoneyDeposited":
        return {"balance": state["balance"] + e["amount"], "version": state["version"] + 1}
    if e["type"] == "MoneyWithdrawn":
        return {"balance": state["balance"] - e["amount"], "version": state["version"] + 1}
    return state

def decide(state, cmd):
    if cmd["type"] == "Withdraw" and state["balance"] < cmd["amount"]:
        raise ValueError("insufficient_funds")
    kind = "MoneyWithdrawn" if cmd["type"] == "Withdraw" else "MoneyDeposited"
    return [{"type": kind, "amount": cmd["amount"]}]

def handle(stream_id, cmd):
    for _ in range(3):
        snap = snapshots.latest(stream_id) or {"balance": 0, "version": 0}
        state = snap
        for e in store.read(stream_id, snap["version"]):  # only events after the snapshot
            state = apply(state, e)
        fresh = decide(state, cmd)
        try:
            store.append(stream_id, state["version"], fresh)  # fails if the stream moved on
            for e in fresh:
                state = apply(state, e)
            return state
        except VersionConflict:
            continue  # someone else wrote: reload and decide again
    raise RuntimeError("too_many_conflicts")`,
          },
        ],
      },
      {
        title: 'A projector that is safe to repeat',
        language: 'javascript',
        source: `// The bus may deliver an event twice. "version < $3" makes a repeat do nothing.
async function project(event) {
  const delta = event.type === 'MoneyDeposited' ? event.amount : -event.amount
  await readDb.query(
    \`INSERT INTO balances (account_id, balance, version) VALUES ($1, $2, $3)
     ON CONFLICT (account_id) DO UPDATE
       SET balance = balances.balance + $2, version = $3
     WHERE balances.version = $3 - 1\`, // only the very next event applies; a repeat or a gap is skipped
    [event.accountId, delta, event.version],
  )
  await offsets.save('balance-projector', event.offset) // resume from here after a crash
}`,
        versions: [
          {
            language: 'java',
            source: `// The bus may deliver an event twice. "version = ? - 1" makes a repeat do nothing.
void project(AccountEvent e) {
  long delta = e.type().equals("MoneyDeposited") ? e.amount() : -e.amount();
  jdbc.update("""
      INSERT INTO balances (account_id, balance, version) VALUES (?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE
        SET balance = balances.balance + ?, version = ?
      WHERE balances.version = ? - 1""",
      e.accountId(), delta, e.version(), delta, e.version(), e.version()); // only the very next event applies
  offsets.save("balance-projector", e.offset()); // resume from here after a crash
}`,
          },
        ],
      },
    ],
    related: ['Saga pattern and transactional outbox', 'Kafka', 'Message queue', 'Distributed transactions', 'Metrics monitoring'],
  },
  simulator,
}
