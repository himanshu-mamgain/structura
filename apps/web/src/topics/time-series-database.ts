import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, stableHash, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator models a fleet that sends one number per metric every
// few seconds. The compression is real: it runs the Gorilla scheme (Facebook, 2015) on a
// 720-sample series (2 hours at 10 s), counting the bits of delta-of-delta timestamps and
// XORed values. Other figures are stated assumptions: one ingest node takes 500k samples a
// second, an active series costs 3 KB of memory, one query worker scans 50M samples a second,
// and a restart after a crash takes 5 minutes.

const NODE_INGEST = 500_000
const SERIES_MEMORY = 3_000
const SCAN_RATE = 50_000_000
const OUTAGE_SECONDS = 300
const RAW_BITS = 128 // 8-byte timestamp + 8-byte value
const ROLLUP_BYTES = 32 // min, max, sum, count: 4 values × 8 bytes
const SERVICE_HOSTS = 100 // hosts behind the service a dashboard asks about

const FLEETS = ['500 hosts × 100 metrics', '2,000 hosts × 100 metrics', '10,000 hosts × 100 metrics']
const FLEET_SERIES = [50_000, 200_000, 1_000_000]
const INTERVALS = ['10 s', '30 s', '60 s']
const VALUES = ['Whole numbers (percent, counts)', 'Decimals (37.25 °C, 0.731 s)']
const LABELS = ['Stable labels only (host, service, region)', 'Adds a user_id label (50k users on 20 API hosts)']
const RETENTION = ['Raw samples for 30 days only', 'Raw for 30 days + 1-hour rollups for 1 year']
const FAILURES = ['No failure', 'One node dies, 1 copy of the data', 'One node dies, 2 copies of the data']
const USER_SERIES = 50_000 * 20

const L = {
  agent: 'Metrics Agent (scrapes each host)',
  gateway: 'Ingest Gateway (route by series hash)',
  wal: 'Write-Ahead Log (append only)',
  head: 'Head Block (last 2 hours, in memory)',
  index: 'Label Index (label to series ids)',
  blocks: 'Block Store (immutable 2-hour blocks)',
  compactor: 'Compactor, Downsampler and Retention',
  replica: 'Replica Node (second copy)',
  query: 'Query Engine (range queries)',
  dash: 'Dashboards and Alert Rules',
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Gorilla: a timestamp costs 1 bit when the gap is the same as last time (delta of delta = 0),
// 9 bits for a small change, more for a big one. A value costs 1 bit when it equals the last
// one, else only the bits that changed in the XOR (plus 2, or 13, bits of header).
function gorilla(n: number, interval: number, decimals: number): { ts: number; value: number; total: number } {
  const r = rng(7)
  const dv = new DataView(new ArrayBuffer(8))
  const toBits = (x: number) => {
    dv.setFloat64(0, x)
    return dv.getBigUint64(0)
  }
  let v = 40
  let prevBits = toBits(v)
  let prevTs = 0
  let prevDelta = 0
  let lzWin = -1
  let tzWin = -1
  let tsBits = 64
  let valBits = 64
  for (let i = 0; i < n; i++) {
    const ts = interval * i + (r() < 0.05 ? (r() < 0.5 ? -1 : 1) : 0)
    v = Math.min(100, Math.max(0, v + (r() - 0.5) * (r() < 0.7 ? 0 : 4)))
    if (i === 0) {
      prevTs = ts
      continue
    }
    const delta = ts - prevTs
    const dod = delta - prevDelta
    prevTs = ts
    prevDelta = delta
    const a = Math.abs(dod)
    tsBits += dod === 0 ? 1 : a <= 64 ? 9 : a <= 256 ? 12 : a <= 2048 ? 16 : 36
    const b = toBits(+v.toFixed(decimals))
    const x = b ^ prevBits
    prevBits = b
    if (x === 0n) {
      valBits += 1
      continue
    }
    const s = x.toString(2).padStart(64, '0')
    const lz = Math.min(31, s.indexOf('1'))
    const tz = 63 - s.lastIndexOf('1')
    if (lzWin >= 0 && lz >= lzWin && tz >= tzWin) valBits += 2 + (64 - lzWin - tzWin)
    else {
      valBits += 2 + 5 + 6 + (64 - lz - tz)
      lzWin = lz
      tzWin = tz
    }
  }
  return { ts: tsBits / n, value: valBits / n, total: (tsBits + valBits) / n }
}

const fmt = (n: number) => n.toLocaleString('en-US')
// 1,728,000,000 reads better as 1.728 billion.
function big(n: number): string {
  if (n >= 1e9) return `${+(n / 1e9).toPrecision(4)} billion`
  return shortNumber(n)
}
function size(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  let x = bytes
  while (x >= 1000 && i < units.length - 1) {
    x /= 1000
    i++
  }
  return `${x >= 100 || i === 0 ? Math.round(x) : x >= 10 ? x.toFixed(1) : x.toFixed(2)} ${units[i]}`
}
function secs(s: number): string {
  if (s < 1) return `${(s * 1000).toFixed(0)} ms`
  if (s < 90) return `${s.toFixed(s < 10 ? 1 : 0)} s`
  return `${(s / 60).toFixed(1)} min`
}

const simulator: Simulator = {
  fields: [
    { id: 'fleet', label: 'Fleet (series = hosts × metrics)', options: FLEETS },
    { id: 'interval', label: 'Send one sample every', options: INTERVALS },
    { id: 'values', label: 'What the values look like', options: VALUES },
    { id: 'labels', label: 'Labels', options: LABELS },
    { id: 'retention', label: 'How long data is kept', options: RETENTION },
    { id: 'failure', label: 'Failure', options: FAILURES },
  ],
  defaults: { fleet: FLEETS[1], interval: '10 s', values: VALUES[0], labels: LABELS[0], retention: RETENTION[1], failure: FAILURES[0] },
  run(values) {
    const fi = FLEETS.includes(values.fleet) ? FLEETS.indexOf(values.fleet) : 1
    const interval = INTERVALS.includes(values.interval) ? Number(values.interval.split(' ')[0]) : 10
    const whole = values.values !== VALUES[1]
    const userLabel = values.labels === LABELS[1]
    const rollups = values.retention === RETENTION[1]
    const failure = FAILURES.includes(values.failure) ? FAILURES.indexOf(values.failure) : 0

    const base = FLEET_SERIES[fi]
    const series = base + (userLabel ? USER_SERIES : 0)
    const rate = series / interval
    const perDay = 86_400 / interval
    const nodes = Math.max(3, Math.ceil(rate / NODE_INGEST))
    const comp = gorilla(720, interval, whole ? 0 : 1)
    const bytesPerSample = comp.total / 8
    const rawPerDay = series * perDay * (RAW_BITS / 8)
    const compPerDay = series * perDay * bytesPerSample
    const memory = series * SERIES_MEMORY
    const key = 'cpu_usage{host="web-17",region="ap-south-1",service="checkout"}'
    const sid = stableHash(key).toString(16).padStart(8, '0')
    const steps: Trace['steps'] = []

    steps.push({
      text: `Every ${interval} s the Metrics Agent on each host reads its counters and sends one sample per metric. A sample is just a time and a number. A series is one metric with one exact set of labels, and it is identified by hashing them. ${fmt(base)} series (${FLEETS[fi]}) each sending every ${interval} s means ${fmt(base)} ÷ ${interval} = ${shortNumber(base / interval)} samples a second${userLabel ? `. This run also adds a user_id label to one request metric: 50k users × 20 API hosts = ${shortNumber(USER_SERIES)} new series, so ${shortNumber(series)} series in all and ${shortNumber(rate)} samples a second` : ''}. That is ${big(rate * 86_400)} samples a day.`,
      nodes: [L.agent, L.gateway],
      data: `${key} 37 @ 1765000000\nseries id = hash(name + labels) = ${sid}\nseries: ${fmt(series)} · samples/s: ${fmt(Math.round(rate))} · samples/day: ${big(Math.round(rate * 86_400))}`,
    })

    steps.push({
      text: `The Ingest Gateway takes the series id and picks a node with id mod ${nodes}, so every sample of one series lands on the same node and its history stays together. ${nodes} nodes are needed because one node takes about ${shortNumber(NODE_INGEST)} samples a second (an assumption of this simulator) and ${shortNumber(rate)} ÷ ${shortNumber(NODE_INGEST)} = ${(rate / NODE_INGEST).toFixed(2)}; a cluster never runs on fewer than 3. Each node ingests about ${shortNumber(Math.round(rate / nodes))} a second.${failure === 2 ? ' The gateway also writes each sample to a second node, the Replica Node, and answers the agent once both have it.' : ''}`,
      nodes: [L.agent, L.gateway, ...(failure === 2 ? [L.replica] : [])],
      data: `node = ${parseInt(sid, 16)} mod ${nodes} = ${parseInt(sid, 16) % nodes}\nrate ${fmt(Math.round(rate))}/s ÷ ${nodes} nodes = ${fmt(Math.round(rate / nodes))}/s each (limit ${fmt(NODE_INGEST)})`,
    })

    steps.push({
      text: `The node first appends the sample to the Write-Ahead Log: one sequential write at the end of a file, which is fast and survives a crash. Then it adds the sample to the Head Block, the last 2 hours kept in memory, in a small chunk of that series. Every active series costs about 3 KB of memory here (an assumption: a chunk being filled, its labels and bookkeeping), so ${fmt(series)} series need ${size(memory)} of memory across the cluster, ${size(memory / nodes)} on each node.${userLabel ? ` The ${shortNumber(USER_SERIES)} user_id series alone cost ${size(USER_SERIES * SERIES_MEMORY)}.` : ''}`,
      nodes: [L.gateway, L.wal, L.head],
      data: `append WAL: [series ${sid}] [t=1765000000] [37.0]\nhead chunk for ${sid}: +1 sample\nmemory = ${fmt(series)} × ${fmt(SERIES_MEMORY)} B = ${size(memory)}`,
    })

    steps.push({
      text: `Each sample could cost 16 bytes (8 for the time, 8 for the value). The chunk is compressed instead, with the Gorilla scheme. Time: samples arrive every ${interval} s, so the change in the gap (the delta of delta) is almost always 0 and costs 1 bit (9 bits when a sample comes a second late). Value: XOR it with the last value; ${whole ? 'whole numbers barely change, so most XORs are tiny' : 'a decimal like 37.25 has many changing bits, so each XOR is wide'}. On a ${fmt(720)}-sample test series this took ${comp.ts.toFixed(1)} bits for the time and ${comp.value.toFixed(1)} for the value: ${comp.total.toFixed(1)} bits, ${bytesPerSample.toFixed(2)} bytes a sample, ${(RAW_BITS / comp.total).toFixed(0)}× smaller than 16 bytes.`,
      nodes: [L.head],
      data: `time: delta of delta 0 → 1 bit (small change → 9 bits)\nvalue: x XOR previous → 0 → 1 bit, else only the changed bits\nmeasured: ${comp.total.toFixed(1)} bits/sample (raw 128) → ${(RAW_BITS / comp.total).toFixed(1)}× smaller\nper day: ${size(rawPerDay)} raw → ${size(compPerDay)} compressed`,
    })

    steps.push({
      text: `To find series fast, the Label Index keeps, for every label pair, the sorted list of series ids that have it (a postings list). The query service="checkout" is one list lookup; service="checkout" AND region="ap-south-1" is the overlap of two sorted lists. ${userLabel ? `A user_id label is the classic mistake: it is a high-cardinality label (one with a huge number of different values), so every user makes a new series, a new postings entry and about 3 KB of memory. ${shortNumber(base)} series became ${shortNumber(series)}, ${(series / base).toFixed(1)}× more memory and index. Most of these series get only a few samples, so compression has nothing to work with.` : `Labels like host, service and region have few values (2,000 hosts, 20 services, 5 regions), so the index stays small: ${shortNumber(series)} series, not billions.`}`,
      nodes: [L.head, L.index],
      data: `service="checkout" → [${sid}, 0001c4a2, … ${SERVICE_HOSTS} ids]\nregion="ap-south-1" → [… ${shortNumber(Math.round(series / 5))} ids]\nAND = sorted-list overlap\nactive series: ${fmt(series)}${userLabel ? `  (was ${fmt(base)}, +${fmt(USER_SERIES)} from user_id)` : ''}`,
    })

    const blockRaw = compPerDay / 12
    steps.push({
      text: `Memory cannot hold everything, so every 2 hours the Head Block is written out as an immutable block in the Block Store: the chunks, an index and a small meta file. Immutable means never edited again, so blocks are easy to copy, cache and delete. The compressed samples of 2 hours are ${shortNumber(rate * 7_200)} × ${bytesPerSample.toFixed(2)} bytes = ${size(blockRaw)}. After the flush the matching part of the Write-Ahead Log is deleted. The Compactor merges small blocks into bigger ones so a query opens fewer files.`,
      nodes: [L.head, L.blocks, L.compactor],
      data: `block 01J9…: minTime 1765000000, maxTime 1765007200 (2 h)\nsamples ${shortNumber(rate * 7_200)} · size ≈ ${size(blockRaw)}\nsmall blocks (2 h) → merged → 6 h, 24 h blocks`,
    })

    const rawKeep = compPerDay * 30
    const rollYear = series * 24 * 365 * ROLLUP_BYTES
    const rawYear = compPerDay * 365
    steps.push({
      text: rollups
        ? `A dashboard rarely needs ${interval}-second detail from 6 months ago. The Downsampler turns each hour of a series into one rollup point holding min, max, sum and count (4 values × 8 bytes = ${ROLLUP_BYTES} bytes), and Retention deletes raw blocks older than 30 days. Disk now: raw for 30 days = ${size(rawKeep)}, plus a year of rollups = ${fmt(series)} × 8,760 hours × ${ROLLUP_BYTES} B = ${size(rollYear)}. Keeping raw samples for a year would be ${size(rawYear)}, ${(rawYear / (rawKeep + rollYear)).toFixed(1)}× more.`
        : `Retention keeps raw samples for 30 days and then deletes the block. Disk: 30 days × ${size(compPerDay)} a day = ${size(rawKeep)}. There are no rollups, so nothing is left to answer a question about last quarter. Keeping raw samples for a year instead would cost ${size(rawYear)}.`,
      nodes: [L.compactor, L.blocks],
      data: rollups
        ? `raw 30 d: ${size(rawKeep)}\n1 h rollup: {min, max, sum, count} = ${ROLLUP_BYTES} B × 24 × 365 × ${fmt(series)} = ${size(rollYear)}\nraw 365 d would be ${size(rawYear)}`
        : `raw 30 d: ${size(rawKeep)}\nolder than 30 d: deleted\nraw 365 d would be ${size(rawYear)}`,
    })

    const days = rollups ? 365 : 30
    const points = rollups ? SERVICE_HOSTS * days * 24 : SERVICE_HOSTS * days * perDay
    const rawPoints = SERVICE_HOSTS * days * perDay
    steps.push({
      text: `A Dashboard asks: the average CPU of the checkout service (${SERVICE_HOSTS} hosts) over the last ${days} days. The Query Engine looks up the ${SERVICE_HOSTS} series ids in the Label Index, keeps the blocks whose time range overlaps, and reads only those chunks. ${rollups ? `For ${days} days it reads the 1-hour rollups: ${SERVICE_HOSTS} × ${days} × 24 = ${fmt(points)} points, about ${secs(points / SCAN_RATE)} at ${shortNumber(SCAN_RATE)} points a second (assumed). Raw samples would be ${shortNumber(rawPoints)}, ${secs(rawPoints / SCAN_RATE)}.` : `Raw samples only: ${SERVICE_HOSTS} × ${days} × ${fmt(perDay)} = ${shortNumber(points)} samples, about ${secs(points / SCAN_RATE)} at ${shortNumber(SCAN_RATE)} a second (assumed). A 365-day question would find nothing: the data was deleted.`}`,
      nodes: [L.dash, L.query, L.index, L.blocks],
      data: `avg(cpu_usage{service="checkout"}) over ${days}d, step 1h\nseries found: ${SERVICE_HOSTS}\n${rollups ? 'source: 1 h rollups' : 'source: raw chunks'} · points read: ${fmt(points)}\nestimated time: ${secs(points / SCAN_RATE)}`,
    })

    if (failure > 0) {
      const lost = Math.round((rate / nodes) * OUTAGE_SECONDS)
      steps.push({
        text:
          failure === 1
            ? `One of the ${nodes} nodes dies and takes ${OUTAGE_SECONDS / 60} minutes to restart (assumed). On restart it replays its Write-Ahead Log to rebuild the Head Block, so nothing it had accepted is lost. But for ${OUTAGE_SECONDS} s the gateway cannot write to it: ${shortNumber(Math.round(rate / nodes))} samples a second × ${OUTAGE_SECONDS} s = ${fmt(lost)} samples are lost for good (about ${(100 / nodes).toFixed(0)}% of all series have a hole), and queries for its series fail meanwhile.`
            : `One of the ${nodes} nodes dies. Every sample was also written to a second node, so the Replica Node keeps taking writes and answers queries for the dead node's series. Lost samples: 0. When the node restarts it replays its Write-Ahead Log and catches up from its replica. The price: every sample is stored twice, so the disk and the write work are doubled.`,
        nodes: failure === 1 ? [L.gateway, L.wal, L.head] : [L.gateway, L.replica, L.query],
        data: failure === 1 ? `node dies · outage ${OUTAGE_SECONDS} s\nlost = ${fmt(Math.round(rate / nodes))}/s × ${OUTAGE_SECONDS} s = ${fmt(lost)} samples\nWAL replay restores everything accepted before the crash` : `node dies · writes go on to replica\nlost samples: 0\ncost: ${size(compPerDay)} → ${size(compPerDay * 2)} a day (2 copies)`,
      })
    }

    return {
      input: `${shortNumber(series)} series · every ${interval} s · ${whole ? 'whole numbers' : 'decimals'}${userLabel ? ' · user_id label' : ''}${rollups ? ' · rollups' : ''}${failure ? ' · node dies' : ''}`,
      steps,
    }
  },
}

export const timeSeriesDatabase: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'time-series-database',
  title: 'Time Series Database (Metrics Storage)',
  blurb: 'How a database stores millions of metrics a second: series and labels, a write-ahead log, Gorilla compression, 2-hour blocks, rollups and the cardinality trap',
  guides: ['time-series-db-tsdb-in-20-lines', 'scale-time-series-databases', 'b-tree-vs'],
  takeaways: [
    'A time series is one metric with one exact set of labels; the database stores each series as a list of (time, value) pairs that only grow at the end.',
    'Writes go to a write-ahead log and an in-memory head block, then every 2 hours become an immutable block on disk: fast writes, easy compaction and deletion.',
    'Gorilla compression stores a time in 1 bit when the gap repeats and a value in 1 bit when it repeats, so 16 bytes become about 0.5 to 2 bytes.',
    'Cardinality (the number of different series) is the real limit: one label with many values, such as user_id, multiplies series, memory and index size.',
    'Downsample old data into hourly rollups and delete raw samples after a retention period: a year of rollups costs a fraction of a year of raw data.',
    'Route all samples of a series to one node, and copy them to a second node if a dead node must not leave a hole in the graph.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'write', label: 'Write path' },
      { id: 'store', label: 'Storage' },
      { id: 'read', label: 'Read path' },
    ],
    nodes: [
      { id: 'agent', label: L.agent, shape: 'ellipse', color: 'blue', group: null },
      { id: 'gateway', label: L.gateway, shape: 'rectangle', color: 'violet', group: 'write' },
      { id: 'wal', label: L.wal, shape: 'rectangle', color: 'green', group: 'write' },
      { id: 'head', label: L.head, shape: 'rectangle', color: 'red', group: 'store' },
      { id: 'index', label: L.index, shape: 'rectangle', color: 'red', group: 'store' },
      { id: 'blocks', label: L.blocks, shape: 'rectangle', color: 'green', group: 'store' },
      { id: 'compactor', label: L.compactor, shape: 'rectangle', color: 'orange', group: 'store' },
      { id: 'replica', label: L.replica, shape: 'rectangle', color: 'green', group: 'write' },
      { id: 'query', label: L.query, shape: 'rectangle', color: 'violet', group: 'read' },
      { id: 'dash', label: L.dash, shape: 'ellipse', color: 'blue', group: null },
    ],
    edges: [
      { from: 'agent', to: 'gateway', label: 'samples (time, value)', dashed: false },
      { from: 'gateway', to: 'wal', label: 'append first', dashed: false },
      { from: 'gateway', to: 'head', label: 'then add to chunk', dashed: false },
      { from: 'gateway', to: 'replica', label: 'copy', dashed: true },
      { from: 'wal', to: 'head', label: 'replay after crash', dashed: true },
      { from: 'head', to: 'index', label: 'new series → postings', dashed: false },
      { from: 'head', to: 'blocks', label: 'flush every 2 h', dashed: false },
      { from: 'compactor', to: 'blocks', label: 'merge, roll up, delete', dashed: false },
      { from: 'dash', to: 'query', label: 'avg(cpu) over 30 d', dashed: false },
      { from: 'query', to: 'index', label: 'which series?', dashed: false },
      { from: 'query', to: 'head', label: 'recent data', dashed: false },
      { from: 'query', to: 'blocks', label: 'older chunks', dashed: false },
      { from: 'query', to: 'replica', label: 'if a node is down', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'series',
        name: 'series',
        columns: [
          { name: 'series_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'metric', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'labels', type: 'jsonb', pk: false, fk: null, nullable: false, unique: false },
          { name: 'first_seen', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(metric, labels): the series key, unique'],
      },
      {
        id: 'postings',
        name: 'postings',
        columns: [
          { name: 'label_name', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'label_value', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'series_id', type: 'bigint', pk: true, fk: 'series.series_id', nullable: false, unique: false },
        ],
        indexes: ['(label_name, label_value, series_id): sorted, so two lists can be intersected'],
      },
      {
        id: 'blocks',
        name: 'blocks',
        columns: [
          { name: 'block_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'min_time', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'max_time', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'resolution_s', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'level', type: 'smallint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(min_time, max_time): pick the blocks a query overlaps'],
      },
      {
        id: 'chunks',
        name: 'chunks',
        columns: [
          { name: 'block_id', type: 'text', pk: true, fk: 'blocks.block_id', nullable: false, unique: false },
          { name: 'series_id', type: 'bigint', pk: true, fk: 'series.series_id', nullable: false, unique: false },
          { name: 'min_time', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'samples', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'data', type: 'bytea', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(series_id, min_time): the chunks of one series in time order'],
      },
    ],
    relations: [
      { from: 'postings', to: 'series', kind: 'one-to-many', label: 'lists' },
      { from: 'chunks', to: 'series', kind: 'one-to-many', label: 'holds samples of' },
      { from: 'chunks', to: 'blocks', kind: 'one-to-many', label: 'stored in' },
    ],
  },
  explanation: {
    title: 'Time Series Database (Metrics Storage)',
    summary:
      'A time series database stores numbers that arrive with a time stamp: CPU use, request counts, temperatures. It keeps one list of (time, value) pairs for each series, writes to a log and to memory first, packs the pairs very tightly with delta and XOR tricks, writes immutable 2-hour blocks, and shrinks old data into rollups. Its main limit is cardinality: the number of different series.',
    sections: [
      {
        heading: 'Overview',
        body: 'A normal database is built for "find this row and change it". Metrics are different: new points arrive all day, nobody edits an old point, and every question has a time range ("the last 30 days of CPU for the checkout service"). A time series database (TSDB) is built for exactly that.\n\nIn the simulator, 2,000 hosts each sending 100 metrics every 10 seconds is 200k series and 20k samples a second, 1.7 billion a day. At 16 bytes a sample that would be 27.6 GB a day. Compression brings it to about 1 GB a day (28× smaller). Add a user_id label with 50k values on 20 API hosts and the series count jumps by 1 million: 6× more memory.\n\nThis topic is about the storage engine. How metrics are collected and alerted on is in the Metrics and Monitoring topic.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Accept samples (time, value, labels) at very high rates.\n- Answer range queries: all points of the series matching some labels between two times.\n- Aggregate: average, sum, percentiles, rate of change.\n- Forget old data on schedule.\n\nHow well it must do it:\n- Writes never block on disk seeks; a crash loses almost nothing.\n- A dashboard over the last day answers in under a second.\n- Storage cost stays low for a year of history.\n- A bad label cannot take the whole system down.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Series: 2,000 hosts × 100 metrics = 200k.\n- Writes: 200k ÷ 10 s = 20k samples a second; × 86,400 = 1.728 billion a day.\n- Raw size: 1.728 billion × 16 bytes = 27.6 GB a day.\n- Compressed: the simulator measures 4.5 bits (0.57 bytes) a sample for whole numbers, so about 0.98 GB a day, 29.3 GB for 30 days.\n- Memory: 200k active series × about 3 KB = 600 MB.\n- Rollups: 200k series × 8,760 hours × 32 bytes = 56 GB for a year, against 357 GB of compressed raw for the same year.',
      },
      {
        heading: 'Step by step',
        body: '1. The Metrics Agent (scrapes each host) sends samples of (series, time, value) to the Ingest Gateway (route by series hash).\n2. The Ingest Gateway (route by series hash) picks a node by series id and appends the sample to the Write-Ahead Log (append only).\n3. It then adds the sample to the Head Block (last 2 hours, in memory); a new series is also added to the Label Index (label to series ids).\n4. For a second copy, the gateway also writes to the Replica Node (second copy).\n5. Every 2 hours the Head Block (last 2 hours, in memory) is written to the Block Store (immutable 2-hour blocks).\n6. The Compactor, Downsampler and Retention job merges blocks, builds hourly rollups and deletes expired blocks.\n7. Dashboards and Alert Rules send a query to the Query Engine (range queries).\n8. The Query Engine (range queries) finds series in the Label Index (label to series ids), then reads the Head Block (last 2 hours, in memory) and the Block Store (immutable 2-hour blocks).',
      },
      {
        heading: 'Components',
        body: '- Metrics Agent (scrapes each host): reads a host\'s counters and sends samples.\n- Ingest Gateway (route by series hash): sends every sample of a series to the same node.\n- Write-Ahead Log (append only): a file that records each write first, so memory can be rebuilt after a crash.\n- Head Block (last 2 hours, in memory): holds the newest, compressed chunks of every series.\n- Label Index (label to series ids): lists, for each label pair, the series that have it.\n- Block Store (immutable 2-hour blocks): files of older data that are never edited.\n- Compactor, Downsampler and Retention: merges blocks, makes rollups and deletes old data.\n- Replica Node (second copy): keeps a second copy so a dead node leaves no gap.\n- Query Engine (range queries): finds series, reads chunks and aggregates them.\n- Dashboards and Alert Rules: ask questions and raise alerts.',
      },
      {
        heading: 'Key decisions',
        body: '- Log-structured, not update-in-place. Append to a log and to memory, and write whole blocks. A B-tree (a page-based index) would change pages in the middle of a file for every sample.\n- Label-based series identity, not one table per metric. It allows any grouping but makes cardinality the limit.\n- Compression in the chunk. Gorilla needs no extra CPU time worth noticing and cuts size 10× or more.\n- Immutable blocks. Deleting old data is deleting a file, with no row-by-row cleanup.\n- Rollups or not. Rollups save disk and speed up long queries but lose detail: a 1-hour max hides a 30-second spike below it.\n- Copies or not. One copy is cheaper but leaves a hole while a node is down; two copies double the cost.\n- Push or pull collection. See the Metrics and Monitoring topic.',
      },
      {
        heading: 'Scaling and failure',
        body: '- More series: shard by series id across more nodes. Keep a series on one node.\n- Cardinality explosion: limit the number of series per metric, drop labels such as user_id, user or request id, and alert when the series count jumps.\n- Node crash: replay the write-ahead log; with a replica, no samples are lost.\n- Late or out-of-order samples: accept only a small window behind the newest time, or the chunk format breaks.\n- Long queries: pre-compute rollups, cache results, and split a query by time range across nodes.\n- Object storage: old blocks can live in cheap object storage and be read only when needed.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why not store metrics in MySQL or Postgres?\n- What is cardinality and how do you protect against it?\n- How does compression get below 2 bytes a sample?\n- How do you handle a node dying with no replica?\n- How do you keep a year of data cheaply?\n- What happens when samples arrive late or out of order?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'A write: series key, log, then memory',
        language: 'javascript',
        source: `// A series is identified by its metric name and its labels, sorted so the order never matters.
function seriesKey(metric, labels) {
  const parts = Object.keys(labels).sort().map((k) => k + '="' + labels[k] + '"')
  return metric + '{' + parts.join(',') + '}'
}

// Write path: the log first (survives a crash), then memory (fast to read).
function append(node, metric, labels, time, value) {
  const key = seriesKey(metric, labels)
  node.wal.write(JSON.stringify([key, time, value]) + '\\n')
  let chunk = node.head.get(key)
  if (!chunk) {
    chunk = { times: [], values: [] }
    node.head.set(key, chunk)
    node.index.add(key, labels) // a new series: add it to the label index
  }
  chunk.times.push(time)
  chunk.values.push(value)
}`,
        versions: [
          {
            language: 'python',
            source: `def series_key(metric, labels):
    parts = [f'{k}="{labels[k]}"' for k in sorted(labels)]
    return metric + "{" + ",".join(parts) + "}"

def append(node, metric, labels, time, value):
    key = series_key(metric, labels)
    node.wal.write(f"{key}\\t{time}\\t{value}\\n")  # log first
    chunk = node.head.get(key)
    if chunk is None:
        chunk = node.head[key] = {"times": [], "values": []}
        node.index.add(key, labels)  # new series
    chunk["times"].append(time)
    chunk["values"].append(value)`,
          },
        ],
      },
      {
        title: 'Timestamps in 1 or 9 bits (delta of delta)',
        language: 'javascript',
        source: `// Store the gap between times, then the change in that gap.
// Samples every 10 s: 1765000000, +10, +10, +11, +10
function encodeTimes(times) {
  let bits = 64 // the first time is stored in full
  let prevDelta = 0
  for (let i = 1; i < times.length; i++) {
    const delta = times[i] - times[i - 1]
    const dod = delta - prevDelta // change in the gap
    prevDelta = delta
    if (dod === 0) bits += 1 // "same gap" costs 1 bit
    else if (Math.abs(dod) <= 64) bits += 9 // small change: 2-bit tag + 7 bits
    else bits += 36 // big change: 4-bit tag + 32 bits (middle sizes cost 12 or 16)
  }
  return bits
}
console.log(encodeTimes([1765000000, 1765000010, 1765000020, 1765000031, 1765000041]))
// gaps 10, 10, 11, 10 → changes 10, 0, 1, −1 → 9 + 1 + 9 + 9 bits
// = 64 + 28 = 92 bits for 5 samples (a time costs 64 bits raw, so 320 raw)`,
      },
      {
        title: 'Pick the source by time range',
        language: 'javascript',
        source: `// Raw chunks are exact but many; hourly rollups are few but coarse.
function pickSource(rangeSeconds, rawKeepSeconds, hasRollups) {
  if (rangeSeconds <= rawKeepSeconds) return 'raw'
  if (hasRollups) return 'rollup-1h'
  throw new Error('data older than retention was deleted')
}

// 100 series over 365 days: 100 × 365 × 24 = 876,000 rollup points
// vs 100 × 365 × 8,640 = 315,360,000 raw samples (at 10 s)`,
      },
    ],
    related: ['Metrics & Monitoring System', 'Distributed Counter', 'Database Sharding', 'Message Queue'],
  },
  simulator,
}
