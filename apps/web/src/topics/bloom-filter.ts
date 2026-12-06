import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// The simulator builds a real Bloom filter for 100k usernames in the browser (about 25 ms), then
// checks one name and 20k names nobody has. Names are computed: user i is FIRST[i % 10] + i, so user
// 48213 is "vikram48213". The hashes are FNV-1a with a final mixing step, combined as
// position_i = (h1 + i × h2) mod m. The measured false-positive rates match the formula
// (1 − e^(−kn/m))^k, for example 10 bits and k = 7 gave 168 of 20,000 (0.84%) against 0.82% in theory.

const N = 100_000
const PROBES = 20_000
const FIRST = ['priya', 'rahul', 'ananya', 'vikram', 'sneha', 'arjun', 'meera', 'karan', 'divya', 'rohan']
const userName = (i: number) => FIRST[i % 10] + i
const STORED_ID = 48213
const STORED = userName(STORED_ID)
const GHOST = 'ghost7731'

const LOOKUPS = ['A stored username', 'A username nobody has', '20k usernames nobody has']
const BITS = ['4', '8', '10', '16']
const HASHES = ['1', '3', '7', '11']
const EVENTS = ['Nothing changes', 'User deleted after the build', 'User signed up after the build (filter not updated)']

const L = {
  client: 'Client (GET /users/:name)',
  api: 'API Server',
  hashes: 'Hash Functions (k of them)',
  bloom: 'Bloom Filter (bit array)',
  all: 'All k bits set?',
  notFound: 'Not Found (no DB read)',
  db: 'Users Table (Postgres)',
  builder: 'Filter Builder (nightly job)',
  snapshot: 'Filter Snapshot (file in object storage)',
  found: 'Found (row exists)',
}

function mix(text: string, seed: number): number {
  let h = (2166136261 ^ seed) >>> 0
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/** The k bit positions of a key: two hashes, combined as h1 + i × h2 (double hashing). */
function positions(key: string, k: number, m: number): number[] {
  const h1 = mix(key, 0)
  const h2 = (mix(key, 0x9e3779b9) | 1) >>> 0
  return Array.from({ length: k }, (_, i) => (h1 + i * h2) % m)
}

const built = new Map<string, { bits: Uint8Array; ones: number }>()
function build(bitsPerItem: number, k: number, skip: number): { bits: Uint8Array; ones: number; m: number } {
  const m = N * bitsPerItem
  const id = `${bitsPerItem}-${k}-${skip}`
  let f = built.get(id)
  if (!f) {
    const bits = new Uint8Array(m)
    let ones = 0
    for (let i = 0; i < N; i++) {
      if (i === skip) continue
      for (const p of positions(userName(i), k, m)) {
        if (!bits[p]) {
          bits[p] = 1
          ones++
        }
      }
    }
    f = { bits, ones }
    if (built.size > 6) built.clear()
    built.set(id, f)
  }
  return { ...f, m }
}

const pct = (x: number) => (x < 0.001 ? (x * 100).toFixed(3) : x < 0.1 ? (x * 100).toFixed(2) : (x * 100).toFixed(1)) + '%'
const kb = (bytes: number) => (bytes >= 1000 ? `${Math.round(bytes / 1000)} KB` : `${bytes} bytes`)

const simulator: Simulator = {
  fields: [
    { id: 'lookup', label: 'Check', options: LOOKUPS },
    { id: 'bits', label: 'Bits per username (m ÷ n)', options: BITS },
    { id: 'hashes', label: 'Hash functions (k)', options: HASHES },
    { id: 'event', label: 'What happened since the build', options: EVENTS },
  ],
  defaults: { lookup: LOOKUPS[0], bits: '10', hashes: '7', event: EVENTS[0] },
  run(values) {
    const lookup = LOOKUPS.includes(values.lookup) ? values.lookup : LOOKUPS[0]
    const b = BITS.includes(values.bits) ? Number(values.bits) : 10
    const k = HASHES.includes(values.hashes) ? Number(values.hashes) : 7
    const event = EVENTS.includes(values.event) ? values.event : EVENTS[0]
    const late = event === EVENTS[2]
    const deleted = event === EVENTS[1]
    const stored = lookup === LOOKUPS[0]
    const name = stored ? STORED : GHOST
    const f = build(b, k, late ? STORED_ID : -1)
    const { m } = f
    const fill = f.ones / m
    const theory = Math.pow(1 - Math.exp((-k * N) / m), k)
    const steps: Trace['steps'] = []

    steps.push({
      text: `Earlier, the Filter Builder (nightly job) read all ${shortNumber(N)} usernames from the table, hashed each one ${k} times, and set those bits in an array of ${shortNumber(m)} bits (${b} bits a username). That is only ${kb(m / 8)}. It saved the result as a Filter Snapshot (file in object storage), and the API loaded it into memory. ${Math.round(fill * 1000) / 10}% of the bits are now 1.${late ? ` The new user ${STORED} signed up after this build, and the signup code forgot to set their bits.` : ''}`,
      nodes: [L.builder, L.snapshot, L.bloom],
      data: `n = ${N} usernames, m = ${m} bits, k = ${k}\nbits set to 1: ${f.ones} of ${m} (${pct(fill)})\nsize: ${m} ÷ 8 = ${m / 8} bytes`,
    })

    const probesOf = lookup === LOOKUPS[2] ? 'ghost0' : name
    steps.push({
      text: lookup === LOOKUPS[2]
        ? `A sign-up form checks whether a username is taken. Here the Client (GET /users/:name) sends ${shortNumber(PROBES)} names that no one has: ghost0, ghost1, and so on. The API Server answers each one. Step through the first, then see the totals at the end.`
        : `The Client (GET /users/:name) asks whether "${name}" exists. The API Server must answer quickly, and without a database read if it can.`,
      nodes: [L.client, L.api],
      data: `GET /users/${probesOf}`,
    })

    const first = lookup === LOOKUPS[2] ? 'ghost0' : name
    const pos = positions(first, k, m)
    const hit = pos.map((p) => f.bits[p])
    const allSet = hit.every(Boolean)
    const h1 = mix(first, 0)
    const h2 = (mix(first, 0x9e3779b9) | 1) >>> 0
    steps.push({
      text: `The Hash Functions (k of them) turn "${first}" into ${k} bit positions. Two hashes, h1 and h2, make them all: position i is (h1 + i × h2) mod ${m}. The API Server looks at those ${k} bits in the Bloom Filter (bit array).`,
      nodes: [L.hashes, L.bloom],
      data: `h1 = ${h1}\nh2 = ${h2}\n${pos.map((p, i) => `i=${i}: (${h1} + ${i}×${h2}) mod ${m} = ${p} → bit is ${hit[i]}`).join('\n')}`,
    })

    steps.push({
      text: allSet
        ? `All ${k} bits are 1. So the answer is "maybe": the name might be stored, or other names might have set these bits by chance. The filter can't tell which, so the request must go on to the database.`
        : `${hit.filter((x) => !x).length} of the ${k} bits are 0. If "${first}" had been added, every one of its bits would be 1. So it was never added. This answer is certain: definitely not stored.`,
      nodes: [L.all, allSet ? L.db : L.notFound],
      data: `bits read: ${hit.join(' ')}\n${allSet ? 'all 1 → maybe' : 'at least one 0 → definitely not'}`,
    })

    const inDb = stored && !deleted
    if (lookup !== LOOKUPS[2] && allSet) {
      steps.push({
        text: inDb
          ? `The Users Table (Postgres) confirms it with a unique index: one row. This read was needed, because the filter only says "maybe". ${late ? '' : 'Names that exist always take this path.'}`
          : stored
            ? `${STORED} was deleted after the build, but a Bloom filter can't forget: the bits stay 1. So the filter says "maybe", the Users Table (Postgres) finds no row, and the answer is "not found". One wasted read, but a correct answer. The filter is cleaned at the next nightly build.`
            : `A false positive: "${GHOST}" was never stored, but its ${k} bits were set by other names. The Users Table (Postgres) finds no row, so the answer is still correct. It cost one database read that the filter was meant to save.`,
        nodes: [L.db, inDb ? L.found : L.notFound],
        data: `SELECT 1 FROM users WHERE username = '${first}' AND deleted_at IS NULL;\n→ ${inDb ? '1 row' : '0 rows'}`,
      })
    }

    const wrong404 = stored && late && !allSet
    if (lookup === LOOKUPS[2]) {
      let fp = 0
      for (let j = 0; j < PROBES; j++) if (positions('ghost' + j, k, m).every((p) => f.bits[p])) fp++
      steps.push({
        text: `Out of ${shortNumber(PROBES)} names nobody has, the filter answered "definitely not" for ${PROBES - fp} of them with no database read. ${fp} came back "maybe", a false positive rate of ${pct(fp / PROBES)}. The formula (1 − e^(−kn/m))^k predicts ${pct(theory)}. Without the filter, all ${shortNumber(PROBES)} would have hit the database.`,
        nodes: [L.notFound, L.db],
        data: `false positives: ${fp} of ${PROBES} = ${pct(fp / PROBES)}\ntheory: (1 − e^(−${k}×${N}/${m}))^${k} = ${pct(theory)}\ndatabase reads: ${fp} with the filter, ${PROBES} without\nsaved: ${PROBES - fp} reads`,
      })
    } else {
      steps.push({
        text: wrong404
          ? `Bug: the Client (GET /users/:name) is told "not found", but ${STORED} exists. The filter had no bits for them, so it said "definitely not", and nobody asked the database. A Bloom filter never makes this mistake, unless an insert skips it. Set the bits on every sign-up, not only at the nightly build.`
          : inDb
            ? `The answer is "found". The filter saved nothing for a name that exists, but it costs only ${k} memory reads.`
            : `The answer is "not found".${allSet ? ' It took a database read.' : ' The database was never touched.'}`,
        nodes: [wrong404 ? L.notFound : inDb ? L.found : L.notFound, L.client],
        data: `${wrong404 ? '404 (wrong!)' : inDb ? '200' : '404'}`,
      })
    }

    return {
      input: `${lookup} · ${b} bits · k = ${k}${event === EVENTS[0] ? '' : ' · ' + (deleted ? 'deleted' : 'late sign-up')}`,
      steps,
    }
  },
}

export const bloomFilter: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'bloom-filter',
  title: 'Bloom Filter: Skip Lookups for Things That Don\'t Exist',
  blurb: 'A tiny bit array that answers "definitely not" or "maybe", so 99% of misses never touch the database',
  guides: ['db-bloom-filter', 'db-lsm-tree'],
  takeaways: [
    'A Bloom filter answers "definitely not here" or "maybe here": it never gives a false "not here", but it can give a false "maybe".',
    'It stores only bits, no keys: 10 bits a key with 7 hashes gives about a 1% false positive rate, around 12 MB for 10 million keys.',
    'The false positive rate comes from the formula (1 − e^(−kn/m))^k: more bits per key lowers it, and the best k is about 0.69 × (m ÷ n).',
    'You can\'t delete from a plain Bloom filter, and it must be sized for the number of keys it will hold, or it fills up and says "maybe" to everything.',
    'Use it to protect an expensive lookup (a database, a disk file, a crawler\'s seen-set) from keys that mostly don\'t exist.',
    'Every insert must also set the filter\'s bits; a key missing from the filter gets a wrong "not found".',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'api', label: 'API server' },
      { id: 'store', label: 'Data and nightly build' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: L.api, shape: 'rectangle', color: 'violet', group: 'api' },
      { id: 'hashes', label: L.hashes, shape: 'rectangle', color: 'violet', group: 'api' },
      { id: 'bloom', label: L.bloom, shape: 'rectangle', color: 'red', group: 'api' },
      { id: 'all', label: L.all, shape: 'diamond', color: 'violet', group: 'api' },
      { id: 'notfound', label: L.notFound, shape: 'rectangle', color: 'violet', group: 'api' },
      { id: 'db', label: L.db, shape: 'rectangle', color: 'green', group: 'store' },
      { id: 'found', label: L.found, shape: 'rectangle', color: 'violet', group: 'api' },
      { id: 'builder', label: L.builder, shape: 'rectangle', color: 'orange', group: 'store' },
      { id: 'snapshot', label: L.snapshot, shape: 'rectangle', color: 'green', group: 'store' },
    ],
    edges: [
      { from: 'client', to: 'api', label: 'GET /users/priya.sharma', dashed: false },
      { from: 'api', to: 'hashes', label: 'username', dashed: false },
      { from: 'hashes', to: 'bloom', label: 'k bit positions', dashed: false },
      { from: 'bloom', to: 'all', label: 'read k bits', dashed: false },
      { from: 'all', to: 'notfound', label: 'any bit 0: definitely not', dashed: false },
      { from: 'all', to: 'db', label: 'all 1: maybe, so check', dashed: false },
      { from: 'db', to: 'found', label: 'row exists', dashed: false },
      { from: 'db', to: 'notfound', label: 'no row: a false positive', dashed: true },
      { from: 'found', to: 'client', label: '200', dashed: false },
      { from: 'notfound', to: 'client', label: '404', dashed: false },
      { from: 'db', to: 'builder', label: 'read every username', dashed: true },
      { from: 'builder', to: 'snapshot', label: 'write the bits', dashed: false },
      { from: 'snapshot', to: 'bloom', label: 'load at start-up', dashed: true },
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
          { name: 'username', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'deleted_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(username) unique: the exact check behind every "maybe"'],
      },
      {
        id: 'filter_builds',
        name: 'filter_builds',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'built_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'item_count', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'bits_total', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'hash_count', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'object_key', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(built_at DESC): the API loads the newest snapshot'],
      },
    ],
    relations: [],
  },
  explanation: {
    title: 'Bloom Filter: Skip Lookups for Things That Don\'t Exist',
    summary:
      'A Bloom filter is a small array of bits that answers "is this key in the set?" with either "definitely not" or "maybe". It never forgets a key you added, so "definitely not" is always right. It can be wrong the other way: a "maybe" for a key that was never added, called a false positive. In return it is tiny: 10 bits a key gives about a 1% false positive rate, so 10 million usernames fit in about 12 MB. Put it in front of a database or a disk file, and almost every lookup for a missing key is answered from memory.',
    sections: [
      {
        heading: 'Overview',
        body: 'A sign-up form asks "is this username taken?" on every keystroke. Most answers are "no", because most names people try are free. Each "no" still costs a database read, and a bot sending random names can overload the database.\n\nA Bloom filter fixes this. It holds a bit for each hash of each stored name. To ask about a name, you hash it, look at k bits, and:\n- if any bit is 0, the name was never added: "definitely not", with no database read;\n- if all are 1, it is "maybe": ask the database.\n\nThe simulator builds a real filter for 100k usernames. With 10 bits a name and k = 7, it is 125 KB, and out of 20k unknown names only 168 (0.84%) were "maybe". Try 4 bits a name to see the rate climb to 26%, and the "late sign-up" event to see what an unmaintained filter does.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Answer "does this username exist?" for a very large set.\n- Never say "not found" for a name that exists.\n- Skip the database for most names that do not exist.\n\nHow well it must do it:\n- The answer comes from memory, in microseconds.\n- Memory stays small enough to hold on every API server.\n- At most about 1% of missing names reach the database.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Bits needed: m = −n × ln(p) ÷ (ln 2)². For n = 10 million names and p = 1%: 10 million × 4.605 ÷ 0.4805 ≈ 95.85 million bits ≈ 12 MB. That is 9.585 bits a name.\n- Best number of hashes: k = (m ÷ n) × ln 2 = 9.585 × 0.693 ≈ 6.64, so use 7.\n- A 0.1% rate needs 14.4 bits a name, about 18 MB for 10 million names, and k = 10.\n- 1 billion names at 1%: about 1.2 GB. The names themselves, at 10 bytes each, would be 10 GB.\n- Measured here (n = 100k, 20k unknown names): 4 bits and k = 3 gives 14.5% false positives, 10 bits and k = 7 gives 0.84%, 16 bits and k = 7 gives 0.10%.\n- A bot sending 1,000 unknown names a second: without the filter, 1,000 reads a second. With a 1% filter, about 10.',
      },
      {
        heading: 'Step by step',
        body: '1. The Filter Builder (nightly job) reads every username from the Users Table (Postgres), sets k bits for each, and writes the result to the Filter Snapshot (file in object storage).\n2. Each API Server loads the snapshot into the Bloom Filter (bit array) at start-up.\n3. The Client (GET /users/:name) asks about a username, and the API Server passes it to the Hash Functions (k of them).\n4. The hashes give k bit positions, and the Bloom Filter (bit array) returns their values.\n5. All k bits set? If any bit is 0, the answer is Not Found (no DB read).\n6. If all bits are 1, the API Server asks the Users Table (Postgres), which has the exact answer: Found (row exists), or a false positive that ends in Not Found (no DB read) after one wasted read.\n7. On every sign-up, the API sets the new name\'s bits, so the filter never says "not found" for a real user.',
      },
      {
        heading: 'Components',
        body: '- Client (GET /users/:name): asks whether a username exists.\n- API Server: runs the check and keeps the filter in memory.\n- Hash Functions (k of them): turn a name into k bit positions, using two hashes combined as h1 + i × h2.\n- Bloom Filter (bit array): m bits, all 0 at first; adding a name sets k of them to 1.\n- All k bits set?: the decision: any 0 means definitely not, all 1 means maybe.\n- Not Found (no DB read): returned straight from memory, or after a database miss.\n- Users Table (Postgres): the source of truth, checked only for "maybe" answers.\n- Found (row exists): the name exists, confirmed by the database.\n- Filter Builder (nightly job): rebuilds the filter from the table, which also removes deleted names.\n- Filter Snapshot (file in object storage): the saved bit array that servers load at start-up.',
      },
      {
        heading: 'Key decisions',
        body: '- Size for the future. Pick n as the most keys you expect before the next rebuild. Past n, the filter fills with 1s and the false positive rate climbs.\n- Choose p from the cost of a wrong "maybe". If a read costs 1 ms and you can afford 1% of misses, 10 bits a key is enough.\n- Use k near 0.69 × (m ÷ n). Too few hashes leave bits unused; too many fill the array. In the simulator at 10 bits, k = 7 gives 0.84% but k = 11 gives 1.23%.\n- Set bits on every insert, as well as at the nightly build. A key missing from the filter is the one way to get a wrong "not found".\n- Treat deletes as a rebuild job. You can\'t clear bits, because other names share them. A counting Bloom filter keeps a small counter per slot instead, at 4 times the space.\n- Never use it where a false "maybe" is unsafe. It answers "not stored" for certain, never "stored".',
      },
      {
        heading: 'Scaling and failure',
        body: '- A filter on every API server is read-only and needs no locks. Updates (new sign-ups) can be sent to all servers on a queue, or each server can reload the snapshot every few minutes.\n- Redis has a Bloom filter module (RedisBloom): BF.ADD and BF.EXISTS on one shared filter, with BF.RESERVE to set the false positive rate and size.\n- If the set grows past its size, build a bigger filter, or use a scalable Bloom filter: a chain of filters, each twice as large, with a new one added when the last is full.\n- Databases use the same idea inside: an LSM-tree store such as Cassandra or RocksDB keeps one filter per disk file, so a read for a missing key skips most files.\n- A crawler uses one to remember which of billions of URLs it has seen. A false positive means a page is skipped, which is acceptable there.\n- If the snapshot fails to load, start with no filter and send every lookup to the database: slower, but still correct.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why can a Bloom filter give a false positive but never a false negative?\n- How do you pick the number of bits and hash functions for 1 billion keys and a 0.1% rate?\n- How do you delete a key? What does a counting Bloom filter cost?\n- The set keeps growing. What happens to the false positive rate, and what do you do?\n- Where would you put a Bloom filter to stop cache penetration (random keys that miss the cache and the database)?\n- When would you pick a cuckoo filter or an exact set in memory instead?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'A Bloom filter in 30 lines',
        language: 'javascript',
        source: `// Two hashes, combined as h1 + i * h2, give k positions (the same scheme as the simulator).
function mix(text, seed) {
  let h = (2166136261 ^ seed) >>> 0
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

class BloomFilter {
  // Size it from the number of keys n and the false positive rate p you accept.
  constructor(n, p) {
    this.m = Math.ceil((-n * Math.log(p)) / Math.LN2 ** 2) // bits
    this.k = Math.max(1, Math.round((this.m / n) * Math.LN2)) // hashes
    this.bits = new Uint8Array(Math.ceil(this.m / 8))
  }
  positions(key) {
    const h1 = mix(key, 0)
    const h2 = (mix(key, 0x9e3779b9) | 1) >>> 0
    return Array.from({ length: this.k }, (_, i) => (h1 + i * h2) % this.m)
  }
  add(key) {
    for (const p of this.positions(key)) this.bits[p >> 3] |= 1 << (p & 7)
  }
  // false: definitely not added. true: maybe added.
  mightContain(key) {
    return this.positions(key).every((p) => this.bits[p >> 3] & (1 << (p & 7)))
  }
}

const filter = new BloomFilter(10_000_000, 0.01) // m = 95,850,584 bits (12 MB), k = 7
filter.add('vikram48213')
filter.mightContain('vikram48213') // true
filter.mightContain('ghost7731') // almost always false`,
        versions: [
          {
            language: 'java',
            source: `// The same filter. Java ints are signed, so hashes are widened to long before use.
import java.util.BitSet;

class BloomFilter {
  final int m, k;
  final BitSet bits;

  BloomFilter(long n, double p) {
    this.m = (int) Math.ceil(-n * Math.log(p) / (Math.log(2) * Math.log(2)));
    this.k = Math.max(1, (int) Math.round((double) m / n * Math.log(2)));
    this.bits = new BitSet(m);
  }

  static long mix(String text, int seed) {
    int h = 0x811C9DC5 ^ seed;
    for (int i = 0; i < text.length(); i++) h = (h ^ text.charAt(i)) * 16777619;
    h ^= h >>> 16; h *= 0x85ebca6b;
    h ^= h >>> 13; h *= 0xc2b2ae35;
    h ^= h >>> 16;
    return Integer.toUnsignedLong(h);
  }

  int[] positions(String key) {
    long h1 = mix(key, 0), h2 = mix(key, 0x9e3779b9) | 1;
    int[] out = new int[k];
    for (int i = 0; i < k; i++) out[i] = (int) ((h1 + i * h2) % m);
    return out;
  }

  void add(String key) { for (int p : positions(key)) bits.set(p); }

  boolean mightContain(String key) {
    for (int p : positions(key)) if (!bits.get(p)) return false; // definitely not
    return true; // maybe
  }
}`,
          },
          {
            language: 'python',
            source: `import math

def mix(text, seed):
    h = (2166136261 ^ seed) & 0xFFFFFFFF
    for ch in text:
        h = ((h ^ ord(ch)) * 16777619) & 0xFFFFFFFF
    h ^= h >> 16; h = (h * 0x85EBCA6B) & 0xFFFFFFFF
    h ^= h >> 13; h = (h * 0xC2B2AE35) & 0xFFFFFFFF
    h ^= h >> 16
    return h

class BloomFilter:
    def __init__(self, n, p):
        self.m = math.ceil(-n * math.log(p) / math.log(2) ** 2)   # bits
        self.k = max(1, round(self.m / n * math.log(2)))            # hashes
        self.bits = bytearray((self.m + 7) // 8)

    def positions(self, key):
        h1, h2 = mix(key, 0), mix(key, 0x9E3779B9) | 1
        return [(h1 + i * h2) % self.m for i in range(self.k)]

    def add(self, key):
        for p in self.positions(key):
            self.bits[p >> 3] |= 1 << (p & 7)

    def might_contain(self, key):
        # False: definitely not added. True: maybe added.
        return all(self.bits[p >> 3] & (1 << (p & 7)) for p in self.positions(key))`,
          },
        ],
      },
      {
        title: 'Guard the database with the filter',
        language: 'javascript',
        source: `// The filter answers first. Only "maybe" reaches Postgres.
app.get('/users/:name', async (req, res) => {
  const name = req.params.name
  if (!filter.mightContain(name)) return res.sendStatus(404) // definitely not: no DB read

  const { rowCount } = await db.query(
    'SELECT 1 FROM users WHERE username = $1 AND deleted_at IS NULL', [name])
  res.sendStatus(rowCount ? 200 : 404) // a 404 here was a false positive (or a deleted user)
})

// Sign-up must also set the bits, or the new user would get a wrong 404 until the next build.
async function signUp(name) {
  await db.query('INSERT INTO users (username) VALUES ($1)', [name])
  filter.add(name)
}`,
      },
      {
        title: 'Sizing and RedisBloom',
        language: 'bash',
        source: `# One shared filter in Redis (RedisBloom module): 0.01 = 1% false positives, room for 10 million names.
BF.RESERVE users:bloom 0.01 10000000
BF.ADD users:bloom vikram48213         # → 1 (newly added)
BF.EXISTS users:bloom vikram48213      # → 1 (maybe)
BF.EXISTS users:bloom ghost7731        # → 0 (definitely not), about 99% of the time
BF.MEXISTS users:bloom vikram48213 ghost7731   # check many names in one round trip`,
      },
    ],
    related: ['Distributed cache', 'Key-value store', 'Web crawler', 'Database sharding', 'Consistent hashing'],
  },
  simulator,
}
