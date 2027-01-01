import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// The simulator follows one change to the orders table of an online shop (order 5001, customer 77,
// ₹2,998) from the database to a search index, a cache and a warehouse. It captures the change by
// reading the log, by polling, or with triggers; it can crash the connector after it published,
// stop it for 2 hours, or drop its replication slot; and the sinks either dedupe or just append.
// Numbers: 2k changes a second × 750 bytes of log = 1.5 MB a second; 2 hours = 7,200 s → 10.8 GB;
// a snapshot of 12 million rows at 50k rows a second takes 240 s.

const L0 = 0x16b3a48 // first log position (LSN), in hex: 0/16B3A48
const T0 = Date.UTC(2026, 0, 1, 0, 0, 1) // 1767225601000
const lsnText = (n: number) => `0/${n.toString(16).toUpperCase()}`
const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

const CHANGES = [
  'UPDATE: status PENDING → SHIPPED',
  'INSERT: new order 5002',
  'DELETE: order 5001 removed',
  'Two UPDATEs 2 s apart (SHIPPED, then DELIVERED)',
]
const METHODS = ['Log-based (reads the WAL)', 'Polling (WHERE updated_at > last run)', 'Triggers (change table)']
const OUTAGES = ['No problems', 'Connector crashes after publishing, before saving its position', 'Connector down for 2 hours', 'Replication slot dropped (position lost)']
const SINKS = ['Idempotent (upsert by order id + LSN)', 'Plain append']

interface Row {
  id: number
  customer_id: number
  total: string
  status: string
}
interface Change {
  op: 'c' | 'u' | 'd'
  before: Row | null
  after: Row | null
  lsn: number
  txId: number
  ts: number
}

const row = (id: number, customer: number, total: string, status: string): Row => ({ id, customer_id: customer, total, status })
const PENDING = row(5001, 77, '2998.00', 'PENDING')
const SHIPPED = { ...PENDING, status: 'SHIPPED' }
const DELIVERED = { ...PENDING, status: 'DELIVERED' }
const NEW_ORDER = row(5002, 91, '1499.00', 'PENDING')

function changesFor(kind: string): Change[] {
  const at = (n: number, op: Change['op'], before: Row | null, after: Row | null, ms: number): Change => ({
    op, before, after, lsn: L0 + n * 0x4b, txId: 8841 + n, ts: T0 + ms,
  })
  if (kind === CHANGES[1]) return [at(0, 'c', null, NEW_ORDER, 0)]
  if (kind === CHANGES[2]) return [at(0, 'd', PENDING, null, 0)]
  if (kind === CHANGES[3]) return [at(0, 'u', PENDING, SHIPPED, 0), at(1, 'u', SHIPPED, DELIVERED, 2000)]
  return [at(0, 'u', PENDING, SHIPPED, 0)]
}

const envelope = (c: Change) =>
  JSON.stringify({ before: c.before, after: c.after, source: { connector: 'postgresql', db: 'shop', table: 'orders', lsn: c.lsn, txId: c.txId }, op: c.op, ts_ms: c.ts })

const simulator: Simulator = {
  fields: [
    { id: 'change', label: 'What changes in the orders table', options: CHANGES },
    { id: 'method', label: 'How changes are captured', options: METHODS },
    { id: 'outage', label: 'What goes wrong', options: OUTAGES },
    { id: 'sink', label: 'Search, cache and warehouse consumers', options: SINKS },
  ],
  defaults: { change: CHANGES[0], method: METHODS[0], outage: OUTAGES[0], sink: SINKS[0] },
  run(values) {
    const kind = CHANGES.includes(values.change) ? values.change : CHANGES[0]
    const method = METHODS.includes(values.method) ? values.method : METHODS[0]
    const outage = OUTAGES.includes(values.outage) ? values.outage : OUTAGES[0]
    const idem = values.sink !== SINKS[1]
    const logBased = method === METHODS[0]
    const polling = method === METHODS[1]
    const changes = changesFor(kind)
    const last = changes[changes.length - 1]
    const key = last.after?.id ?? last.before?.id ?? 5001
    const steps: Trace['steps'] = []
    const label = `${logBased ? 'log-based' : polling ? 'polling' : 'triggers'} · ${kind.split(':')[0].toLowerCase()}`

    // 1. The write.
    const sql =
      kind === CHANGES[1]
        ? "INSERT INTO orders (id, customer_id, total, status) VALUES (5002, 91, 1499.00, 'PENDING');"
        : kind === CHANGES[2]
          ? 'DELETE FROM orders WHERE id = 5001;'
          : kind === CHANGES[3]
            ? "UPDATE orders SET status = 'SHIPPED' WHERE id = 5001;   -- 00:00:01.000\nUPDATE orders SET status = 'DELIVERED' WHERE id = 5001; -- 00:00:03.000"
            : "UPDATE orders SET status = 'SHIPPED' WHERE id = 5001;"
    steps.push({
      text: `The Order App changes the orders table, and the Source Database (Postgres) commits it. The app doesn't know that anyone else cares: it has no code for the search index, the cache or the warehouse. That's the point of change data capture (CDC): the database's own record of changes feeds everyone else.${!logBased && !polling ? ' This database has a trigger on orders, so the same transaction also writes a row to the order_changes table.' : ''}`,
      nodes: ['Order App', 'Source Database (Postgres)'],
      data: `${sql}\nCOMMIT;${!logBased && !polling ? `\n-- trigger, same transaction:\nINSERT INTO order_changes (order_id, op, row_before, row_after) VALUES (…);   -- one extra write per change` : ''}`,
    })

    // 2-3. Capture.
    let emitted = changes
    if (logBased) {
      steps.push({
        text: `Before Postgres changes a table page, it appends a record of the change to the Write-Ahead Log (WAL). Postgres does this for crash safety, so CDC costs it no extra write. Each record has a position, the log sequence number (LSN). Here ${changes.length === 1 ? `the change is at LSN ${lsnText(last.lsn)}` : `the changes are at LSN ${lsnText(changes[0].lsn)} and ${lsnText(last.lsn)}`}.`,
        nodes: ['Source Database (Postgres)', 'Write-Ahead Log (WAL)'],
        data: changes.map((c) => `LSN ${lsnText(c.lsn)} (${c.lsn}) · tx ${c.txId} · orders · ${c.op === 'c' ? 'INSERT' : c.op === 'u' ? 'UPDATE' : 'DELETE'} id=${c.after?.id ?? c.before?.id}`).join('\n'),
      })
    } else if (polling) {
      emitted = kind === CHANGES[2] ? [] : kind === CHANGES[3] ? [last] : changes
    }

    if (outage === OUTAGES[2]) {
      steps.push({
        text: `The CDC Connector (Debezium) is down for 2 hours. The writes keep coming. ${logBased ? "A replication slot keeps the log for the connector, so Postgres can't delete it: at 2k changes a second × 750 bytes = 1.5 MB of log a second, 7,200 s of outage keeps 10.8 GB. When the connector returns it continues from its saved position and loses nothing, but a slot that is never read can fill the disk, so set max_slot_wal_keep_size and alert on slot lag." : polling ? 'A polling connector keeps only the time of its last query. When it comes back, one query returns the current state of every row changed in those 2 hours. It misses every row deleted in that time, and every in-between version of a row.' : 'The change table keeps every row, so the connector resumes from the last id it saved and loses nothing. The table grows in the meantime: 2k changes a second × 7,200 s = 14.4 million rows.'}`,
        nodes: ['CDC Connector (Debezium)', logBased ? 'Write-Ahead Log (WAL)' : 'Source Database (Postgres)'],
        data: logBased ? 'SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained FROM pg_replication_slots;\n→ shop_slot | f | 10 GB' : polling ? "SELECT * FROM orders WHERE updated_at > '2026-01-01 00:00:00'  -- one catch-up query" : 'SELECT * FROM order_changes WHERE id > 41807 ORDER BY id  -- resumes where it stopped',
      })
    }

    if (logBased && outage === OUTAGES[3]) {
      steps.push({
        text: `Someone dropped the replication slot, and with it the connector's saved position. The WAL before now may already be deleted, so the connector can't ask "what changed since I stopped?". It must take a snapshot: copy every row of orders (12 million rows at 50k rows a second takes 240 s, 4 minutes), then stream from the LSN where the snapshot began. Events for the change above, made while the slot was gone, are lost as events. Consumers must rebuild from the snapshot (op "r", for read), or the search index and cache can keep stale rows, such as a deleted order.`,
        nodes: ['CDC Connector (Debezium)', 'Source Database (Postgres)', 'Message Broker (Kafka)'],
        data: `snapshot.mode = initial\nSELECT * FROM orders  -- 12 million rows ÷ 50k a second = 240 s\n{ "op": "r", "after": { "id": 5001, … }, "source": { "snapshot": "true" } }`,
      })
    }

    if (emitted.length === 0) {
      steps.push({
        text: `The connector runs its query every 5 seconds. Order 5001 was deleted, so the row is gone and the query can't return it. Nobody is told. The search index still lists order 5001, and the cache still serves it. A polling connector can see rows that exist, never rows that disappeared. Soft deletes (a deleted_at column) or log-based capture fix this.`,
        nodes: ['CDC Connector (Debezium)', 'Source Database (Postgres)', 'Search Index (Elasticsearch)', 'Cache (Redis)'],
        data: "SELECT * FROM orders WHERE updated_at > '2026-01-01 00:00:00'\n→ 0 rows\nsearch index: order 5001 still present  ✗\ncache order:5001: still cached  ✗",
      })
      return { input: `${label} → delete never seen, search and cache stay stale`, steps }
    }

    // Connector reads and turns the change into events.
    const lost = polling && kind === CHANGES[3]
    steps.push({
      text: logBased
        ? `The CDC Connector (Debezium) reads the WAL through a replication slot: a bookmark the database keeps for it, so the log it hasn't read yet is never deleted. Postgres decodes each record into a row change. The connector wraps it as an event with the row before, the row after, the operation (c, u or d) and the LSN. "before" is complete only because the table uses REPLICA IDENTITY FULL.`
        : polling
          ? `Every 5 seconds the CDC Connector (Debezium) runs a query for rows whose updated_at is newer than its last run. It finds ${emitted.length} changed row${emitted.length > 1 ? 's' : ''}. A change waits up to 5 s (2.5 s on average) to be seen, and the query has no "before" image, so the event only holds the new row.${lost ? ' The order changed twice inside one 5 s window, so only the final state, DELIVERED, is seen. SHIPPED never reaches anyone.' : ''}`
          : `The CDC Connector (Debezium) reads new rows from order_changes in id order and turns each into an event. Because the trigger wrote the old and new row, deletes and every in-between version are there, in order. The cost was paid by the database: every write now does a second insert, which at 2k changes a second adds 2k rows a second, 172.8 million rows a day.`,
      nodes: logBased ? ['Write-Ahead Log (WAL)', 'CDC Connector (Debezium)'] : ['Source Database (Postgres)', 'CDC Connector (Debezium)'],
      data: emitted.map((c) => (polling ? envelope({ ...c, before: null }) : envelope(c))).join('\n'),
    })

    const dup = outage === OUTAGES[1]
    steps.push({
      text: `The connector checks the event's shape against the Schema Registry, then publishes it to the Message Broker (Kafka), topic shop.public.orders. The message key is the order id (${key}), so every change to one order goes to the same partition and stays in order. Kafka acknowledges the write.${dup ? ' Now the connector crashes, before it saves its position.' : ''}`,
      nodes: ['CDC Connector (Debezium)', 'Schema Registry', 'Message Broker (Kafka)'],
      data: `key: { "id": ${key} }\nvalue: ${envelope(last)}\nschema: orders-value v3 (compatible)\nacks=all → committed`,
    })

    if (dup) {
      steps.push({
        text: `The connector restarts. Its last saved position is the LSN before this change, so it reads the change again and publishes it a second time. That is normal: CDC delivers at least once, never exactly once. Duplicates carry the same LSN, and the consumers below decide what to do with them.`,
        nodes: ['CDC Connector (Debezium)', 'Write-Ahead Log (WAL)', 'Message Broker (Kafka)'],
        data: `restart → resume from confirmed_flush_lsn ${lsnText(last.lsn - 0x4b)}\nre-read LSN ${lsnText(last.lsn)} → publish again\ntopic shop.public.orders: 2 messages with lsn ${last.lsn}`,
      })
    } else if (logBased) {
      steps.push({
        text: `Only after Kafka acknowledges does the connector tell Postgres "I've handled everything up to LSN ${lsnText(last.lsn)}". Postgres can now delete the log before that point. If the connector saved the position before the ack, a crash would lose the event. Saving it after means a crash may repeat one.`,
        nodes: ['CDC Connector (Debezium)', 'Write-Ahead Log (WAL)'],
        data: `confirmed_flush_lsn = ${lsnText(last.lsn)}\nWAL older than this can be recycled`,
      })
    }

    // Consumers.
    const copies = dup ? 2 : 1
    const isDelete = last.op === 'd'
    const lateText = outage === OUTAGES[2] ? ' They are 2 hours late, and catch up in order.' : ''
    steps.push({
      text: `The Search Indexer reads the topic. ${isDelete ? 'For a delete it removes the document.' : `It writes the document with the LSN as its version: Elasticsearch ignores a write whose version is not higher, so ${dup ? 'the duplicate is dropped' : 'an old event can never overwrite a newer one'}.`}${lateText}`,
      nodes: ['Message Broker (Kafka)', 'Search Indexer', 'Search Index (Elasticsearch)'],
      data: isDelete
        ? `DELETE /orders/_doc/${key}`
        : `PUT /orders/_doc/${key}?version=${last.lsn}&version_type=external\n{ "status": "${last.after?.status}", "total": ${last.after?.total} }${dup ? `\n→ 2nd copy: 409 version_conflict (version ${last.lsn} already stored): skipped ✓` : ''}`,
    })

    steps.push({
      text: `The Cache Invalidator deletes the cached copy, so the next read loads fresh data from the database. This is the easy case: deleting a key twice is harmless, so duplicates need no care. It beats expiry timers (TTL) because the cache is fixed in about a second, not after minutes.`,
      nodes: ['Message Broker (Kafka)', 'Cache Invalidator', 'Cache (Redis)'],
      data: `DEL order:${key}${dup ? '\nDEL order:' + key + '   -- repeat: returns 0, nothing to do ✓' : ''}`,
    })

    const total = Number(last.after?.total ?? last.before?.total ?? 0)
    const counted = idem ? 1 : copies
    steps.push({
      text: idem
        ? `The Warehouse Loader merges each event into the Data Warehouse by (order id, LSN), so a repeated event changes nothing. Revenue for this order stays ${rupees(total)}.`
        : copies === 1
          ? `The Warehouse Loader appends every event as a new row in orders_history. With one copy that is correct: ${rupees(total)}. But it relies on nothing repeating, and CDC can repeat.`
          : `The Warehouse Loader just appends rows, so the repeated event becomes a second row. Revenue for order ${key} is now ${rupees(total * counted)} instead of ${rupees(total)}. Merge by (order id, LSN) instead of appending.`,
      nodes: ['Message Broker (Kafka)', 'Warehouse Loader', 'Data Warehouse'],
      data: idem
        ? `MERGE INTO orders_history h USING staged s ON h.order_id = s.order_id AND h.lsn = s.lsn\nWHEN NOT MATCHED THEN INSERT …;\n→ ${copies} event${copies > 1 ? 's' : ''} in, 1 row stored ✓`
        : `INSERT INTO orders_history (order_id, lsn, op, total) VALUES (${key}, ${last.lsn}, '${last.op}', ${total});${copies > 1 ? `\nINSERT … again\nSELECT SUM(total) WHERE order_id = ${key} → ${rupees(total * counted)}  ✗ double counted` : ''}`,
    })

    const bad = (!idem && copies > 1) || lost || (outage === OUTAGES[3] && logBased)
    return {
      input: `${label} · ${outage === OUTAGES[0] ? 'all consumers updated' : outage === OUTAGES[1] ? (idem ? 'duplicate skipped by every consumer' : `duplicate counted: ${rupees(total * counted)}`) : outage === OUTAGES[2] ? (logBased ? '2 h late, nothing lost' : polling ? '2 h late, in-between changes lost' : '2 h late, nothing lost') : logBased ? 'snapshot taken, consumers rebuild' : 'no slot to lose'}${bad && lost ? ' · SHIPPED never seen' : ''}`,
      steps,
    }
  },
}

export const changeDataCapture: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'change-data-capture',
  title: 'Change Data Capture (CDC)',
  blurb: 'Stream every row change from a database to search, cache and warehouse by reading its log',
  guides: ['change-data-capture-key-to-leverage-real-time-data', 'delivery-semantics', 'top-eventual-consistency-patterns-you-must-know'],
  takeaways: [
    'CDC turns a database into a stream of events: every insert, update and delete, with the row before and after, in commit order.',
    'Log-based CDC reads the write-ahead log the database already writes, so it adds almost no load and never misses a delete. Polling misses deletes and in-between versions.',
    'The connector remembers its position in the log (the LSN) and saves it only after Kafka acknowledges, so a crash repeats an event rather than losing it.',
    'Delivery is at least once, so every consumer must handle duplicates: version by LSN in search, merge by (id, LSN) in the warehouse.',
    'A replication slot that nobody reads keeps the log for ever and can fill the database disk. Alert on its lag.',
    'To start, a connector takes a snapshot of the whole table, then streams from the log position where the snapshot began.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'source', label: 'Source' },
      { id: 'pipe', label: 'Pipeline' },
      { id: 'sinks', label: 'Consumers' },
    ],
    nodes: [
      { id: 'app', label: 'Order App', shape: 'ellipse', color: 'blue', group: null },
      { id: 'db', label: 'Source Database (Postgres)', shape: 'rectangle', color: 'green', group: 'source' },
      { id: 'wal', label: 'Write-Ahead Log (WAL)', shape: 'rectangle', color: 'green', group: 'source' },
      { id: 'conn', label: 'CDC Connector (Debezium)', shape: 'rectangle', color: 'orange', group: 'pipe' },
      { id: 'registry', label: 'Schema Registry', shape: 'rectangle', color: 'violet', group: 'pipe' },
      { id: 'kafka', label: 'Message Broker (Kafka)', shape: 'rectangle', color: 'yellow', group: 'pipe' },
      { id: 'indexer', label: 'Search Indexer', shape: 'rectangle', color: 'orange', group: 'sinks' },
      { id: 'search', label: 'Search Index (Elasticsearch)', shape: 'rectangle', color: 'green', group: 'sinks' },
      { id: 'inval', label: 'Cache Invalidator', shape: 'rectangle', color: 'orange', group: 'sinks' },
      { id: 'cache', label: 'Cache (Redis)', shape: 'rectangle', color: 'red', group: 'sinks' },
      { id: 'loader', label: 'Warehouse Loader', shape: 'rectangle', color: 'orange', group: 'sinks' },
      { id: 'dw', label: 'Data Warehouse', shape: 'rectangle', color: 'green', group: 'sinks' },
    ],
    edges: [
      { from: 'app', to: 'db', label: 'INSERT / UPDATE / DELETE', dashed: false },
      { from: 'db', to: 'wal', label: 'log record first', dashed: false },
      { from: 'conn', to: 'wal', label: 'read via replication slot', dashed: false },
      { from: 'conn', to: 'db', label: 'initial snapshot', dashed: true },
      { from: 'conn', to: 'registry', label: 'check row schema', dashed: false },
      { from: 'conn', to: 'kafka', label: 'publish, key = row id', dashed: false },
      { from: 'conn', to: 'wal', label: 'confirm LSN after ack', dashed: true },
      { from: 'kafka', to: 'indexer', label: 'orders topic', dashed: false },
      { from: 'indexer', to: 'search', label: 'upsert, version = LSN', dashed: false },
      { from: 'kafka', to: 'inval', label: 'orders topic', dashed: false },
      { from: 'inval', to: 'cache', label: 'DEL order:id', dashed: false },
      { from: 'kafka', to: 'loader', label: 'orders topic', dashed: false },
      { from: 'loader', to: 'dw', label: 'merge by id + LSN', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'orders',
        name: 'orders',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'customer_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'total', type: 'numeric(10,2)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'updated_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(updated_at): only a polling connector needs it'],
      },
      {
        id: 'order_changes',
        name: 'order_changes',
        columns: [
          { name: 'id', type: 'bigserial', pk: true, fk: null, nullable: false, unique: false },
          { name: 'order_id', type: 'bigint', pk: false, fk: 'orders.id', nullable: false, unique: false },
          { name: 'op', type: 'char(1)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'row_before', type: 'jsonb', pk: false, fk: null, nullable: true, unique: false },
          { name: 'row_after', type: 'jsonb', pk: false, fk: null, nullable: true, unique: false },
          { name: 'changed_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(id): the trigger-based connector reads in id order'],
      },
      {
        id: 'orders_history',
        name: 'orders_history',
        columns: [
          { name: 'order_id', type: 'bigint', pk: true, fk: 'orders.id', nullable: false, unique: false },
          { name: 'lsn', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'op', type: 'char(1)', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'total', type: 'numeric(10,2)', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(order_id, lsn): the merge key that makes duplicates harmless'],
      },
    ],
    relations: [
      { from: 'orders', to: 'order_changes', kind: 'one-to-many', label: 'trigger writes' },
      { from: 'orders', to: 'orders_history', kind: 'one-to-many', label: 'warehouse copy' },
    ],
  },
  explanation: {
    title: 'Change Data Capture (CDC)',
    summary:
      'A shop keeps its orders in Postgres, but search, the cache and the analytics warehouse all need to know when an order changes. Change data capture reads the database\'s own log of changes and streams each one, in order, to everyone who needs it. The app writes only to its database. This topic compares reading the log, polling and triggers, and shows how a crash, a long outage and a lost position are handled.',
    sections: [
      {
        heading: 'Overview',
        body: 'Order 5001 moves from PENDING to SHIPPED. Three other systems must hear about it: the search index (so "my orders" is right), the cache (so nobody reads the old status) and the warehouse (so reports are right). The first idea is for the app to update all four places. That is the dual-write problem: if one write fails, the systems disagree for ever, and every new consumer means new app code. CDC reverses it. The app writes one place, the database. A connector reads the database\'s change log and publishes each change to Kafka. Each consumer reads Kafka at its own pace.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Send every insert, update and delete of the orders table to several consumers, with the row before and after.\n- Keep the changes of one row in the order they were committed.\n- Lose nothing if the connector or a consumer crashes or is down for hours.\n- Add no code to the app, and little load to the database.\n\nWhat it may do:\n- Deliver an event more than once (at-least-once), if consumers can cope.\n- Be a second or two late.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Peak 2k row changes a second. Postgres writes about 750 bytes of log per change (the new row, and the old one with REPLICA IDENTITY FULL): 2k × 750 = 1.5 MB a second.\n- A 2-hour connector outage keeps 7,200 s × 1.5 MB = 10.8 GB of log in the replication slot. Size the disk for this, and alert before it fills.\n- Each Kafka event is about 500 bytes: 2k × 500 = 1 MB a second = 86.4 GB a day. Seven days of retention is 604.8 GB; with 3 copies (replication factor 3), about 1.8 TB.\n- An initial snapshot of 12 million rows at 50k rows a second takes 240 s (4 minutes).\n- Trigger-based CDC adds one row per change: 2k a second = 172.8 million rows a day in the change table.',
      },
      {
        heading: 'Step by step',
        body: '1. The Order App updates a row, and the Source Database (Postgres) commits.\n2. Postgres first appends the change to the Write-Ahead Log (WAL).\n3. The CDC Connector (Debezium) reads the log through a replication slot and builds an event with the row before and after.\n4. The connector checks the event shape with the Schema Registry and publishes it to the Message Broker (Kafka), keyed by row id.\n5. After Kafka acknowledges, the connector confirms its position (LSN) so Postgres can recycle the log.\n6. The Search Indexer reads the topic and writes to the Search Index (Elasticsearch), using the LSN as the version.\n7. The Cache Invalidator deletes the key in the Cache (Redis).\n8. The Warehouse Loader merges the event into the Data Warehouse by (order id, LSN).',
      },
      {
        heading: 'Components',
        body: '- Order App: writes to its own database only.\n- Source Database (Postgres): the system of record. Needs wal_level = logical and a replication slot.\n- Write-Ahead Log (WAL): the log Postgres writes before every change, for crash safety. CDC reads it.\n- CDC Connector (Debezium): decodes the log into events, takes the first snapshot and remembers its position.\n- Schema Registry: stores each version of the event shape and refuses changes that would break consumers.\n- Message Broker (Kafka): keeps the events, one topic per table, partitioned by row id.\n- Search Indexer: turns events into documents; version by LSN.\n- Search Index (Elasticsearch): the search copy of orders.\n- Cache Invalidator: deletes the cache key when its row changes.\n- Cache (Redis): fast copy of hot orders.\n- Warehouse Loader: batches events and merges them by (order id, LSN).\n- Data Warehouse: the history used for reports.',
      },
      {
        heading: 'Key decisions',
        body: '- Log, polling or triggers: the log sees every change, including deletes, adds no writes and has the lowest delay. Polling is simple but misses deletes and in-between versions. Triggers see everything but double every write. Choose the log when you can.\n- Key by row id, so one row\'s changes stay in order inside one partition. Order across rows is not kept.\n- Save the position after the broker acknowledges: a crash then repeats an event instead of losing it.\n- Make consumers idempotent: version by LSN, delete by key, merge by (id, LSN).\n- Snapshot, then stream from the position where the snapshot started.\n- Use a Schema Registry and only compatible changes, so a new column doesn\'t break old consumers.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Connector crash: it restarts from its saved position and may repeat one event.\n- Connector down for hours: the slot keeps the log (10.8 GB for 2 hours here). Nothing is lost, but set max_slot_wal_keep_size and alert on slot lag, or the disk fills and the database stops.\n- Slot dropped: the position is gone. Take a new snapshot (4 minutes for 12 million rows) and rebuild the consumers from it.\n- One huge transaction: its events appear only at commit, so consumers see a burst.\n- Many tables: run one connector per database, not per table; the slot is per database.\n- Failover: a replication slot lives on the primary. After a promotion, recreate it, or use a version that keeps slots on standbys, and snapshot if needed.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why not have the app write to Kafka as well as the database?\n- Log-based CDC or polling: what does each miss?\n- A consumer gets the same event twice. What happens?\n- How do you start CDC on a table that already has 12 million rows?\n- The connector is down for 2 hours. What happens to the database?\n- How do you keep the cache from serving a deleted order?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Turn on log-based CDC in Postgres (SQL)',
        language: 'sql',
        source: `-- The log must carry enough detail to rebuild rows (needs a restart): wal_level = logical.
ALTER SYSTEM SET wal_level = 'logical';
-- Keep the old row in every update and delete record, so events have a full "before".
ALTER TABLE orders REPLICA IDENTITY FULL;
-- Which tables to publish.
CREATE PUBLICATION shop_pub FOR TABLE orders;
-- A slot is the connector's bookmark: Postgres keeps all log the slot has not read.
SELECT pg_create_logical_replication_slot('shop_slot', 'pgoutput');
-- Watch it: a slot nobody reads keeps log for ever.
SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained
FROM pg_replication_slots;`,
      },
      {
        title: 'An idempotent consumer: version by LSN',
        language: 'javascript',
        source: `// Events can arrive twice or late. Remember the highest LSN applied per row and skip anything not newer.
const applied = new Map() // orderId -> highest LSN applied (in production: a column in the target)

function apply(event, index) {
  const id = event.after?.id ?? event.before.id
  if ((applied.get(id) ?? -1) >= event.source.lsn) return 'skipped' // duplicate or old
  applied.set(id, event.source.lsn)
  if (event.op === 'd') index.delete(id)
  else index.set(id, event.after)
  return 'applied'
}

const index = new Map()
const e = { op: 'u', before: { id: 5001, status: 'PENDING' }, after: { id: 5001, status: 'SHIPPED' }, source: { lsn: 23804488 } }
console.log(apply(e, index), apply(e, index)) // applied skipped`,
        versions: [
          {
            language: 'python',
            source: `# Events can arrive twice or late. Remember the highest LSN applied per row and skip anything not newer.
applied = {}  # order id -> highest LSN applied (in production: a column in the target)

def apply(event, index):
    row = event["after"] or event["before"]
    if applied.get(row["id"], -1) >= event["source"]["lsn"]:
        return "skipped"  # duplicate or old
    applied[row["id"]] = event["source"]["lsn"]
    if event["op"] == "d":
        index.pop(row["id"], None)
    else:
        index[row["id"]] = event["after"]
    return "applied"`,
          },
          {
            language: 'java',
            source: `// Events can arrive twice or late. Remember the highest LSN applied per row and skip anything not newer.
Map<Long, Long> applied = new HashMap<>(); // order id -> highest LSN applied

String apply(ChangeEvent e, Map<Long, Row> index) {
  long id = e.after() != null ? e.after().id() : e.before().id();
  if (applied.getOrDefault(id, -1L) >= e.lsn()) return "skipped"; // duplicate or old
  applied.put(id, e.lsn());
  if (e.op() == 'd') index.remove(id);
  else index.put(id, e.after());
  return "applied";
}`,
          },
        ],
      },
      {
        title: 'A polling "CDC" and what it misses',
        language: 'javascript',
        source: `// Every 5 s: fetch rows changed since the last run. Simple, but it can't see deletes,
// and two updates inside one window collapse into the last one.
let since = '2026-01-01T00:00:00Z'

async function poll(db, publish) {
  const { rows } = await db.query('SELECT * FROM orders WHERE updated_at > $1 ORDER BY updated_at', [since])
  for (const r of rows) await publish({ op: 'u', after: r })
  if (rows.length) since = rows[rows.length - 1].updated_at // a row deleted since the last run is not in rows
}
setInterval(() => poll(db, publish), 5000)`,
        versions: [
          {
            language: 'python',
            source: `# Every 5 s: fetch rows changed since the last run. Simple, but it can't see deletes,
# and two updates inside one window collapse into the last one.
import time

since = "2026-01-01T00:00:00Z"

def poll(db, publish):
    global since
    rows = db.query("SELECT * FROM orders WHERE updated_at > %s ORDER BY updated_at", (since,))
    for r in rows:
        publish({"op": "u", "after": r})
    if rows:
        since = rows[-1]["updated_at"]  # a row deleted since the last run is not in rows

while True:
    poll(db, publish)
    time.sleep(5)`,
          },
        ],
      },
    ],
    related: ['Saga and outbox', 'Kafka', 'Database replication', 'Distributed cache', 'Search engine'],
  },
  simulator,
}
