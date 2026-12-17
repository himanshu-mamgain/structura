import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import {
  CKPT, CRASH_AT, ENTRY, FP, K, MEM, N, PAGE, ROWS_PER_PAGE, simulateBtree, simulateLeveled, simulateTiered,
  type Engine, type Pattern, type Stats,
} from './storage-engines.sim'
import type { StaticTopic } from './types'

// Written from scratch. The simulator runs a small database for real: 20,000 rows of 128 bytes
// and 40,000 writes. The B-tree counts the 8 KB pages each checkpoint writes back (random keys
// touch pages all over the tree, increasing keys only the right edge). The LSM-trees keep real
// sorted files of keys: leveled compaction merges one file into the next level's overlapping
// files (fanout 10), size-tiered compaction merges 4 runs of the same age. A lookup counts the
// files whose key range covers the key; a Bloom filter (10 bits a key, 1% false positives)
// skips the files that do not hold it. See storage-engines.sim.ts.

const ENGINES = ['B-tree (update pages in place)', 'LSM-tree, leveled compaction', 'LSM-tree, size-tiered compaction']
const ENGINE_OF: Engine[] = ['btree', 'leveled', 'tiered']
const PATTERNS = ['Random keys (user ids)', 'Increasing keys (timestamps)']
const BLOOMS = ['Bloom filters on (10 bits a key)', 'Bloom filters off']
const LOOKUPS = ['A key that exists', 'A key that does not exist']
const CRASHES = ['No crash', `Power cut at write ${CRASH_AT.toLocaleString('en-US')}`]

const L = {
  client: 'Client (put, get, scan)',
  engine: 'Storage Engine API',
  wal: 'Write-Ahead Log (sequential append)',
  mem: 'Memtable (sorted, in memory)',
  flush: 'Flusher (memtable to SSTable)',
  l0: 'Level 0 SSTables (may overlap)',
  levels: 'Levels 1 to N SSTables (no overlap)',
  compactor: 'Compactor (merge sorted files)',
  bloom: 'Bloom Filters and Block Cache',
  pool: 'Buffer Pool (cached 8 KB pages)',
  tree: 'B-Tree Pages (update in place)',
  ckpt: 'Checkpointer (writes dirty pages)',
}

const fmt = (n: number) => n.toLocaleString('en-US')
const x1 = (n: number) => n.toFixed(1)
const mb = (bytes: number) => (bytes / 1e6).toFixed(1)

const memo = new Map<Pattern, Record<Engine, Stats>>()
function all(pattern: Pattern): Record<Engine, Stats> {
  let r = memo.get(pattern)
  if (!r) {
    r = { btree: simulateBtree(pattern), leveled: simulateLeveled(pattern), tiered: simulateTiered(pattern) }
    memo.set(pattern, r)
  }
  return r
}

const simulator: Simulator = {
  fields: [
    { id: 'engine', label: 'Storage engine', options: ENGINES },
    { id: 'pattern', label: 'Keys you write', options: PATTERNS },
    { id: 'bloom', label: 'Bloom filters (LSM-tree only)', options: BLOOMS },
    { id: 'lookup', label: 'Then you look up', options: LOOKUPS },
    { id: 'crash', label: 'Failure', options: CRASHES },
  ],
  defaults: { engine: ENGINES[1], pattern: PATTERNS[0], bloom: BLOOMS[0], lookup: LOOKUPS[0], crash: CRASHES[0] },
  run(values) {
    const ei = ENGINES.includes(values.engine) ? ENGINES.indexOf(values.engine) : 1
    const engine = ENGINE_OF[ei]
    const random = values.pattern !== PATTERNS[1]
    const pattern: Pattern = random ? 'random' : 'sequential'
    const bloomOn = values.bloom !== BLOOMS[1]
    const missing = values.lookup === LOOKUPS[1]
    const crash = values.crash === CRASHES[1]
    const S = all(pattern)
    const me = S[engine]
    const lsm = engine !== 'btree'
    const key = random ? 7391 : K
    const steps: Trace['steps'] = []

    steps.push({
      text: `A Client sends a write. Before the Storage Engine API changes anything else, it appends the record to the Write-Ahead Log: one more ${ENTRY}-byte record at the end of a file. Appending is the cheapest thing a disk does (no seek, one sequential write). If the power fails a moment later, the log can rebuild the change. This costs 1× the data: ${ENTRY} bytes logged for ${ENTRY} bytes written.`,
      nodes: [L.client, L.engine, L.wal],
      data: `put(key=${key}, value=<${ENTRY - 8} B row>)\nWAL append: segment 7, offset 5,120,000, +${ENTRY} B   (sequential)\n${fmt(N)} writes in this run = ${fmt(N * ENTRY)} B = ${mb(N * ENTRY)} MB of user data`,
    })

    if (!lsm) {
      steps.push({
        text: `The engine finds the leaf page that owns key ${key}. The tree is ${me.height} pages deep (${fmt(me.pages)} leaf pages, each 8 KB holding ${ROWS_PER_PAGE} rows when full), and the top pages stay in the Buffer Pool, so only the leaf may need a disk read. It changes the row inside the cached page and marks the page dirty (changed in memory, not yet on disk). ${random ? 'Random keys hit a different page every time, so after a few thousand writes almost every page is dirty.' : 'Increasing keys all land on the right-most leaf, so the same page absorbs 64 writes before a new one is needed.'}`,
        nodes: [L.engine, L.pool, L.tree],
        data: `tree height ${me.height}: root → inner → leaf\nleaf page ${random ? 'chosen by key: any of ' + fmt(me.pages) : 'always the last one'}\nUPDATE page in buffer pool; dirty = true\n1 write changes 1 page (${ROWS_PER_PAGE} rows = ${PAGE} B)`,
      })
      const dirtyAvg = Math.round(me.flushBytes / me.flushes / PAGE)
      steps.push({
        text: `Every ${fmt(CKPT)} writes the Checkpointer writes the dirty pages back to the B-Tree Pages. Each page goes out whole, 8 KB, even if only one 128-byte row changed. This run averaged ${fmt(dirtyAvg)} dirty pages per checkpoint, so ${fmt(CKPT)} writes (${fmt(CKPT * ENTRY)} B) cost ${fmt(dirtyAvg)} × 8 KB = ${mb(dirtyAvg * PAGE)} MB of page writes, at scattered places on disk. Add the log and the write amplification is (${mb(N * ENTRY)} + ${mb(me.flushBytes)}) ÷ ${mb(N * ENTRY)} = ${x1(me.writeAmp)}×.`,
        nodes: [L.pool, L.ckpt, L.tree],
        data: `checkpoint every ${fmt(CKPT)} writes · ${fmt(me.flushes)} checkpoints\ndirty pages per checkpoint: ${fmt(dirtyAvg)} (of ${fmt(me.pages)})\npage bytes written: ${mb(me.flushBytes)} MB · log: ${mb(N * ENTRY)} MB · user data: ${mb(N * ENTRY)} MB\nwrite amplification = ${x1(me.writeAmp)}×`,
      })
      steps.push({
        text: random
          ? `This run only updates rows that already exist, so no page fills up and nothing splits. A new random key would be different: if its leaf has no room, the engine splits the page in two (about half full each) and adds a pointer in the parent. That is why random inserts leave pages about 69% full: the tree here uses ${fmt(me.pages)} pages for ${fmt(K)} rows, a space amplification of ${x1(me.spaceAmp)}×.`
          : `Each time the last leaf fills (${ROWS_PER_PAGE} rows), the engine adds a new page on the right edge and the old one stays full. This run added ${fmt(me.compactions)} pages that way. Full pages mean no wasted space: ${x1(me.spaceAmp)}× space amplification.`,
        nodes: [L.pool, L.tree],
        data: random
          ? `page split (new random key, full leaf):\n[ 64 rows ] → [ 32 rows ] [ 32 rows ] + parent pointer\naverage fill after random inserts ≈ 69%\nspace amplification = ${fmt(me.pages)} × 8 KB ÷ ${mb(K * ENTRY)} MB = ${x1(me.spaceAmp)}×`
          : `right-edge splits in this run: ${fmt(me.compactions)}\npages: ${fmt(me.pages)} · every page full\nspace amplification = ${x1(me.spaceAmp)}×`,
      })
    } else {
      steps.push({
        text: `The engine inserts the row into the Memtable: a sorted structure in memory (a skip list or a balanced tree). No disk is read and no existing file is changed, so a write is a memory insert plus the log append from step 1. A real memtable holds 64 MB, about 524k rows of ${ENTRY} bytes; this simulator uses ${MEM} rows so the whole story fits in one run.`,
        nodes: [L.engine, L.mem],
        data: `memtable.insert(${key} → row)   (kept in sorted order)\nrows in memtable: 1 … ${MEM}  (then it is full)\ndisk reads for this write: 0`,
      })
      steps.push({
        text: `When the Memtable holds ${MEM} rows the Flusher freezes it and writes it as one new SSTable (sorted string table: an immutable file of sorted rows) in Level 0. That is one long sequential write. ${fmt(N)} writes made ${fmt(me.flushes)} flushes, ${mb(me.flushBytes)} MB. ${random ? 'Because keys are random, every new Level 0 file spans nearly the whole key range, so the files overlap.' : 'Because keys only grow, each new file sits after the last one and the files do not overlap.'}`,
        nodes: [L.mem, L.flush, L.l0],
        data: `flush #1: memtable (${MEM} rows) → L0/000001.sst   (${((MEM * ENTRY) / 1000).toFixed(1)} KB, sorted)\nflushes in this run: ${fmt(me.flushes)} · bytes flushed: ${mb(me.flushBytes)} MB\n${random ? 'L0 files overlap: key 7391 may be in any of them' : 'L0 files are in order: no overlap'}`,
      })
      const lv = engine === 'leveled'
      steps.push({
        text: lv
          ? `Level 0 fills up, and the Compactor merges files down. Each level is 10× bigger than the one above (fanout 10). A file is merged with every file it overlaps in the next level, and the merged rows are written again. ${random ? `Here that happened ${fmt(me.compactions)} times and rewrote ${mb(me.compactBytes)} MB, which is ${x1(me.compactBytes / me.userBytes)}× the data you wrote.` : `Here the new files overlap nothing, so ${fmt(me.moves)} files were just moved down a level without being rewritten: 0 bytes of compaction.`} Final shape: ${me.shape}. Write amplification: (${mb(me.userBytes)} log + ${mb(me.flushBytes)} flush + ${mb(me.compactBytes)} compaction) ÷ ${mb(me.userBytes)} = ${x1(me.writeAmp)}×.`
          : `Size-tiered compaction waits until 4 runs (sorted files) are the same age, then merges them into one bigger run. Every row is rewritten once per age step, which is fewer rewrites than leveled, but old copies of a row stay until their run is merged. Here that happened ${fmt(me.compactions)} times and rewrote ${mb(me.compactBytes)} MB (${x1(me.compactBytes / me.userBytes)}× the data you wrote). Final shape: ${me.shape}. Write amplification: ${x1(me.writeAmp)}×.`,
        nodes: [L.l0, L.compactor, L.levels],
        data: `${lv ? 'leveled' : 'size-tiered'} compaction · ${fmt(me.compactions)} merges · ${fmt(me.moves)} files moved without a rewrite\nrewritten: ${mb(me.compactBytes)} MB   flushed: ${mb(me.flushBytes)} MB   logged: ${mb(me.userBytes)} MB\nshape: ${me.shape}\nwrite amplification = ${x1(me.writeAmp)}×   space amplification = ${x1(me.spaceAmp)}×`,
      })
    }

    // Reads.
    if (!lsm) {
      steps.push({
        text: `A Client looks up ${missing ? 'a key that is not in the table' : 'a key that exists'}. The engine walks root → inner → leaf. The ${me.height - 1} upper pages are always in the Buffer Pool (${fmt(me.pages)} leaves need about ${Math.ceil(me.pages / 350)} inner pages, around ${Math.ceil(me.pages / 350) * 8} KB), so the only possible disk read is the leaf: 1 read. ${missing ? 'A missing key costs the same: the leaf is read and the row is not there.' : ''} A B-tree needs no Bloom filter, because it never searches more than one place.`,
        nodes: [L.client, L.engine, L.pool, L.tree],
        data: `get(key=${missing ? '7391.5' : '7391'})\npages touched: ${me.height} · disk reads: 1 (the leaf)\nread amplification = 1`,
      })
    } else {
      const reads = missing ? (bloomOn ? me.readsMiss : me.readsMissNoBloom) : bloomOn ? me.readsHit : me.readsHitNoBloom
      const without = missing ? me.readsMissNoBloom : me.readsHitNoBloom
      steps.push({
        text: `A Client looks up ${missing ? 'a key that is not in the table' : 'a key that exists'}. The newest data is first: the Memtable, then Level 0 files (newest first), then one file per level. ${bloomOn ? `Each file has a Bloom filter in memory that says "definitely not here" or "maybe here" (wrong about ${Math.round(FP * 100)}% of the time), so most files are skipped without a disk read.` : 'With no Bloom filters, every file whose key range covers the key has to be read to find out.'} On average ${x1(me.filesChecked)} files cover a key. ${missing ? 'A missing key is the worst case: with no filter every covering file is read, and the answer is still "not found".' : 'A key that exists is found in the first file that holds it.'} Measured over 2,000 lookups: ${reads.toFixed(2)} disk reads${bloomOn ? ` (${without.toFixed(2)} without filters)` : ''}.`,
        nodes: [L.client, L.engine, L.bloom, L.l0, L.levels],
        data: `get(key=${missing ? '7391.5' : '7391'})\nfiles covering the key: ${x1(me.filesChecked)}\nBloom filters ${bloomOn ? 'on: only files that say "maybe" are read' : 'off: every covering file is read'}\ndisk reads per lookup: ${reads.toFixed(2)}${bloomOn ? `   (off: ${without.toFixed(2)})` : ''}\nB-tree for comparison: 1`,
      })
    }

    // Crash.
    if (crash) {
      steps.push({
        text: lsm
          ? `Power is cut at write ${fmt(CRASH_AT)}. The Memtable (${me.crash.detail}) was only in memory and is gone, but its ${fmt(me.crash.replay)} writes are still in the Write-Ahead Log. On restart the engine replays them into a new Memtable, and nothing is lost. The log can be deleted only after the Flusher has written the SSTable. Without the log, ${fmt(me.crash.lostWithoutWal)} acknowledged writes would be lost.`
          : `Power is cut at write ${fmt(CRASH_AT)}. The last checkpoint was at write ${fmt(CRASH_AT - me.crash.replay)}, so ${me.crash.detail} (changes not yet on disk) vanish. They are still in the Write-Ahead Log: on restart the engine replays the ${fmt(me.crash.replay)} records since the checkpoint into the pages. Without the log, ${fmt(me.crash.lostWithoutWal)} acknowledged writes would be lost, and a half-written 8 KB page could even be corrupt.`,
        nodes: lsm ? [L.wal, L.mem] : [L.wal, L.pool, L.ckpt],
        data: `crash at write ${fmt(CRASH_AT)}\nlog records since the last ${lsm ? 'flush' : 'checkpoint'}: ${fmt(me.crash.replay)}\nreplay → ${lsm ? 'new memtable' : 'buffer pool'} rebuilt · writes lost: 0 (without the log: ${fmt(me.crash.lostWithoutWal)})`,
      })
    }

    // Summary of all three.
    const b = S.btree
    const lev = S.leveled
    const tie = S.tiered
    const hitReads = (s: Stats) => (bloomOn ? s.readsHit : s.readsHitNoBloom)
    const missReads = (s: Stats) => (bloomOn ? s.readsMiss : s.readsMissNoBloom)
    steps.push({
      text: `Here are all three engines on the same ${fmt(N)} writes (${random ? 'random' : 'increasing'} keys). ${random ? 'With random keys the LSM-tree turns scattered writes into sequential ones, but pays for it with compaction; the B-tree writes whole pages all over the disk. Leveled compaction keeps reads and space small; size-tiered rewrites less but leaves more old copies.' : 'With increasing keys the B-tree only touches its right edge and the leveled LSM-tree only moves files, so both are cheap; size-tiered compaction still merges and rewrites.'} No engine wins every column: this is the trade-off of read, write and space amplification.`,
      nodes: [L.engine],
      data: `engine          write-amp  space-amp  reads(exist)  reads(missing)\nB-tree          ${x1(b.writeAmp).padStart(5)}×     ${x1(b.spaceAmp).padStart(5)}×     ${hitReads(b).toFixed(2).padStart(6)}        ${missReads(b).toFixed(2).padStart(6)}\nLSM leveled     ${x1(lev.writeAmp).padStart(5)}×     ${x1(lev.spaceAmp).padStart(5)}×     ${hitReads(lev).toFixed(2).padStart(6)}        ${missReads(lev).toFixed(2).padStart(6)}\nLSM size-tiered ${x1(tie.writeAmp).padStart(5)}×     ${x1(tie.spaceAmp).padStart(5)}×     ${hitReads(tie).toFixed(2).padStart(6)}        ${missReads(tie).toFixed(2).padStart(6)}`,
    })

    return {
      input: `${ENGINES[ei].split(' (')[0].split(',')[0]}${lsm ? (engine === 'leveled' ? ' leveled' : ' size-tiered') : ''} · ${random ? 'random' : 'increasing'} keys · ${shortNumber(N)} writes${lsm ? (bloomOn ? ' · Bloom on' : ' · Bloom off') : ''}${missing ? ' · missing key' : ''}${crash ? ' · power cut' : ''}`,
      steps,
    }
  },
}

export const storageEngines: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'storage-engines',
  title: 'Storage Engines: B-Tree vs LSM-Tree',
  blurb: 'How a database keeps rows on disk: B-trees update pages in place, LSM-trees append and compact. Write, read and space amplification, measured',
  guides: ['b-tree-vs', 'db-b-tree', 'db-lsm-tree', 'db-bloom-filter', 'db-storage'],
  takeaways: [
    'A storage engine decides how rows sit on disk: a B-tree changes 8 KB pages in place, an LSM-tree writes new sorted files and merges them later.',
    'Both write a write-ahead log first, so a power cut never loses an acknowledged write.',
    'Write amplification is bytes written to disk ÷ bytes the user wrote: this run measured 6.8× for a B-tree and 10.2× for leveled compaction on random keys.',
    'Increasing keys (timestamps) are cheap for both: the B-tree only touches its right edge and a leveled LSM-tree just moves files down (2.0× in the simulator).',
    'An LSM-tree read may check several files; Bloom filters cut that from 3.6 reads to about 1, but a B-tree always needs 1.',
    'Pick a B-tree for read-heavy, update-heavy data that needs predictable reads; pick an LSM-tree for write-heavy, append-mostly data, and watch compaction.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'shared', label: 'Both engines' },
      { id: 'lsm', label: 'LSM-tree' },
      { id: 'btree', label: 'B-tree' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'engine', label: L.engine, shape: 'rectangle', color: 'violet', group: 'shared' },
      { id: 'wal', label: L.wal, shape: 'rectangle', color: 'green', group: 'shared' },
      { id: 'mem', label: L.mem, shape: 'rectangle', color: 'red', group: 'lsm' },
      { id: 'flush', label: L.flush, shape: 'rectangle', color: 'orange', group: 'lsm' },
      { id: 'l0', label: L.l0, shape: 'rectangle', color: 'green', group: 'lsm' },
      { id: 'compactor', label: L.compactor, shape: 'rectangle', color: 'orange', group: 'lsm' },
      { id: 'levels', label: L.levels, shape: 'rectangle', color: 'green', group: 'lsm' },
      { id: 'bloom', label: L.bloom, shape: 'rectangle', color: 'red', group: 'lsm' },
      { id: 'pool', label: L.pool, shape: 'rectangle', color: 'red', group: 'btree' },
      { id: 'tree', label: L.tree, shape: 'rectangle', color: 'green', group: 'btree' },
      { id: 'ckpt', label: L.ckpt, shape: 'rectangle', color: 'orange', group: 'btree' },
    ],
    edges: [
      { from: 'client', to: 'engine', label: 'put, get, scan', dashed: false },
      { from: 'engine', to: 'wal', label: '1. append the record', dashed: false },
      { from: 'engine', to: 'mem', label: '2. insert (LSM)', dashed: false },
      { from: 'mem', to: 'flush', label: 'full: freeze', dashed: false },
      { from: 'flush', to: 'l0', label: 'write an SSTable', dashed: false },
      { from: 'l0', to: 'compactor', label: '4 files: merge', dashed: false },
      { from: 'compactor', to: 'levels', label: 'merge down', dashed: false },
      { from: 'engine', to: 'bloom', label: 'get: which files?', dashed: false },
      { from: 'bloom', to: 'levels', label: 'maybe here', dashed: true },
      { from: 'engine', to: 'pool', label: '2. change a page (B-tree)', dashed: false },
      { from: 'pool', to: 'tree', label: 'read a missing page', dashed: false },
      { from: 'pool', to: 'ckpt', label: 'dirty pages', dashed: false },
      { from: 'ckpt', to: 'tree', label: 'write pages in place', dashed: false },
      { from: 'wal', to: 'mem', label: 'replay after a crash', dashed: true },
      { from: 'wal', to: 'pool', label: 'replay after a crash', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'sst_files',
        name: 'sst_files',
        columns: [
          { name: 'file_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'level', type: 'smallint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'min_key', type: 'bytea', pk: false, fk: null, nullable: false, unique: false },
          { name: 'max_key', type: 'bytea', pk: false, fk: null, nullable: false, unique: false },
          { name: 'entries', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'size_bytes', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'wal_seq_max', type: 'bigint', pk: false, fk: 'wal_segments.segment_id', nullable: true, unique: false },
        ],
        indexes: ['(level, min_key): which file at a level covers a key (the manifest, kept in memory)'],
      },
      {
        id: 'wal_segments',
        name: 'wal_segments',
        columns: [
          { name: 'segment_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'first_seq', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'last_seq', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'flushed', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(flushed): segments that can be deleted'],
      },
      {
        id: 'btree_pages',
        name: 'btree_pages',
        columns: [
          { name: 'page_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'level', type: 'smallint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'n_keys', type: 'smallint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'right_sibling', type: 'bigint', pk: false, fk: 'btree_pages.page_id', nullable: true, unique: false },
          { name: 'page_lsn', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(page_id): the page number is its position in the file'],
      },
    ],
    relations: [
      { from: 'sst_files', to: 'wal_segments', kind: 'one-to-many', label: 'covers writes up to' },
      { from: 'btree_pages', to: 'btree_pages', kind: 'one-to-many', label: 'next leaf' },
    ],
  },
  explanation: {
    title: 'Storage Engines: B-Tree vs LSM-Tree',
    summary:
      'A storage engine is the part of a database that puts rows on disk and reads them back. A B-tree keeps rows in sorted 8 KB pages and changes a page in place. An LSM-tree keeps new writes in memory, writes them out as sorted files and merges the files in the background. Both log every write first. B-trees read fast and predictably; LSM-trees write fast and in order, and pay with compaction. The cost is measured as read, write and space amplification.',
    sections: [
      {
        heading: 'Overview',
        body: 'Every database has to answer one question: when you write a row, where does it go on disk? A disk is slow at jumping around and fast at reading or writing in a straight line. Two designs answer the question in opposite ways. A B-tree finds the page the row belongs to and changes it in place. An LSM-tree (log-structured merge tree) never changes a file: it writes new rows to memory, flushes them as a sorted file, and merges files later. PostgreSQL, MySQL (InnoDB) and SQL Server use B-trees. RocksDB, Cassandra, LevelDB and HBase use LSM-trees.',
      },
      {
        heading: 'Requirements',
        body: 'What the engine must do:\n- Store a row so a write is never lost once it is acknowledged.\n- Find a row by key quickly, and read a range of keys in order.\n- Handle many writes a second without the disk becoming the limit.\n\nHow well it must do it:\n- A read should need few disk reads (read amplification).\n- A write should not cause much more disk writing than the data itself (write amplification).\n- The files should not be much bigger than the live data (space amplification).\n- Recover fully after a power cut.',
      },
      {
        heading: 'Capacity estimates',
        body: '- One row: 128 bytes. A page: 8 KB = 64 rows. A table of 1 billion rows is 128 GB of data.\n- B-tree after random inserts: pages are about 69% full, so about 44 rows a leaf. 1 billion ÷ 44 = about 22.7 million leaf pages = 186 GB (1.45× space).\n- Inner pages hold about 350 pointers each, so 22.7 million leaves need 64.9k + 186 + 1 inner pages = about 65k pages (533 MB). The tree is 4 pages deep, and the inner pages fit in memory: 1 disk read per lookup.\n- B-tree random writes at 50k a second, checkpoint every 5 minutes: 15 million writes touch about 11 million of the 22.7 million leaves = 90 GB of page writes for 1.92 GB of data: about 47× write amplification.\n- RocksDB defaults: memtable 64 MB (about 524k rows), Level 1 256 MB, each level 10× bigger: L2 2.56 GB, L3 25.6 GB, L4 256 GB. 128 GB of data sits mostly in L4.\n- Bloom filters at 10 bits a key: 1 billion keys × 10 bits = 1.25 GB of memory, about 1% false positives.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client (put, get, scan) sends a write to the Storage Engine API.\n2. The Storage Engine API appends the record to the Write-Ahead Log (sequential append), so a crash cannot lose it.\n3. LSM-tree: the Storage Engine API inserts the row into the Memtable (sorted, in memory).\n4. When the Memtable (sorted, in memory) is full, the Flusher (memtable to SSTable) writes it as a sorted file into Level 0 SSTables (may overlap).\n5. When Level 0 has 4 files, the Compactor (merge sorted files) merges them with the overlapping files and writes the result into Levels 1 to N SSTables (no overlap).\n6. B-tree: the Storage Engine API changes the page in the Buffer Pool (cached 8 KB pages) and marks it dirty.\n7. Every few minutes the Checkpointer (writes dirty pages) writes the dirty pages back to B-Tree Pages (update in place).\n8. On a read, the Storage Engine API asks Bloom Filters and Block Cache which files can hold the key (LSM-tree) or walks the tree through the Buffer Pool (cached 8 KB pages) (B-tree).\n9. After a crash, the Write-Ahead Log (sequential append) is replayed into the Memtable (sorted, in memory) or the Buffer Pool (cached 8 KB pages).',
      },
      {
        heading: 'Components',
        body: '- Client (put, get, scan): sends writes, point reads and range scans.\n- Storage Engine API: the one door to the engine; logs, routes and answers.\n- Write-Ahead Log (sequential append): a file written only at its end; replayed after a crash.\n- Memtable (sorted, in memory): the newest rows of an LSM-tree, kept sorted in RAM.\n- Flusher (memtable to SSTable): turns a full memtable into one immutable sorted file.\n- Level 0 SSTables (may overlap): fresh files straight from the flusher; their key ranges can overlap.\n- Levels 1 to N SSTables (no overlap): bigger and older files; in each level key ranges do not overlap, so a key is in at most one file.\n- Compactor (merge sorted files): merges files, drops old copies and deleted rows, and keeps levels within their size.\n- Bloom Filters and Block Cache: small in-memory summaries that say which files cannot hold a key, plus recently read blocks.\n- Buffer Pool (cached 8 KB pages): the B-tree pages the engine keeps in RAM; changed ones are dirty.\n- B-Tree Pages (update in place): the sorted tree of 8 KB pages on disk.\n- Checkpointer (writes dirty pages): writes dirty pages back so recovery has less log to replay.',
      },
      {
        heading: 'Key decisions',
        body: '- B-tree or LSM-tree. B-tree: one predictable read, good for mixed read-update work. LSM-tree: cheap writes, good when writes dominate. See "How to choose" in the Read note.\n- Leveled or size-tiered compaction. Leveled: fewer files to read and less wasted space, but each row is rewritten about 10 times per level. Size-tiered: fewer rewrites, more space and more files per read.\n- Bloom filters. 10 bits a key turns "check every file" into "check about one", at the price of memory.\n- Checkpoint interval (B-tree). Longer means fewer page writes (several changes share one write), but a longer replay after a crash.\n- Key choice. Increasing keys are cheap for both engines; random keys (UUIDs) make the B-tree touch every page.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Write stall: if compaction cannot keep up, Level 0 piles up and the engine slows or stops writes to catch up. Watch the number of Level 0 files.\n- Space spike: a compaction needs room for its output before it deletes its input; keep disk 30% to 50% free.\n- Tombstones: a delete in an LSM-tree is a new row saying "deleted"; the space comes back only after compaction.\n- Power cut: both engines replay the log. A B-tree also needs protection against a half-written page (a full-page image in the log or a double-write buffer).\n- Scale out by sharding: each shard runs its own engine.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- When would you choose an LSM-tree over a B-tree?\n- What is write amplification, and why is it high for random writes in both?\n- How does a Bloom filter help an LSM-tree read?\n- Leveled or size-tiered compaction: which and why?\n- What happens to a delete in an LSM-tree?\n- What breaks if the log is not written first?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'An LSM-tree in miniature',
        language: 'javascript',
        source: `// Writes go to a log and to a sorted in-memory table; a full table becomes an immutable file.
class MiniLsm {
  constructor(limit = 200) {
    this.limit = limit
    this.log = []          // stand-in for the write-ahead log file
    this.memtable = new Map()
    this.files = []        // newest last; each file is a sorted array of [key, value]
  }
  put(key, value) {
    this.log.push([key, value])              // 1. log first
    this.memtable.set(key, value)            // 2. then memory
    if (this.memtable.size >= this.limit) this.flush()
  }
  flush() {
    const sorted = [...this.memtable].sort((a, b) => a[0] - b[0])
    this.files.push(sorted)                  // one sequential write
    this.memtable = new Map()
    this.log = []                            // the log is no longer needed
  }
  get(key) {
    if (this.memtable.has(key)) return this.memtable.get(key)
    for (let i = this.files.length - 1; i >= 0; i--) {   // newest file first
      const hit = this.files[i].find(([k]) => k === key)  // a real engine uses binary search + a Bloom filter
      if (hit) return hit[1]
    }
    return undefined
  }
}`,
        versions: [
          {
            language: 'java',
            source: `class MiniLsm {
  final int limit = 200;
  List<long[]> log = new ArrayList<>();
  TreeMap<Long, String> memtable = new TreeMap<>();   // sorted in memory
  List<TreeMap<Long, String>> files = new ArrayList<>(); // newest last

  void put(long key, String value) {
    log.add(new long[] {key});          // 1. log first (value omitted here)
    memtable.put(key, value);           // 2. then memory
    if (memtable.size() >= limit) flush();
  }
  void flush() {
    files.add(memtable);                // one sequential write
    memtable = new TreeMap<>();
    log.clear();
  }
  String get(long key) {
    if (memtable.containsKey(key)) return memtable.get(key);
    for (int i = files.size() - 1; i >= 0; i--)
      if (files.get(i).containsKey(key)) return files.get(i).get(key);
    return null;
  }
}`,
          },
          {
            language: 'python',
            source: `class MiniLsm:
    def __init__(self, limit=200):
        self.limit, self.log, self.memtable, self.files = limit, [], {}, []

    def put(self, key, value):
        self.log.append((key, value))      # 1. log first
        self.memtable[key] = value         # 2. then memory
        if len(self.memtable) >= self.limit:
            self.flush()

    def flush(self):
        self.files.append(dict(sorted(self.memtable.items())))  # one sequential write
        self.memtable, self.log = {}, []

    def get(self, key):
        if key in self.memtable:
            return self.memtable[key]
        for f in reversed(self.files):     # newest file first
            if key in f:
                return f[key]
        return None`,
          },
        ],
      },
      {
        title: 'Merge files and drop old copies',
        language: 'javascript',
        source: `// Compaction: merge sorted files, newest value wins, deletes (null) disappear at the bottom.
function compact(files, isBottomLevel) {          // files: oldest first, each a sorted array of [key, value]
  const merged = new Map()
  for (const file of files) for (const [k, v] of file) merged.set(k, v) // later files overwrite earlier ones
  const out = [...merged].sort((a, b) => a[0] - b[0])
  return isBottomLevel ? out.filter(([, v]) => v !== null) : out        // keep tombstones until the bottom
}
// Write amplification = bytes written by flushes and compactions + the log, divided by bytes the user wrote.
const writeAmp = (userBytes, flushBytes, compactBytes) => (userBytes + flushBytes + compactBytes) / userBytes
console.log(writeAmp(5120000, 5068800, 41813376).toFixed(1)) // the leveled run on random keys: 10.2`,
      },
      {
        title: 'Write amplification of a B-tree',
        language: 'javascript',
        source: `// A B-tree writes whole pages. Count the pages touched between two checkpoints.
const PAGE = 8192, ROW = 128
function btreeWriteAmp(writes, pages) {
  // expected number of different pages hit by 'writes' random updates
  const dirty = pages * (1 - Math.exp(-writes / pages))
  return 1 + (dirty * PAGE) / (writes * ROW)      // 1 = the log, plus the page writes
}
console.log(btreeWriteAmp(5000, 455).toFixed(1))        // 6.8: the simulator's small table (11 writes share a page)
console.log(btreeWriteAmp(15e6, 22727273).toFixed(1))   // 47.9: 1 billion rows, one checkpoint per 5 minutes`,
      },
    ],
    related: ['Key-Value Store', 'Bloom filter', 'Time Series Database', 'Database Sharding', 'Redis Persistence'],
  },
  simulator,
}
