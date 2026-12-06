import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// The simulator pages through 1 million orders, newest first, the way Postgres really does it.
// The rows are computed, not stored: order id N was placed at 1 Jan 2026 00:00 IST + N × 28 s, so
// the newest is id 1,000,000. The costs come from a real run (PGlite, Postgres compiled to
// WebAssembly, in Node) with an index on (created_at DESC, id DESC):
//   OFFSET 119,980 (page 6,000): 19.6 ms, 1,463 buffer pages, 120k index entries walked
//   keyset after (created_at, id): 0.44 ms, 4 buffer pages, 20 entries, at any depth
//   COUNT(*) over 1 million rows: 77 ms
// so OFFSET costs about 0.5 ms + 0.16 µs for every row it walks. A real server is faster per row;
// the shape (cost grows with the page number) is the same.

const TOTAL = 1_000_000
const BASE = Date.UTC(2025, 11, 31, 18, 30, 0) // 1 Jan 2026 00:00 IST
const STEP_MS = 28_000
const MS_PER_ROW = 0.00016
const KEYSET_MS = 0.44
const COUNT_MS = 77
const ROWS_PER_BUFFER = 82 // 120k rows walked touched 1,463 buffer pages

/** IST timestamp of order `id`, as Postgres prints it with timezone Asia/Kolkata. */
function placedAt(id: number): string {
  const d = new Date(BASE + id * STEP_MS + 5.5 * 3600_000)
  return d.toISOString().slice(0, 19).replace('T', ' ') + '+05:30'
}
const idAt = (position: number, inserted: number) => TOTAL + inserted - position // newest first
const encode = (key: { t: string; id: number }) => btoa(JSON.stringify(key)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const PAGES: Record<string, number> = { '1': 1, '100': 100, '1k': 1000, '4k': 4000, '6k': 6000, '50k (the last)': 50000 }
const METHODS = ['OFFSET (page numbers)', 'Keyset cursor (after the last row)']
const SIZES = ['20', '50', '100']
const INSERTS: Record<string, number> = { 'None': 0, '5 new orders arrive before the next page': 5 }
const COUNTS = ['No total', 'Estimated total', 'Exact COUNT(*)']

/** Whole thousands the short way (120k); exact values such as 119,980 stay exact. */
const num = (n: number) => (n >= 10000 && n % 1000 === 0 ? shortNumber(n) : n.toLocaleString('en-US'))
const ms = (n: number) => (n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : Math.round(n).toString())

const simulator: Simulator = {
  fields: [
    { id: 'page', label: 'Go to page', options: Object.keys(PAGES) },
    { id: 'method', label: 'Pagination', options: METHODS },
    { id: 'size', label: 'Rows per page', options: SIZES },
    { id: 'inserts', label: 'While reading', options: Object.keys(INSERTS) },
    { id: 'count', label: 'Show a total', options: COUNTS },
  ],
  defaults: { page: '6k', method: METHODS[0], size: '20', inserts: 'None', count: 'No total' },
  run(values) {
    const size = SIZES.includes(values.size) ? Number(values.size) : 20
    const lastPage = Math.ceil(TOTAL / size)
    const page = Math.min(PAGES[values.page] ?? 6000, lastPage)
    const keyset = values.method === METHODS[1]
    const inserted = INSERTS[values.inserts] ?? 0
    const countMode = COUNTS.includes(values.count) ? values.count : COUNTS[0]
    const offset = (page - 1) * size
    const steps: Trace['steps'] = []

    // The last row the client saw on the previous page (with no new orders yet).
    const prevLast = page > 1 ? { id: idAt(offset - 1, 0), t: placedAt(idAt(offset - 1, 0)) } : null
    const cursor = prevLast ? encode(prevLast) : null

    steps.push({
      text: keyset
        ? `The Client (infinite scroll) asks for the next ${size} orders. It doesn't send a page number: it sends back the cursor the last response gave it, an opaque string. Page ${shortNumber(page)} costs the same to ask for as page 2.`
        : `The Client (infinite scroll) asks for page ${shortNumber(page)}, ${size} rows a page. The API Server (GET /orders) works out the offset: (${shortNumber(page)} − 1) × ${size} = ${num(offset)} rows to skip.`,
      nodes: ['Client (infinite scroll)', 'API Server (GET /orders)'],
      data: keyset
        ? page === 1
          ? `GET /orders?limit=${size}`
          : `GET /orders?limit=${size}&cursor=${cursor}`
        : `GET /orders?page=${page}&limit=${size}`,
    })

    if (keyset) {
      steps.push({
        text: page === 1
          ? 'OFFSET or Cursor? This is the first page, so there is no cursor yet: start at the newest order.'
          : `OFFSET or Cursor? A cursor came in. The Cursor Codec (base64 key) decodes it back into the sort key of the last row the client saw: created_at and id. The id breaks ties when two orders share a timestamp.`,
        nodes: ['OFFSET or Cursor?', 'Cursor Codec (base64 key)'],
        data: page === 1 ? 'no cursor → first page' : `cursor ${cursor}\n→ base64url decode →\n${JSON.stringify(prevLast)}`,
      })
    } else {
      steps.push({
        text: `OFFSET or Cursor? Page numbers mean OFFSET. The query asks for ${size} rows, but tells Postgres to skip ${num(offset)} first.`,
        nodes: ['OFFSET or Cursor?'],
        data: `offset = (page − 1) × limit = (${page} − 1) × ${size} = ${num(offset)}`,
      })
    }

    const sql = keyset
      ? page === 1
        ? `SELECT id, created_at, total FROM orders\nORDER BY created_at DESC, id DESC\nLIMIT ${size};`
        : `SELECT id, created_at, total FROM orders\nWHERE (created_at, id) < ('${prevLast!.t}', ${prevLast!.id})\nORDER BY created_at DESC, id DESC\nLIMIT ${size};`
      : `SELECT id, created_at, total FROM orders\nORDER BY created_at DESC, id DESC\nLIMIT ${size} OFFSET ${offset};`

    const walked = keyset ? size : offset + size
    const queryMs = keyset ? KEYSET_MS : 0.5 + walked * MS_PER_ROW
    const buffers = keyset ? 4 : Math.max(4, Math.round(walked / ROWS_PER_BUFFER))
    steps.push({
      text: keyset
        ? `The Postgres Planner uses the Index (created_at, id). It goes down the B-tree (about 3 levels for 1 million entries) straight to the cursor's key, then reads the next ${size} entries and their rows from the Orders Table. Nothing is skipped.`
        : `The Postgres Planner uses the Index (created_at, id) to read in order, but an index can't jump to "row number ${num(offset)}". It walks ${num(walked)} entries from the newest, fetching each row from the Orders Table.`,
      nodes: ['Postgres Planner', 'Index (created_at, id)', 'Orders Table'],
      data: `${sql}\n\nLimit (rows=${size})\n  -> Index Scan using orders_created_id on orders (rows=${walked})${keyset && page > 1 ? '\n       Index Cond: (ROW(created_at, id) < ROW(…))' : ''}\n       Buffers: shared hit=${buffers}`,
    })

    if (!keyset && offset > 0) {
      steps.push({
        text: `Every one of those ${num(offset)} rows was found, read and then thrown away into Skipped Rows (thrown away). Only the last ${size} go back. The cost grows with the page number: page ${shortNumber(page)} reads ${shortNumber(Math.round(walked / size))} times more rows than page 1.`,
        nodes: ['Skipped Rows (thrown away)', 'Orders Table'],
        data: `rows read: ${num(walked)}\nrows returned: ${size}\nrows thrown away: ${num(offset)} (${((offset / walked) * 100).toFixed(2)}%)\nquery time: about ${ms(queryMs)} ms (keyset at the same depth: ${KEYSET_MS} ms)`,
      })
    }

    let totalMs = queryMs
    if (countMode !== COUNTS[0]) {
      const exact = countMode === COUNTS[2]
      totalMs += exact ? COUNT_MS : 0.1
      steps.push({
        text: exact
          ? `To print "page ${shortNumber(page)} of ${shortNumber(lastPage)}", the API Server runs COUNT(*). Postgres has no stored row count: it reads all 1 million rows (or the whole index) on every request. That costs about ${COUNT_MS} ms, more than the page itself.`
          : 'Total Count (estimate) reads the planner\'s own estimate from pg_class, updated by ANALYZE and autovacuum. It is close, not exact, and costs almost nothing. Show it as "about 1 million orders".',
        nodes: ['Total Count (estimate)', 'Postgres Planner'],
        data: exact
          ? `SELECT count(*) FROM orders;\n→ ${TOTAL}   (about ${COUNT_MS} ms, every request)`
          : `SELECT reltuples::bigint FROM pg_class WHERE relname = 'orders';\n→ ${TOTAL}   (about 0.1 ms)`,
      })
    }

    const first = idAt(offset, keyset ? 0 : inserted)
    const rows = Array.from({ length: Math.min(size, 3) }, (_, i) => {
      const id = keyset ? idAt(offset + i, 0) : first - i
      return { id, created_at: placedAt(id) }
    })

    if (inserted && page > 1) {
      const dupes = Array.from({ length: Math.min(inserted, size) }, (_, i) => idAt(offset - inserted + i, 0))
      steps.push({
        text: keyset
          ? `While the user read the last page, ${inserted} new orders arrived. They sort before the cursor, so the next page simply continues after order ${prevLast!.id}: no repeats, no gaps. The new orders show up when the user scrolls back to the top.`
          : `While the user read the last page, ${inserted} new orders arrived at the top. Every row moved down ${inserted} places, so OFFSET ${num(offset)} now lands ${inserted} rows earlier: the first ${dupes.length} rows of this page are the last ${dupes.length} the user already saw. Deletes do the opposite and skip rows.`,
        nodes: keyset ? ['Cursor Codec (base64 key)', 'Index (created_at, id)'] : ['Orders Table', 'Skipped Rows (thrown away)'],
        data: keyset
          ? `cursor key: (${prevLast!.t}, ${prevLast!.id})\nfirst row now: order ${idAt(offset, 0)} ✓ (next after the cursor)`
          : `previous page ended with orders: …, ${dupes.join(', ')}\nthis page starts with orders: ${dupes.join(', ')} ← shown twice`,
      })
    }

    const next = keyset ? encode({ t: placedAt(idAt(offset + size - 1, 0)), id: idAt(offset + size - 1, 0) }) : null
    const body = keyset
      ? { items: [...rows, '…'], next_cursor: page < lastPage ? next : null }
      : { items: [...rows, '…'], page, limit: size, ...(countMode === COUNTS[0] ? {} : { total: TOTAL, pages: lastPage }) }
    steps.push({
      text: keyset
        ? `The JSON Response (items + next_cursor) carries the ${size} orders and a new cursor built from the last one. The Client (infinite scroll) sends it back to load more. It can't jump to page 40k, but every page is equally fast.`
        : `The JSON Response (items + next_cursor) carries the ${size} orders and the page number. The user can jump to any page, but deep pages keep getting slower, and they drift when data changes.`,
      nodes: ['JSON Response (items + next_cursor)', 'Client (infinite scroll)'],
      data: `${JSON.stringify(body, null, 1)}\n\ndatabase time: about ${ms(totalMs)} ms · rows read: ${num(walked)}`,
    })

    return {
      input: `page ${shortNumber(page)} · ${keyset ? 'keyset' : 'OFFSET'} · ${size} a page${inserted ? ` · +${inserted} new` : ''}${countMode !== COUNTS[0] ? ` · ${countMode === COUNTS[2] ? 'exact count' : 'estimate'}` : ''} → ${num(walked)} rows read, about ${ms(totalMs)} ms`,
      steps,
    }
  },
}

export const pagination: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'pagination',
  title: 'Pagination at Scale: Offset vs Cursor',
  blurb: 'Why page 6,000 is slow with OFFSET, and how keyset cursors make every page cost the same',
  guides: ['how-do-we-perform-pagination-in-api-design'],
  takeaways: [
    'OFFSET makes the database read and throw away every skipped row, so page 6,000 reads 120k rows to return 20.',
    'Keyset (cursor) pagination asks for rows after the last one you saw, so an index finds the spot directly and every page costs the same.',
    'Sort by a unique key, such as (created_at, id), so rows with the same timestamp are never skipped or repeated.',
    'Offset pages drift when rows are added or deleted; a cursor is a position by value, so it doesn\'t.',
    'Cursors give up jumping to page N; cap page depth or use search instead when users truly need it.',
    'Don\'t run COUNT(*) on every request for a big table; show an estimate or "more than 10k".',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'api', label: 'API' },
      { id: 'db', label: 'Postgres' },
    ],
    nodes: [
      { id: 'client', label: 'Client (infinite scroll)', shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: 'API Server (GET /orders)', shape: 'rectangle', color: 'violet', group: 'api' },
      { id: 'mode', label: 'OFFSET or Cursor?', shape: 'diamond', color: 'violet', group: 'api' },
      { id: 'codec', label: 'Cursor Codec (base64 key)', shape: 'rectangle', color: 'violet', group: 'api' },
      { id: 'planner', label: 'Postgres Planner', shape: 'rectangle', color: 'violet', group: 'db' },
      { id: 'index', label: 'Index (created_at, id)', shape: 'rectangle', color: 'green', group: 'db' },
      { id: 'table', label: 'Orders Table', shape: 'rectangle', color: 'green', group: 'db' },
      { id: 'skipped', label: 'Skipped Rows (thrown away)', shape: 'rectangle', color: 'orange', group: 'db' },
      { id: 'count', label: 'Total Count (estimate)', shape: 'rectangle', color: 'red', group: 'db' },
      { id: 'resp', label: 'JSON Response (items + next_cursor)', shape: 'rectangle', color: 'violet', group: 'api' },
    ],
    edges: [
      { from: 'client', to: 'api', label: '?page=N or ?cursor=…', dashed: false },
      { from: 'api', to: 'mode', label: '', dashed: false },
      { from: 'mode', to: 'planner', label: 'OFFSET (page − 1) × limit', dashed: false },
      { from: 'mode', to: 'codec', label: 'cursor', dashed: false },
      { from: 'codec', to: 'planner', label: 'WHERE (created_at, id) < key', dashed: false },
      { from: 'planner', to: 'index', label: 'index scan', dashed: false },
      { from: 'index', to: 'table', label: 'fetch rows', dashed: false },
      { from: 'table', to: 'skipped', label: 'OFFSET: read, then discarded', dashed: true },
      { from: 'planner', to: 'count', label: 'pg_class.reltuples', dashed: true },
      { from: 'table', to: 'resp', label: 'limit rows', dashed: false },
      { from: 'codec', to: 'resp', label: 'next_cursor from the last row', dashed: true },
      { from: 'resp', to: 'client', label: 'load more', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'customers',
        name: 'customers',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'orders',
        name: 'orders',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'customer_id', type: 'bigint', pk: false, fk: 'customers.id', nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'total', type: 'numeric(10,2)', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [
          '(created_at DESC, id DESC): the sort key of every page, unique because id is',
          '(customer_id, created_at DESC, id DESC): "my orders", paged the same way',
        ],
      },
    ],
    relations: [{ from: 'customers', to: 'orders', kind: 'one-to-many', label: 'places' }],
  },
  explanation: {
    title: 'Pagination at Scale: Offset vs Cursor',
    summary:
      'Pagination splits a long list into pages. The easy way, LIMIT 20 OFFSET 119980, makes the database read every row it skips, so page 6,000 reads 120k rows to return 20 and gets slower the deeper you go. Keyset (cursor) pagination remembers the last row\'s sort key instead and asks for rows after it, so an index finds the spot directly and every page costs the same. It also stops pages from repeating rows when new data arrives. The trade-off is that you can\'t jump straight to page 4,000.',
    sections: [
      {
        heading: 'Overview',
        body: 'An orders table has 1 million rows, newest first, 20 a page. That is 50k pages.\n\nWith OFFSET, page N means "skip (N − 1) × 20 rows, then return 20". A database can\'t jump to "row number 119,980": even with an index, it walks the index from the start and counts. So page 6,000 reads 120k rows and throws away 119,980.\n\nMeasured on Postgres (PGlite) with 1 million orders and an index on (created_at, id):\n- page 1: 0.56 ms\n- page 1k: 3.7 ms\n- page 4k: 13.7 ms\n- page 6k: 19.6 ms\n- page 50k: 173 ms\n\nWith a keyset cursor, the next page means "the 20 rows that sort after (created_at, id) of the last row I saw". The index goes straight there. Page 6,000 took 0.44 ms, the same as page 2.\n\nThe simulator pages through those 1 million orders both ways. Try page 6k with OFFSET, then with a cursor, then add 5 new orders while reading.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Show a customer\'s orders, newest first, in pages of 20.\n- Load the next page as the user scrolls.\n- Never show the same order twice, or skip one, when new orders arrive.\n\nHow well it must do it:\n- Every page in under 10 ms of database time, however deep.\n- Work the same for 1k rows or 1 billion.',
      },
      {
        heading: 'Capacity estimates',
        body: '- 1 million orders ÷ 20 a page = 50k pages.\n- Page 6,000 with OFFSET: (6,000 − 1) × 20 = 119,980 rows skipped, 120k read. In the test that touched 1,463 buffer pages (8 KB each, about 11.4 MB) against 4 pages (32 KB) for the cursor.\n- Cost per row walked: (19.6 ms − 0.5 ms) ÷ 120k ≈ 0.16 µs here. A real server on fast disks is quicker, but the cost still grows with the page number.\n- If 50 users a second hit page 6,000, OFFSET spends about 50 × 19.6 ms ≈ 1 s of database time every second: one CPU core busy. With cursors: 50 × 0.44 ms = 22 ms.\n- COUNT(*) on 1 million rows took 77 ms: four times the deep page itself.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client (infinite scroll) asks the API Server (GET /orders) for a page: ?page=6000, or ?cursor=… from the last response.\n2. OFFSET or Cursor? decides the query. With a cursor, the Cursor Codec (base64 key) decodes it into (created_at, id).\n3. The Postgres Planner reads the Index (created_at, id) in order and fetches rows from the Orders Table.\n4. OFFSET walks and fetches every skipped row, then drops it into Skipped Rows (thrown away). The cursor query starts right after the key and reads only 20.\n5. If a total is shown, Total Count (estimate) gives the planner\'s estimate instead of a slow COUNT(*).\n6. The JSON Response (items + next_cursor) returns the rows and a new cursor built from the last row.',
      },
      {
        heading: 'Components',
        body: '- Client (infinite scroll): asks for the next page and sends back the cursor it was given.\n- API Server (GET /orders): turns a request into a query and builds the response.\n- OFFSET or Cursor?: page numbers become OFFSET; a cursor becomes a WHERE on the sort key.\n- Cursor Codec (base64 key): encodes the last row\'s (created_at, id) as an opaque string, and decodes it on the next request.\n- Postgres Planner: picks the index scan and runs the query.\n- Index (created_at, id): a B-tree sorted the same way as the page, so the next rows are next to each other.\n- Orders Table: where the full rows live.\n- Skipped Rows (thrown away): rows OFFSET reads and discards; this is the wasted work.\n- Total Count (estimate): a cheap approximate total from pg_class instead of COUNT(*).\n- JSON Response (items + next_cursor): the page of rows plus the cursor for the next one.',
      },
      {
        heading: 'Key decisions',
        body: '- Sort by a unique key. created_at alone can tie; add id: ORDER BY created_at DESC, id DESC, and compare both with a row comparison, (created_at, id) < (…, …).\n- Index exactly that order: (created_at DESC, id DESC). For "my orders", put the filter column first: (customer_id, created_at DESC, id DESC).\n- Make the cursor opaque: base64 of the key. Clients must not build or edit it, so you can change it later. Sign it if the key is sensitive.\n- Return next_cursor: null on the last page, rather than making the client guess.\n- Keep OFFSET for small, admin-only lists, or cap it (for example, no deeper than page 100).\n- Show an estimated total, or none. Exact counts on big tables are slow.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Rows added at the top shift every OFFSET page: the user sees repeats. Deletes skip rows. Cursors are positions by value, so neither happens.\n- A row whose sort key changes (an order\'s "updated_at") can move behind the cursor and be missed. Sort by something that doesn\'t change, like created_at and id.\n- Previous page: flip the comparison and the order (> and ASC), then reverse the rows in code.\n- Sharded tables: each shard returns its next 20 after the cursor, and the API merges them; OFFSET across shards is far worse, since every shard must read offset + 20 rows.\n- Search engines have the same limit: Elasticsearch refuses from + size above 10k by default (max_result_window) and offers search_after, a cursor.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why does OFFSET get slower on deep pages, even with an index?\n- Why add id to the sort key?\n- How do you build a "previous page" with cursors?\n- The product team insists on "jump to page 4,000". What do you offer?\n- How do you show the total number of results on a 100-million-row table?\n- What breaks if the sort column can change?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'OFFSET vs keyset, in SQL',
        language: 'sql',
        source: `-- The sort key must be unique, and indexed in the same order.
CREATE INDEX orders_created_id ON orders (created_at DESC, id DESC);

-- OFFSET: page 6,000 walks 120k index entries and throws away 119,980.
SELECT id, created_at, total FROM orders
ORDER BY created_at DESC, id DESC
LIMIT 20 OFFSET 119980;

-- Keyset: start after the last row of page 5,999. Same cost at any depth.
SELECT id, created_at, total FROM orders
WHERE (created_at, id) < ('2026-10-13 04:36:28+05:30', 880021)
ORDER BY created_at DESC, id DESC
LIMIT 20;

-- Previous page: flip the comparison and the order, then reverse the 20 rows in code.
SELECT id, created_at, total FROM orders
WHERE (created_at, id) > ('2026-10-13 04:36:00+05:30', 880020)  -- the first row of page 6,000
ORDER BY created_at ASC, id ASC
LIMIT 20;

-- A cheap total for "about 1 million orders": the planner's estimate.
SELECT reltuples::bigint AS estimate FROM pg_class WHERE relname = 'orders';`,
      },
      {
        title: 'A cursor API (Express and node-postgres)',
        language: 'javascript',
        source: `import express from 'express'
import pg from 'pg'

const db = new pg.Pool()
const app = express()

// The cursor is opaque to clients: base64url of the last row's sort key.
const encode = (row) => Buffer.from(JSON.stringify({ t: row.created_at, id: row.id })).toString('base64url')
const decode = (s) => JSON.parse(Buffer.from(s, 'base64url').toString())

app.get('/orders', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 100)
  const after = req.query.cursor ? decode(req.query.cursor) : null
  // Ask for one extra row: if it comes back, there is a next page.
  const { rows } = await db.query(
    \`SELECT id, created_at, total FROM orders
     WHERE customer_id = $1 AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3))
     ORDER BY created_at DESC, id DESC
     LIMIT $4\`,
    [req.user.id, after?.t ?? null, after?.id ?? null, limit + 1],
  )
  const more = rows.length > limit
  const items = rows.slice(0, limit)
  res.json({ items, next_cursor: more ? encode(items.at(-1)) : null })
})`,
        versions: [
          {
            language: 'java',
            source: `// Spring Boot with JdbcTemplate. The cursor is base64url of the last row's sort key.
@RestController
class OrdersController {
  private final JdbcTemplate db;
  private final ObjectMapper json = new ObjectMapper();
  OrdersController(JdbcTemplate db) { this.db = db; }

  record Order(long id, OffsetDateTime createdAt, BigDecimal total) {}
  record Key(String t, long id) {}
  record Page(List<Order> items, String nextCursor) {}

  @GetMapping("/orders")
  Page orders(@RequestParam(required = false) String cursor,
              @RequestParam(defaultValue = "20") int limit,
              @AuthenticationPrincipal User user) throws Exception {
    int size = Math.min(limit, 100);
    Key after = cursor == null ? null : json.readValue(Base64.getUrlDecoder().decode(cursor), Key.class);
    List<Order> rows = db.query("""
        SELECT id, created_at, total FROM orders
        WHERE customer_id = ? AND (?::timestamptz IS NULL OR (created_at, id) < (?::timestamptz, ?))
        ORDER BY created_at DESC, id DESC
        LIMIT ?""",
        (rs, i) -> new Order(rs.getLong("id"), rs.getObject("created_at", OffsetDateTime.class), rs.getBigDecimal("total")),
        user.id(), after == null ? null : after.t(), after == null ? null : after.t(), after == null ? 0 : after.id(), size + 1);
    boolean more = rows.size() > size; // the extra row only says "there is a next page"
    List<Order> items = rows.subList(0, Math.min(size, rows.size()));
    String next = null;
    if (more) {
      Order last = items.get(items.size() - 1);
      next = Base64.getUrlEncoder().withoutPadding()
          .encodeToString(json.writeValueAsBytes(new Key(last.createdAt().toString(), last.id())));
    }
    return new Page(items, next);
  }
}`,
          },
          {
            language: 'python',
            source: `# FastAPI with psycopg. The cursor is base64url of the last row's sort key.
import base64, json
from fastapi import FastAPI, Depends
from psycopg_pool import ConnectionPool

app = FastAPI()
pool = ConnectionPool()

def encode(row):
    raw = json.dumps({"t": row["created_at"].isoformat(), "id": row["id"]}).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")

def decode(s):
    return json.loads(base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)))

@app.get("/orders")
def orders(cursor: str | None = None, limit: int = 20, user=Depends(current_user)):
    limit = min(limit, 100)
    after = decode(cursor) if cursor else None
    with pool.connection() as conn:
        rows = conn.execute(
            """SELECT id, created_at, total FROM orders
               WHERE customer_id = %s AND (%s::timestamptz IS NULL OR (created_at, id) < (%s, %s))
               ORDER BY created_at DESC, id DESC
               LIMIT %s""",
            (user.id, after and after["t"], after and after["t"], after and after["id"], limit + 1),
        ).fetchall()
    items = [dict(id=r[0], created_at=r[1], total=r[2]) for r in rows[:limit]]
    return {"items": items, "next_cursor": encode(items[-1]) if len(rows) > limit else None}`,
          },
        ],
      },
      {
        title: 'Loading more on the client',
        language: 'javascript',
        source: `// Infinite scroll: keep the cursor, ask for the next page when the sentinel comes into view.
let cursor = null
let done = false

async function loadMore() {
  if (done) return
  const url = cursor ? \`/orders?limit=20&cursor=\${cursor}\` : '/orders?limit=20'
  const { items, next_cursor } = await (await fetch(url)).json()
  render(items)
  cursor = next_cursor
  done = next_cursor === null // the server says when there is nothing more
}

new IntersectionObserver((entries) => entries[0].isIntersecting && loadMore())
  .observe(document.querySelector('#load-more-sentinel'))`,
        versions: [
          {
            language: 'typescript',
            source: `type Order = { id: number; created_at: string; total: string }
type Page = { items: Order[]; next_cursor: string | null }

let cursor: string | null = null
let done = false

async function loadMore(): Promise<void> {
  if (done) return
  const url = cursor ? \`/orders?limit=20&cursor=\${cursor}\` : '/orders?limit=20'
  const page: Page = await (await fetch(url)).json()
  render(page.items)
  cursor = page.next_cursor
  done = page.next_cursor === null
}

new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting) void loadMore()
}).observe(document.querySelector('#load-more-sentinel')!)`,
          },
          {
            language: 'java',
            source: `// A Java client walking every page of the API with java.net.http and Jackson.
HttpClient http = HttpClient.newHttpClient();
ObjectMapper json = new ObjectMapper();
String cursor = null;
do {
  String url = "https://api.example.com/orders?limit=100" + (cursor == null ? "" : "&cursor=" + cursor);
  JsonNode page = json.readTree(http.send(HttpRequest.newBuilder(URI.create(url)).build(),
      HttpResponse.BodyHandlers.ofString()).body());
  for (JsonNode order : page.get("items")) handle(order);
  cursor = page.get("next_cursor").isNull() ? null : page.get("next_cursor").asText();
} while (cursor != null); // null means the last page`,
          },
        ],
      },
    ],
    related: ['Database indexing', 'Database sharding', 'Twitter timeline', 'Search autocomplete', 'Query cache'],
  },
  simulator,
}
