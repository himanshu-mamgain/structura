// The model behind the Storage Engines simulator. It runs a small database for real (20,000 rows
// of 128 bytes, 40,000 writes) so the amplification numbers are counted, not quoted.

export const ENTRY = 128 // bytes in one row or key-value pair
export const PAGE = 8192 // a B-tree page (PostgreSQL's default size)
export const ROWS_PER_PAGE = PAGE / ENTRY // 64
export const FILL = 44 // rows in a B-tree leaf after random inserts: about 69% of 64
export const INNER_FANOUT = 350 // child pointers in an inner page: 8 KB ÷ 16 B × 69% (rounded)
export const MEM = 200 // rows the memtable holds before it is flushed (stand-in for 64 MB)
export const FILE = 200 // rows in one SSTable file
export const L0_TRIGGER = 4
export const FANOUT = 10
export const K = 20_000 // rows already in the database
export const N = 40_000 // writes the simulator sends
export const CKPT = 5_000 // writes between B-tree checkpoints
export const CRASH_AT = 12_345
export const FP = 0.01 // Bloom filter false-positive rate (10 bits a key)

export type Pattern = 'random' | 'sequential'
export type Engine = 'btree' | 'leveled' | 'tiered'

export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface SST {
  keys: number[]
  min: number
  max: number
}
const mk = (keys: number[]): SST => ({ keys, min: keys[0], max: keys[keys.length - 1] })
const chunk = (keys: number[]): SST[] => {
  const out: SST[] = []
  for (let i = 0; i < keys.length; i += FILE) out.push(mk(keys.slice(i, i + FILE)))
  return out
}
const union = (lists: number[][]): number[] => [...new Set(lists.flat())].sort((a, b) => a - b)
const has = (f: SST, key: number): boolean => {
  let lo = 0
  let hi = f.keys.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (f.keys[mid] === key) return true
    if (f.keys[mid] < key) lo = mid + 1
    else hi = mid - 1
  }
  return false
}
const covers = (f: SST, key: number) => f.min <= key && key <= f.max
const overlaps = (f: SST, lo: number, hi: number) => f.max >= lo && f.min <= hi

export interface Stats {
  engine: Engine
  userBytes: number
  walBytes: number
  flushBytes: number // LSM: memtable → SSTable. B-tree: dirty pages written at checkpoints
  compactBytes: number
  flushes: number // LSM: SSTables written from the memtable. B-tree: checkpoints
  compactions: number
  moves: number // files moved down without being rewritten
  shape: string // files per level, or runs per generation, or pages
  writeAmp: number
  spaceAmp: number
  readsHit: number // average disk reads for a key that exists
  readsMiss: number // average disk reads for a key that does not exist
  readsHitNoBloom: number
  readsMissNoBloom: number
  filesChecked: number // files whose key range covers a typical key (before any Bloom filter)
  crash: { replay: number; lostWithoutWal: number; detail: string }
  height: number
  pages: number
}

export function keyAt(pattern: Pattern, i: number, r: () => number): number {
  return pattern === 'random' ? Math.floor(r() * K) : K + i
}

function probes(candidatesOf: (key: number) => SST[], pattern: Pattern, r: () => number, mem: Set<number>) {
  const universe = pattern === 'random' ? K : K + N
  let hit = 0
  let hitNb = 0
  let miss = 0
  let missNb = 0
  let covered = 0
  const S = 2000
  for (let s = 0; s < S; s++) {
    const key = Math.floor(r() * universe)
    const cand = candidatesOf(key)
    covered += cand.length
    if (!mem.has(key)) {
      for (const f of cand) {
        if (has(f, key)) {
          hit += 1
          hitNb += 1
          break
        }
        hit += FP
        hitNb += 1
      }
    }
    const absent = key + 0.5
    for (let c = candidatesOf(absent).length; c > 0; c--) {
      miss += FP
      missNb += 1
    }
  }
  return { hit: hit / S, hitNb: hitNb / S, miss: miss / S, missNb: missNb / S, covered: covered / S }
}

export function simulateLeveled(pattern: Pattern): Stats {
  const r = rng(11)
  const lv: SST[][] = [[], [], chunk(Array.from({ length: K }, (_, i) => i))]
  const ptr: number[] = []
  let mem = new Set<number>()
  let sinceFlush = 0
  let flushBytes = 0
  let compactBytes = 0
  let flushes = 0
  let compactions = 0
  let moves = 0
  let crash = { replay: 0, lostWithoutWal: 0, detail: '' }
  const place = (level: number, files: SST[]) => {
    while (lv.length <= level) lv.push([])
    lv[level] = [...lv[level], ...files].sort((a, b) => a.min - b.min)
  }
  const compactL0 = () => {
    const inputs = lv[0]
    const lo = Math.min(...inputs.map((f) => f.min))
    const hi = Math.max(...inputs.map((f) => f.max))
    const ov = lv[1].filter((f) => overlaps(f, lo, hi))
    lv[1] = lv[1].filter((f) => !ov.includes(f))
    lv[0] = []
    if (ov.length === 0) {
      moves += inputs.length
      place(1, inputs)
      return
    }
    const merged = union([...inputs, ...ov].map((f) => f.keys))
    compactBytes += merged.length * ENTRY
    compactions++
    place(1, chunk(merged))
  }
  const compactLevel = (i: number) => {
    const files = lv[i]
    const f = files.find((x) => x.min > (ptr[i] ?? -1)) ?? files[0]
    ptr[i] = f.max
    lv[i] = files.filter((x) => x !== f)
    while (lv.length <= i + 1) lv.push([])
    const ov = lv[i + 1].filter((x) => overlaps(x, f.min, f.max))
    lv[i + 1] = lv[i + 1].filter((x) => !ov.includes(x))
    if (ov.length === 0) {
      moves++
      place(i + 1, [f])
      return
    }
    const merged = union([f, ...ov].map((x) => x.keys))
    compactBytes += merged.length * ENTRY
    compactions++
    place(i + 1, chunk(merged))
  }
  for (let i = 0; i < N; i++) {
    const key = keyAt(pattern, i, r)
    mem.add(key)
    sinceFlush++
    if (i + 1 === CRASH_AT) crash = { replay: sinceFlush, lostWithoutWal: sinceFlush, detail: `${mem.size} rows in the memtable` }
    if (mem.size >= MEM) {
      const keys = [...mem].sort((a, b) => a - b)
      lv[0].push(mk(keys))
      flushBytes += keys.length * ENTRY
      flushes++
      mem = new Set()
      sinceFlush = 0
      if (lv[0].length >= L0_TRIGGER) compactL0()
      for (let l = 1; l < lv.length; l++) {
        while (lv[l].length > Math.pow(FANOUT, l)) compactLevel(l)
      }
    }
  }
  const all = lv.flat()
  const live = new Set(all.flatMap((f) => f.keys)).size
  const entries = all.reduce((a, f) => a + f.keys.length, 0)
  const cands = (key: number) => {
    const out: SST[] = []
    for (let j = lv[0].length - 1; j >= 0; j--) if (covers(lv[0][j], key)) out.push(lv[0][j])
    for (let l = 1; l < lv.length; l++) {
      const f = lv[l].find((x) => covers(x, key))
      if (f) out.push(f)
    }
    return out
  }
  const p = probes(cands, pattern, rng(7), mem)
  const userBytes = N * ENTRY
  return {
    engine: 'leveled', userBytes, walBytes: userBytes, flushBytes, compactBytes, flushes, compactions, moves,
    shape: lv.map((x, l) => `L${l}: ${x.length}`).filter((_, l) => lv[l].length).join(' · '),
    writeAmp: (userBytes + flushBytes + compactBytes) / userBytes,
    spaceAmp: entries / live,
    readsHit: p.hit, readsMiss: p.miss, readsHitNoBloom: p.hitNb, readsMissNoBloom: p.missNb, filesChecked: p.covered,
    crash, height: 0, pages: all.length,
  }
}

export function simulateTiered(pattern: Pattern): Stats {
  const r = rng(11)
  let runs: { f: SST; gen: number }[] = [{ f: mk(Array.from({ length: K }, (_, i) => i)), gen: 3 }]
  let mem = new Set<number>()
  let sinceFlush = 0
  let flushBytes = 0
  let compactBytes = 0
  let flushes = 0
  let compactions = 0
  let crash = { replay: 0, lostWithoutWal: 0, detail: '' }
  for (let i = 0; i < N; i++) {
    const key = keyAt(pattern, i, r)
    mem.add(key)
    sinceFlush++
    if (i + 1 === CRASH_AT) crash = { replay: sinceFlush, lostWithoutWal: sinceFlush, detail: `${mem.size} rows in the memtable` }
    if (mem.size >= MEM) {
      const keys = [...mem].sort((a, b) => a - b)
      runs.push({ f: mk(keys), gen: 0 })
      flushBytes += keys.length * ENTRY
      flushes++
      mem = new Set()
      sinceFlush = 0
      for (;;) {
        const gens = new Map<number, number>()
        for (const x of runs) gens.set(x.gen, (gens.get(x.gen) ?? 0) + 1)
        const g = [...gens].find(([, c]) => c >= 4)?.[0]
        if (g === undefined) break
        const group = runs.filter((x) => x.gen === g)
        runs = runs.filter((x) => x.gen !== g)
        const merged = union(group.map((x) => x.f.keys))
        compactBytes += merged.length * ENTRY
        compactions++
        runs.push({ f: mk(merged), gen: g + 1 })
      }
    }
  }
  const entries = runs.reduce((a, x) => a + x.f.keys.length, 0)
  const live = new Set(runs.flatMap((x) => x.f.keys)).size
  const cands = (key: number) => runs.filter((x) => covers(x.f, key)).reverse().map((x) => x.f)
  const p = probes(cands, pattern, rng(7), mem)
  const userBytes = N * ENTRY
  return {
    engine: 'tiered', userBytes, walBytes: userBytes, flushBytes, compactBytes, flushes, compactions, moves: 0,
    shape: `${runs.length} sorted runs (sizes ${runs.map((x) => x.f.keys.length).sort((a, b) => a - b).join(', ')})`,
    writeAmp: (userBytes + flushBytes + compactBytes) / userBytes,
    spaceAmp: entries / live,
    readsHit: p.hit, readsMiss: p.miss, readsHitNoBloom: p.hitNb, readsMissNoBloom: p.missNb, filesChecked: p.covered,
    crash, height: 0, pages: runs.length,
  }
}

export function simulateBtree(pattern: Pattern): Stats {
  const r = rng(11)
  const startPages = pattern === 'random' ? Math.ceil(K / FILL) : Math.ceil(K / ROWS_PER_PAGE)
  let pages = startPages
  let dirty = new Set<number>()
  let pageBytes = 0
  let checkpoints = 0
  let splits = 0
  let crash = { replay: 0, lostWithoutWal: 0, detail: '' }
  for (let i = 0; i < N; i++) {
    let page: number
    if (pattern === 'random') page = Math.floor(r() * pages)
    else {
      page = Math.floor((K + i) / ROWS_PER_PAGE)
      if (page >= pages) {
        pages = page + 1
        splits++
      }
    }
    dirty.add(page)
    if (i + 1 === CRASH_AT) crash = { replay: (i + 1) % CKPT, lostWithoutWal: (i + 1) % CKPT, detail: `${dirty.size} dirty pages in memory` }
    if ((i + 1) % CKPT === 0) {
      pageBytes += dirty.size * PAGE
      checkpoints++
      dirty = new Set()
    }
  }
  const height = 1 + Math.ceil(Math.log(pages) / Math.log(INNER_FANOUT))
  const userBytes = N * ENTRY
  const rows = pattern === 'random' ? K : K + N
  return {
    engine: 'btree', userBytes, walBytes: userBytes, flushBytes: pageBytes, compactBytes: 0, flushes: checkpoints, compactions: splits, moves: 0,
    shape: `${pages} pages of 8 KB, height ${height}`,
    writeAmp: (userBytes + pageBytes) / userBytes,
    spaceAmp: (pages * PAGE) / (rows * ENTRY),
    readsHit: 1, readsMiss: 1, readsHitNoBloom: 1, readsMissNoBloom: 1, filesChecked: 1,
    crash, height, pages,
  }
}
