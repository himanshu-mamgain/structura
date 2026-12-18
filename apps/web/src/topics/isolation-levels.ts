import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. Two transactions, T1 and T2, meet in one of five classic races. The
// outcome for each isolation level and engine follows the PostgreSQL 18 and MySQL 8.4 (InnoDB)
// manuals (linked in the note): Postgres runs Read Uncommitted as Read Committed, its Repeatable
// Read is snapshot isolation that fails a second writer, and its Serializable cancels one
// transaction of a dangerous pattern. InnoDB's Repeatable Read reads from a snapshot but writes
// the latest row, and its Serializable turns plain SELECTs into SELECT … FOR SHARE (autocommit off).

export type Level = 'ru' | 'rc' | 'rr' | 'sr'
export type Engine = 'pg' | 'mysql'
export type Race = 'dirty' | 'nonrepeatable' | 'phantom' | 'lost' | 'skew'
export type Outcome = 'anomaly' | 'prevented' | 'retry' | 'waits'

const LEVELS: [Level, string][] = [
  ['ru', 'Read Uncommitted'],
  ['rc', 'Read Committed'],
  ['rr', 'Repeatable Read'],
  ['sr', 'Serializable'],
]
const ENGINES: [Engine, string][] = [
  ['pg', 'PostgreSQL'],
  ['mysql', 'MySQL (InnoDB)'],
]
const RACES: [Race, string][] = [
  ['dirty', 'Dirty read: read a change that is rolled back'],
  ['nonrepeatable', 'Non-repeatable read: a row changes between two reads'],
  ['phantom', 'Phantom read: new rows appear in a repeated query'],
  ['lost', 'Lost update: two sales from the same stock'],
  ['skew', 'Write skew: two doctors both go off call'],
]

/** What happens to the race at this level on this engine. */
export function outcome(race: Race, level: Level, engine: Engine): Outcome {
  const lv = engine === 'pg' && level === 'ru' ? 'rc' : level // Postgres runs RU as RC
  if (engine === 'pg') {
    if (race === 'dirty') return 'prevented'
    if (race === 'nonrepeatable' || race === 'phantom') return lv === 'rc' ? 'anomaly' : 'prevented'
    if (race === 'lost') return lv === 'rc' ? 'anomaly' : 'retry'
    return lv === 'sr' ? 'retry' : 'anomaly' // write skew: only Serializable catches it
  }
  // MySQL InnoDB
  if (lv === 'sr') {
    // plain SELECTs become SELECT … FOR SHARE: readers and writers wait for each other;
    // two readers who both then write deadlock, and InnoDB rolls one back
    return race === 'lost' || race === 'skew' ? 'retry' : 'waits'
  }
  if (race === 'dirty') return lv === 'ru' ? 'anomaly' : 'prevented'
  if (race === 'nonrepeatable' || race === 'phantom') return lv === 'rr' ? 'prevented' : 'anomaly'
  return 'anomaly' // lost update and write skew at RU, RC and RR
}

const L = {
  t1: 'Transaction T1',
  t2: 'Transaction T2',
  db: 'Database Engine',
  level: 'Isolation Level?',
  snap: 'MVCC Snapshot',
  versions: 'Row Versions (old and new)',
  locks: 'Row Locks',
  gap: 'Next-Key / Predicate Locks',
  ssi: 'Serialization Check',
  table: 'Tables (accounts, orders, stock, doctors)',
  retry: 'App Retry Loop',
}

interface Story {
  setup: string
  t1: string
  t2first: string
  between: string
  t2second: string
  anomaly: string
  correct: string
}

const STORIES: Record<Race, Story> = {
  dirty: {
    setup: 'Account 7 holds ₹500.',
    t1: "T1 starts a withdrawal: UPDATE accounts SET balance = 0 WHERE id = 7. It hasn't committed.",
    t2first: 'T2, a balance check, reads account 7.',
    between: 'T1 hits an error and rolls back. The balance was never really ₹0.',
    t2second: 'T2 acts on what it read.',
    anomaly: 'T2 read ₹0, a value that never existed, and refuses a payment the account could cover.',
    correct: 'T2 reads ₹500, the last committed value.',
  },
  nonrepeatable: {
    setup: 'Account 7 holds ₹500.',
    t1: '',
    t2first: 'T2, a monthly report, reads account 7: ₹500.',
    between: 'T1 sets account 7 to ₹200 and commits.',
    t2second: 'T2 reads account 7 again, in the same transaction.',
    anomaly: 'T2 gets ₹200 the second time: two numbers for one account in one report.',
    correct: 'T2 gets ₹500 both times.',
  },
  phantom: {
    setup: 'User 31 has 2 orders.',
    t1: '',
    t2first: 'T2 counts user 31\'s orders: SELECT count(*) FROM orders WHERE user_id = 31 → 2.',
    between: 'T1 inserts a third order for user 31 and commits.',
    t2second: 'T2 runs the same count again.',
    anomaly: 'T2 counts 3: a "phantom" row appeared that matches its WHERE.',
    correct: 'T2 counts 2 both times.',
  },
  lost: {
    setup: 'Product 3 has 10 in stock.',
    t1: 'T1 reads stock: 10.',
    t2first: 'T2 reads stock: 10.',
    between: 'T1 sells one: writes stock = 10 − 1 = 9, and commits.',
    t2second: 'T2 sells one: writes stock = 10 − 1 = 9 from its old read, and commits.',
    anomaly: 'Two units sold, but stock is 9, not 8: T1\'s update is lost.',
    correct: 'Stock ends at 8.',
  },
  skew: {
    setup: 'Rule: at least 1 doctor on call. Alice and Bob are both on call.',
    t1: 'T1 (Alice) counts doctors on call: 2. Safe for her to leave.',
    t2first: 'T2 (Bob) counts doctors on call: 2. Safe for him to leave.',
    between: 'T1 sets Alice off call and commits.',
    t2second: 'T2 sets Bob off call and commits. Each changed a different row, so no row conflict.',
    anomaly: 'Nobody is on call: each check was true alone, but together they broke the rule.',
    correct: 'One of them stays on call.',
  },
}

const simulator: Simulator = {
  fields: [
    { id: 'race', label: 'Race', options: RACES.map(([, l]) => l) },
    { id: 'level', label: 'Isolation level', options: LEVELS.map(([, l]) => l) },
    { id: 'engine', label: 'Database', options: ENGINES.map(([, l]) => l) },
  ],
  defaults: { race: RACES[0][1], level: LEVELS[0][1], engine: ENGINES[1][1] },
  run(values) {
    const race = (RACES.find(([, l]) => l === values.race) ?? RACES[0])[0]
    const level = (LEVELS.find(([, l]) => l === values.level) ?? LEVELS[1])[0]
    const engine = (ENGINES.find(([, l]) => l === values.engine) ?? ENGINES[0])[0]
    const s = STORIES[race]
    const result = outcome(race, level, engine)
    const levelName = LEVELS.find(([k]) => k === level)![1]
    const engineName = ENGINES.find(([k]) => k === engine)![1]
    const pgRu = engine === 'pg' && level === 'ru'
    const steps: Trace['steps'] = []

    steps.push({
      text: `${s.setup} Two transactions run at the same time: ${L.t1} and ${L.t2}. The Isolation Level? decides how much each sees of the other's work. Here: ${levelName} on ${engineName}.${pgRu ? ' PostgreSQL accepts Read Uncommitted but runs it as Read Committed: it never shows uncommitted data.' : ''}`,
      nodes: [L.t1, L.t2, L.db, L.level],
      data: `BEGIN ISOLATION LEVEL ${levelName.toUpperCase()};   -- PostgreSQL\nSET TRANSACTION ISOLATION LEVEL ${levelName.toUpperCase()};  -- MySQL, before START TRANSACTION\ndefaults: PostgreSQL READ COMMITTED · MySQL REPEATABLE READ`,
    })

    steps.push({
      text: [s.t1, s.t2first].filter(Boolean).join(' '),
      nodes: race === 'dirty' ? [L.t1, L.versions, L.locks] : [L.t2, L.snap, L.table],
      data:
        race === 'dirty'
          ? 'T1: UPDATE accounts SET balance = 0 WHERE id = 7;   -- new version, uncommitted\n    the old version (₹500) is kept for everyone else'
          : race === 'skew'
            ? "T1: SELECT count(*) FROM doctors WHERE on_call;  → 2\nT2: SELECT count(*) FROM doctors WHERE on_call;  → 2"
            : race === 'lost'
              ? 'T1: SELECT stock FROM stock WHERE product_id = 3;  → 10\nT2: SELECT stock FROM stock WHERE product_id = 3;  → 10'
              : race === 'phantom'
                ? 'T2: SELECT count(*) FROM orders WHERE user_id = 31;  → 2'
                : 'T2: SELECT balance FROM accounts WHERE id = 7;  → ₹500',
    })

    // With locking (MySQL Serializable) the next writer doesn't get through at once.
    const blocked = engine === 'mysql' && level === 'sr' && race !== 'dirty'
    steps.push({
      text: blocked ? `T1 tries this, but must wait for T2's share lock: ${s.between}` : s.between,
      nodes: race === 'phantom' ? [L.t1, L.table, L.gap] : [L.t1, L.versions],
      data: {
        dirty: 'T2 reads now (before the rollback), then T1: ROLLBACK;',
        nonrepeatable: 'T1: UPDATE accounts SET balance = 200 WHERE id = 7; COMMIT;',
        phantom: 'T1: INSERT INTO orders (user_id, total) VALUES (31, 480); COMMIT;',
        lost: 'T1: UPDATE stock SET stock = 9 WHERE product_id = 3; COMMIT;',
        skew: "T1: UPDATE doctors SET on_call = false WHERE name = 'Alice'; COMMIT;",
      }[race],
    })

    steps.push({ text: s.t2second, nodes: [L.t2, L.db], data: s.t2second })

    // What the level does about it, and why.
    let why = ''
    let nodes: string[] = [L.db]
    let data = ''
    if (result === 'anomaly') {
      nodes = [L.t2, L.versions]
      why =
        race === 'dirty'
          ? 'Read Uncommitted reads the newest version of the row, committed or not.'
          : race === 'nonrepeatable' || race === 'phantom'
            ? 'At Read Committed each statement takes a fresh snapshot, so the second read sees what committed in between.'
            : race === 'lost'
              ? engine === 'mysql' && level === 'rr'
                ? "InnoDB's Repeatable Read reads from a snapshot but UPDATE writes the latest row with no check that it changed, so the old 10 wins."
                : 'Nothing checks that the stock changed after T2 read it; the second write simply replaces the first.'
              : 'No single row was written by both, so row locks and first-writer checks see no conflict. Only a check on what each transaction read can catch it.'
      data = `✗ ${s.anomaly}`
    } else if (result === 'prevented') {
      nodes = race === 'phantom' && engine === 'mysql' ? [L.t2, L.snap] : [L.t2, L.snap, L.versions]
      why =
        race === 'dirty'
          ? 'Readers only see committed versions; the uncommitted one is invisible to T2.'
          : 'T2 reads every statement from one snapshot taken at its first read, so changes committed later are invisible to it (MVCC: multi-version concurrency control).'
      data = `✓ ${s.correct}`
    } else if (result === 'retry') {
      nodes = engine === 'pg' ? [L.ssi, L.retry] : [L.locks, L.retry]
      why =
        engine === 'pg'
          ? race === 'lost'
            ? 'T2 tries to update a row that changed after its snapshot. PostgreSQL refuses: "could not serialize access due to concurrent update". The app retries T2 from the start, reads 9, and writes 8.'
            : 'PostgreSQL tracks what each transaction read and wrote. T1 and T2 each read what the other then changed, a dangerous pattern, so one fails with "could not serialize access due to read/write dependencies". The retry sees 1 doctor on call and refuses.'
          : 'Each SELECT took a shared lock (it runs as FOR SHARE). Both now need an exclusive lock on a row the other has share-locked: a deadlock. InnoDB rolls one back (error 1213), and its retry sees the other\'s committed change.'
      data = `↻ ${s.correct} One transaction got an error and was retried (SQLSTATE ${engine === 'pg' ? '40001' : '40001, MySQL error 1213'}).`
    } else {
      nodes = [L.locks, L.gap]
      why =
        race === 'phantom'
          ? "T2's count runs as SELECT … FOR SHARE and locks the range user_id = 31 with next-key locks, so T1's INSERT waits until T2 commits."
          : race === 'dirty'
            ? "T2's read runs as SELECT … FOR SHARE, so it waits for T1's lock and then reads the rolled-back, committed ₹500."
            : "T2's first read runs as SELECT … FOR SHARE and keeps its lock, so T1's UPDATE waits until T2 commits."
      data = `⏸ ${s.correct} Correct, by making the other transaction wait: less concurrency.`
    }
    steps.push({ text: `${why} ${result === 'anomaly' ? s.anomaly : ''}`.trim(), nodes, data })

    const fix: Record<Race, string> = {
      dirty: 'Never use Read Uncommitted for decisions. Read Committed is enough.',
      nonrepeatable: 'Need a consistent report? Run it at Repeatable Read (one snapshot), or read everything in one query.',
      phantom: 'Need a stable set of rows? Repeatable Read in PostgreSQL, a locking read in MySQL, or Serializable.',
      lost: 'At any level: UPDATE stock SET stock = stock − 1 WHERE product_id = 3 AND stock > 0 (one atomic statement), SELECT … FOR UPDATE, or a version column.',
      skew: 'Serializable with retries, or SELECT … FOR UPDATE on every row the rule reads, or a constraint the database checks.',
    }
    steps.push({
      text: `${result === 'anomaly' ? 'To prevent it' : 'In practice'}: ${fix[race]}`,
      nodes: [L.retry, L.locks],
      data: race === 'lost'
        ? 'UPDATE stock SET stock = stock - 1\nWHERE product_id = 3 AND stock > 0\nRETURNING stock;   -- 9, then 8: no lost update at any level'
        : race === 'skew'
          ? 'BEGIN ISOLATION LEVEL SERIALIZABLE;\n  SELECT count(*) FROM doctors WHERE on_call;\n  UPDATE doctors SET on_call = false WHERE name = $1;\nCOMMIT;  -- on SQLSTATE 40001: retry the whole transaction'
          : `SHOW transaction_isolation;   -- PostgreSQL\nSELECT @@transaction_isolation;  -- MySQL`,
    })

    const word = { anomaly: 'anomaly happens', prevented: 'prevented', retry: 'prevented with a retry', waits: 'prevented by waiting' }[result]
    return { input: `${RACES.find(([k]) => k === race)![1].split(':')[0]} · ${levelName} · ${engineName} → ${word}`, steps }
  },
}

export const isolationLevels: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'isolation-levels',
  title: 'Transaction Isolation Levels',
  blurb: 'Dirty reads, non-repeatable reads, phantoms, lost updates and write skew: what each isolation level stops, in PostgreSQL and MySQL',
  guides: ['db-isolation-levels'],
  takeaways: [
    'The isolation level decides how much a transaction sees of other transactions running at the same time; stricter levels prevent more anomalies but wait or fail more.',
    'Read Committed stops dirty reads; Repeatable Read also stops non-repeatable reads; Serializable makes the result the same as running the transactions one at a time.',
    'Defaults differ: PostgreSQL, Oracle and SQL Server use Read Committed; MySQL InnoDB uses Repeatable Read.',
    'The same name behaves differently: PostgreSQL\'s Repeatable Read stops phantoms and fails a lost update; MySQL\'s lets the lost update through.',
    'Lost updates are fixed at any level with one atomic UPDATE (stock = stock − 1), SELECT … FOR UPDATE, or a version column.',
    'Write skew needs Serializable (with retries on error 40001) or locks on every row the rule reads.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'engine', label: 'Inside the database' },
      { id: 'mvcc', label: 'MVCC: versions and snapshots' },
      { id: 'lock', label: 'Locks and checks' },
    ],
    nodes: [
      { id: 't1', label: L.t1, shape: 'ellipse', color: 'blue', group: null },
      { id: 't2', label: L.t2, shape: 'ellipse', color: 'blue', group: null },
      { id: 'db', label: L.db, shape: 'rectangle', color: 'violet', group: 'engine' },
      { id: 'level', label: L.level, shape: 'diamond', color: 'violet', group: 'engine' },
      { id: 'snap', label: L.snap, shape: 'rectangle', color: 'green', group: 'mvcc' },
      { id: 'versions', label: L.versions, shape: 'rectangle', color: 'green', group: 'mvcc' },
      { id: 'locks', label: L.locks, shape: 'rectangle', color: 'red', group: 'lock' },
      { id: 'gap', label: L.gap, shape: 'rectangle', color: 'red', group: 'lock' },
      { id: 'ssi', label: L.ssi, shape: 'rectangle', color: 'orange', group: 'lock' },
      { id: 'table', label: L.table, shape: 'rectangle', color: 'green', group: null },
      { id: 'retry', label: L.retry, shape: 'rectangle', color: 'orange', group: null },
    ],
    edges: [
      { from: 't1', to: 'db', label: 'writes', dashed: false },
      { from: 't2', to: 'db', label: 'reads, then writes', dashed: false },
      { from: 'db', to: 'level', label: 'which rules?', dashed: false },
      { from: 'level', to: 'snap', label: 'which versions to see', dashed: false },
      { from: 'snap', to: 'versions', label: 'picks a version', dashed: false },
      { from: 'level', to: 'locks', label: 'who waits', dashed: false },
      { from: 'level', to: 'gap', label: 'lock ranges', dashed: true },
      { from: 'level', to: 'ssi', label: 'Serializable only', dashed: true },
      { from: 'versions', to: 'table', label: 'stored in', dashed: false },
      { from: 'locks', to: 'table', label: 'guard rows', dashed: false },
      { from: 'ssi', to: 'retry', label: 'error 40001', dashed: false },
      { from: 'locks', to: 'retry', label: 'deadlock', dashed: true },
      { from: 'retry', to: 't2', label: 'run it again', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'accounts',
        name: 'accounts',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'balance', type: 'numeric(12,2)', pk: false, fk: null, nullable: false, unique: false }
        ],
        indexes: [],
      },
      {
        id: 'orders',
        name: 'orders',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'total', type: 'numeric(12,2)', pk: false, fk: null, nullable: false, unique: false }
        ],
        indexes: ['(user_id): the phantom query'],
      },
      {
        id: 'stock',
        name: 'stock',
        columns: [
          { name: 'product_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'stock', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'version', type: 'int', pk: false, fk: null, nullable: false, unique: false }
        ],
        indexes: [],
      },
      {
        id: 'doctors',
        name: 'doctors',
        columns: [
          { name: 'name', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'on_call', type: 'boolean', pk: false, fk: null, nullable: false, unique: false }
        ],
        indexes: [],
      },
    ],
    relations: [],
  },
  explanation: {
    title: 'Transaction Isolation Levels',
    summary:
      'Databases run many transactions at the same time. The isolation level decides how much one transaction sees of the others\' unfinished and newly finished work. The SQL standard names four levels, Read Uncommitted, Read Committed, Repeatable Read and Serializable, by the anomalies they stop: dirty reads, non-repeatable reads and phantoms. Real databases add two more anomalies, the lost update and write skew, and implement the same names differently. PostgreSQL and MySQL both use MVCC (keeping several versions of a row) so readers don\'t block writers, but they behave differently at the same level.',
    sections: [
      {
        heading: 'Overview',
        body: 'Five races between two transactions, T1 and T2:\n\n- **Dirty read**: T2 reads T1\'s change before T1 rolls it back.\n- **Non-repeatable read**: T2 reads a row twice and T1 changed it in between.\n- **Phantom read**: T2 runs a query twice and T1 inserted a matching row in between.\n- **Lost update**: both read the stock, both write back their own result, one sale vanishes.\n- **Write skew**: two doctors each check "someone else is on call" and both leave.\n\nPick the race, the level and the database in the simulator to see what happens.',
      },
      {
        heading: 'Requirements',
        body: '- Never act on data that was rolled back.\n- Reports see one consistent picture.\n- Concurrent sales never lose a unit of stock.\n- Business rules across rows (at least one doctor on call) hold.\n- Keep as much concurrency as possible: readers shouldn\'t block writers.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Lost update: 2 sales from stock 10 should give 8; the anomaly gives 9 (1 unit oversold).\n- At 100 concurrent checkouts of the last 10 units, read-then-write code can sell far more than 10; one atomic UPDATE with stock > 0 sells exactly 10.\n- Serializable costs retries: each serialization failure reruns the whole transaction, so keep those transactions short.\n- MySQL Serializable turns every plain read into a share lock: readers now block writers.',
      },
      {
        heading: 'Step by step',
        body: '1. Transaction T1 and Transaction T2 send statements to the Database Engine.\n2. The Isolation Level? sets the rules for each transaction.\n3. Reads use an MVCC Snapshot to choose which of the Row Versions (old and new) to see.\n4. Writes take Row Locks; MySQL also locks ranges with Next-Key / Predicate Locks.\n5. In PostgreSQL Serializable, the Serialization Check cancels one transaction of a dangerous pattern.\n6. The App Retry Loop runs a cancelled transaction again.\n7. All of it is stored in the Tables (accounts, orders, stock, doctors).',
      },
      {
        heading: 'Components',
        body: '- Transaction T1: the writer in each race.\n- Transaction T2: the reader (and sometimes second writer) in each race.\n- Database Engine: runs statements and keeps transactions apart.\n- Isolation Level?: Read Uncommitted, Read Committed, Repeatable Read or Serializable.\n- MVCC Snapshot: the set of committed transactions a statement or transaction can see.\n- Row Versions (old and new): each UPDATE writes a new version; old ones stay for older snapshots.\n- Row Locks: stop two transactions writing the same row at once.\n- Next-Key / Predicate Locks: lock a range of an index (MySQL) or track what a query read (PostgreSQL) to stop phantoms.\n- Serialization Check: PostgreSQL\'s Serializable Snapshot Isolation, which spots dangerous read/write patterns.\n- Tables (accounts, orders, stock, doctors): the data in the five races.\n- App Retry Loop: reruns a transaction that failed with SQLSTATE 40001 or a deadlock.',
      },
      {
        heading: 'Key decisions',
        body: '- Default to Read Committed (PostgreSQL) or Repeatable Read (MySQL), and fix the races that matter with targeted tools.\n- Lost updates: an atomic UPDATE, SELECT … FOR UPDATE, or a version column; not a stricter level.\n- Reports and exports: Repeatable Read, so every query sees one snapshot.\n- Rules across rows: Serializable with retries, or lock the rows the rule reads.\n- Whatever the level, catch 40001 and deadlocks, and retry the whole transaction.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Higher levels mean more waits (locking) or more failed transactions (snapshot checks).\n- Long transactions hold snapshots: PostgreSQL can\'t clean old row versions (bloat), MySQL\'s undo log grows.\n- Retries must be safe: never send an email or charge a card inside a transaction that may be retried.\n- Replicas: a read replica is behind the primary, a separate problem from isolation.\n- Distributed databases (Spanner, CockroachDB) default to Serializable; CockroachDB also offers Read Committed.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- What is the difference between a non-repeatable read and a phantom?\n- What are the defaults in PostgreSQL and MySQL, and why does it matter?\n- How do you prevent a lost update without changing the isolation level?\n- What is write skew, and which level prevents it?\n- How does MVCC let readers avoid blocking writers?\n- What does your code do on a serialization failure?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Run a transaction at a level, and retry on serialization failures',
        language: 'javascript',
        source: `import pg from 'pg'
const pool = new pg.Pool()

// 40001 = serialization_failure, 40P01 = deadlock_detected: both mean "run it again".
const RETRY = new Set(['40001', '40P01'])

export async function inTransaction(level, work, attempts = 5) {
  for (let i = 1; ; i++) {
    const client = await pool.connect()
    try {
      await client.query(\`BEGIN ISOLATION LEVEL \${level}\`)
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      if (!RETRY.has(err.code) || i === attempts) throw err
      await new Promise((r) => setTimeout(r, 10 * 2 ** i * Math.random()))   // back off, with jitter
    } finally {
      client.release()
    }
  }
}

// Write skew, prevented: at SERIALIZABLE one of two concurrent calls fails and its retry refuses.
export const goOffCall = (name) =>
  inTransaction('SERIALIZABLE', async (db) => {
    const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM doctors WHERE on_call')
    if (n < 2) throw new Error('You are the last doctor on call')
    await db.query('UPDATE doctors SET on_call = false WHERE name = $1', [name])
  })`,
        versions: [
          {
            language: 'java',
            source: `import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.retry.annotation.Backoff;
import org.springframework.retry.annotation.Retryable;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
class OnCallService {
  private final JdbcClient jdbc;
  OnCallService(JdbcClient jdbc) { this.jdbc = jdbc; }

  // Serialization failures (40001) and deadlocks surface as these Spring exceptions; retry the whole method.
  @Retryable(retryFor = { CannotAcquireLockException.class, PessimisticLockingFailureException.class },
             maxAttempts = 5, backoff = @Backoff(delay = 20, multiplier = 2, random = true))
  @Transactional(isolation = Isolation.SERIALIZABLE)
  public void goOffCall(String name) {
    int onCall = jdbc.sql("SELECT count(*) FROM doctors WHERE on_call").query(Integer.class).single();
    if (onCall < 2) throw new IllegalStateException("You are the last doctor on call");
    jdbc.sql("UPDATE doctors SET on_call = false WHERE name = ?").param(name).update();
  }
}`,
          },
        ],
      },
      {
        title: 'Three ways to stop a lost update, at any level',
        language: 'sql',
        source: `-- 1. One atomic statement: the read and the write can't be separated.
UPDATE stock SET stock = stock - 1
WHERE product_id = 3 AND stock > 0
RETURNING stock;                       -- no row back = sold out

-- 2. Pessimistic: lock the row before reading it; the second buyer waits.
BEGIN;
SELECT stock FROM stock WHERE product_id = 3 FOR UPDATE;   -- 10
UPDATE stock SET stock = 9 WHERE product_id = 3;
COMMIT;

-- 3. Optimistic: write only if nobody changed it since you read it.
SELECT stock, version FROM stock WHERE product_id = 3;     -- 10, version 41
UPDATE stock SET stock = 9, version = version + 1
WHERE product_id = 3 AND version = 41;                    -- 0 rows updated = someone else won: re-read and retry`,
      },
      {
        title: 'See and set the level in each database',
        language: 'sql',
        source: `-- PostgreSQL
SHOW default_transaction_isolation;            -- read committed
BEGIN ISOLATION LEVEL REPEATABLE READ;
SHOW transaction_isolation;                    -- repeatable read
COMMIT;

-- MySQL 8
SELECT @@transaction_isolation;                -- REPEATABLE-READ
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;  -- applies to the next transaction only
START TRANSACTION;
SELECT * FROM accounts WHERE id = 7;
COMMIT;`,
      },
    ],
    related: ['Locking', 'Distributed transactions', 'Storage engines'],
  },
  simulator,
}
