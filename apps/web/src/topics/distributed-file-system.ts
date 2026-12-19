import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch, from the public descriptions of the Google File System paper (2003) and
// Apache HDFS. The simulator writes one file into a small cluster of 9 DataNodes in 3 racks, then
// kills some of them, and counts what is lost from the real placement of every block (a fixed
// pseudo-random seed, so the same input always gives the same answer). Stated assumptions: a
// NameNode object (file, directory or block) takes about 150 bytes of memory, a DataNode can send
// and receive 100 MB a second while re-copying, the client's network card does 125 MB a second
// (1 Gbit/s), and a node is declared dead after 630 s (HDFS default: 2 × 300 s + 10 × 3 s).

const NODES = 9
const RACK_SIZE = 3
const OBJECT_BYTES = 150
const COPY_MB_S = 100
const CLIENT_MB_S = 125
const HEARTBEAT_S = 3
const DEAD_AFTER_S = 630
const EC_DATA = 6
const EC_PARITY = 3
const SEED = 20261219

const SIZES = ['1 GB', '100 GB', '1 TB']
const SIZE_MB = [1024, 102_400, 1_048_576]
const BLOCKS = ['64 MB', '128 MB', '256 MB']
const BLOCK_MB = [64, 128, 256]
const COPIES = ['1 copy', '2 copies', '3 copies', `Erasure coding (${EC_DATA} data + ${EC_PARITY} parity)`]
const PLACEMENT = ['Random nodes', 'Rack-aware (1 rack, then 2 on another)']
const FAILURES = ['No failure', 'One DataNode dies', 'Two DataNodes die', 'One whole rack dies', 'Four DataNodes die']
const DEAD: number[][] = [[], [0], [0, 4], [0, 1, 2], [0, 1, 4, 7]]

const L = {
  client: 'Client (HDFS library)',
  nn: 'NameNode (file and block map, in memory)',
  journal: 'Journal Nodes (3, shared edit log)',
  standby: 'Standby NameNode (hot spare)',
  racks: ['DataNodes, Rack A (blocks on disk)', 'DataNodes, Rack B (blocks on disk)', 'DataNodes, Rack C (blocks on disk)'],
  repl: 'Replication Monitor (re-copies lost blocks)',
  ec: 'Erasure Coding Worker (cold files)',
  jobs: 'Compute Job (runs next to its data)',
}

const rackOf = (n: number) => Math.floor(n / RACK_SIZE)
const nodeName = (n: number) => `dn${n + 1} (rack ${'ABC'[rackOf(n)]})`

function size(mb: number): string {
  if (mb >= 1_048_576) return `${Number((mb / 1_048_576).toFixed(2))} TB`
  if (mb >= 1024) return `${Number((mb / 1024).toFixed(1))} GB`
  return `${mb} MB`
}

function time(s: number): string {
  if (s < 90) return `${Math.round(s)} s`
  if (s < 5400) return `${(s / 60).toFixed(1)} min`
  return `${(s / 3600).toFixed(1)} hours`
}

// Small, fast, repeatable random numbers (mulberry32).
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Where each block's copies live. The client is outside the cluster, so the first copy goes to a
// random node. Rack-aware: the second copy goes to another rack, the third to a different node of
// that same rack (so a copy crosses between racks only once while writing, and one rack can die).
function place(blocks: number, copies: number, rackAware: boolean): number[][] {
  const rand = rng(SEED)
  const out: number[][] = []
  for (let b = 0; b < blocks; b++) {
    const picked: number[] = []
    if (rackAware && copies >= 2) {
      const first = Math.floor(rand() * NODES)
      picked.push(first)
      const rack = (rackOf(first) + 1 + Math.floor(rand() * 2)) % 3
      const second = rack * RACK_SIZE + Math.floor(rand() * RACK_SIZE)
      picked.push(second)
      if (copies >= 3) {
        let third = second
        while (third === second) third = rack * RACK_SIZE + Math.floor(rand() * RACK_SIZE)
        picked.push(third)
      }
    } else {
      while (picked.length < copies) {
        const n = Math.floor(rand() * NODES)
        if (!picked.includes(n)) picked.push(n)
      }
    }
    out.push(picked)
  }
  return out
}

const simulator: Simulator = {
  fields: [
    { id: 'size', label: 'File size', options: SIZES },
    { id: 'block', label: 'Block size', options: BLOCKS },
    { id: 'copies', label: 'How the data is made safe', options: COPIES },
    { id: 'placement', label: 'Where the copies go', options: PLACEMENT },
    { id: 'failure', label: 'What breaks after the write', options: FAILURES },
  ],
  defaults: {
    size: SIZES[1],
    block: BLOCKS[1],
    copies: COPIES[2],
    placement: PLACEMENT[1],
    failure: FAILURES[3],
  },
  run(values) {
    const si = SIZES.includes(values.size) ? SIZES.indexOf(values.size) : 1
    const bi = BLOCKS.includes(values.block) ? BLOCKS.indexOf(values.block) : 1
    const ci = COPIES.includes(values.copies) ? COPIES.indexOf(values.copies) : 2
    const fi = FAILURES.includes(values.failure) ? FAILURES.indexOf(values.failure) : 3
    const rackAware = values.placement !== PLACEMENT[0]
    const sizeMb = SIZE_MB[si]
    const blockMb = BLOCK_MB[bi]
    const erasure = ci === 3
    const copies = erasure ? 1 : ci + 1
    const dead = DEAD[fi]
    const alive = NODES - dead.length
    const blocks = sizeMb / blockMb
    const groups = Math.ceil(blocks / EC_DATA)

    // Objects the NameNode keeps in memory: the file, plus one per block (or per block group).
    const objects = 1 + (erasure ? groups : blocks)
    const heap = objects * OBJECT_BYTES
    const smallFiles = sizeMb // the same data as 1 MB files: one file and one block each
    const smallHeap = smallFiles * 2 * OBJECT_BYTES

    const stored = erasure ? (sizeMb * (EC_DATA + EC_PARITY)) / EC_DATA : sizeMb * copies
    const steps: Trace['steps'] = []

    steps.push({
      text: `A client creates ${size(sizeMb)} of data as one file, /data/events/2026-12-19.log. The HDFS library asks the NameNode, which keeps the whole file tree and the block map in memory and does not touch file data. The NameNode records the file and writes the change to the Journal Nodes first, so it survives a restart. The file is cut into blocks of ${blockMb} MB: ${size(sizeMb)} ÷ ${blockMb} MB = ${shortNumber(blocks)} blocks${erasure ? `, grouped ${EC_DATA} at a time into ${shortNumber(groups)} block groups` : ''}. The NameNode now holds ${shortNumber(objects)} objects × about ${OBJECT_BYTES} bytes = about ${size(heap / 1_048_576)}${heap < 1_048_576 ? ` (${shortNumber(heap)} bytes)` : ''} of memory for this file.`,
      nodes: [L.client, L.nn, L.journal],
      data: `create /data/events/2026-12-19.log  blockSize=${blockMb}MB\nblocks = ${size(sizeMb)} / ${blockMb} MB = ${blocks}\nNameNode heap ≈ ${objects} × ${OBJECT_BYTES} B = ${heap} B`,
    })

    const layout = place(erasure ? 0 : blocks, copies, rackAware)
    const first = erasure ? [...Array(NODES).keys()] : layout[0]
    const pipeline = first.map(nodeName).join(erasure ? ' · ' : ' → ')
    const racksUsed = new Set(first.map(rackOf)).size
    const sendMb = erasure ? (sizeMb * (EC_DATA + EC_PARITY)) / EC_DATA : sizeMb
    steps.push({
      text: erasure
        ? `For each block group the client cuts ${EC_DATA} blocks into small cells, works out ${EC_PARITY} parity cells (extra cells from which lost cells can be rebuilt), and sends all ${NODES} cells at once, one to each DataNode. With only ${NODES} nodes, every node gets one cell of every group, so every rack gets ${RACK_SIZE}. The client sends ${EC_DATA + EC_PARITY} cells for every ${EC_DATA} of data: ${size(sizeMb)} × ${EC_DATA + EC_PARITY}/${EC_DATA} = ${size(sendMb)}. At ${CLIENT_MB_S} MB a second (a 1 Gbit/s network card) that takes ${time(sendMb / CLIENT_MB_S)}. The data now takes ${size(stored)} on disk: ${(stored / sizeMb).toFixed(1)}× the file.`
        : `For every block the NameNode picks ${copies === 1 ? 'one DataNode' : `${copies} DataNodes`} (${rackAware && copies >= 2 ? 'rack-aware: the first copy anywhere, the second in another rack, the third on a different node of that same rack' : 'any nodes at random'}). The client sends the block to the first one only. That node saves it and forwards it to the next, in a pipeline, so the client's network card sends each byte once: ${size(sizeMb)} at ${CLIENT_MB_S} MB a second (1 Gbit/s) is ${time(sizeMb / CLIENT_MB_S)}. Block 1 went to ${pipeline}, on ${racksUsed} rack${racksUsed === 1 ? '' : 's'}. The cluster stores ${size(stored)} in all (${copies}× the file).`,
      nodes: erasure ? [L.client, ...L.racks] : [L.client, ...new Set(first.map((n) => L.racks[rackOf(n)]))],
      data: erasure
        ? `block group 1 → cells on ${pipeline}\nsent by client: ${size(sizeMb)} × 9/6 = ${size(sendMb)}\non disk: ${size(stored)} (1.5×)`
        : `block 1 → ${pipeline}\non disk: ${size(sizeMb)} × ${copies} = ${size(stored)}`,
    })

    steps.push({
      text: `Every DataNode sends the NameNode a heartbeat every ${HEARTBEAT_S} seconds: "I am alive, my disks are this full." These ${NODES} nodes send ${(NODES / HEARTBEAT_S).toFixed(0)} heartbeats a second; a cluster of 5k nodes sends about 1,667. A DataNode also sends a block report, the list of every block it holds, when it starts and then every 6 hours. This is how the NameNode learns where blocks are: it never saves block locations on disk. It rebuilds them from the reports after a restart. A node that stays silent for ${DEAD_AFTER_S} s (${time(DEAD_AFTER_S)}) is declared dead.`,
      nodes: [...L.racks, L.nn],
      data: `heartbeat dn1 → NameNode every ${HEARTBEAT_S} s\nblock report every 6 hours\ndead after silence of 2 × 300 s + 10 × ${HEARTBEAT_S} s = ${DEAD_AFTER_S} s`,
    })

    const readNode = first[first.length - 1]
    steps.push({
      text: erasure
        ? `To read, the client asks the NameNode for the block group's cells. Then it reads ${EC_DATA} data cells from ${EC_DATA} nodes at once, so one read uses ${EC_DATA} disks and ${EC_DATA} network paths. The file bytes never pass through the NameNode, so the NameNode only does small look-ups. A compute job that needs this data is scheduled on a machine that already holds a cell, so less crosses the network.`
        : `To read, the client asks the NameNode for the locations of a block. The NameNode returns every copy, nearest first: the same machine, then the same rack, then another rack. The client reads from ${nodeName(readNode)}. The file bytes never pass through the NameNode, so a single NameNode can serve thousands of readers: it only does small look-ups. A compute job is started on a machine that already holds the block (data locality), so ${blockMb} MB is read from a local disk and not over the network.`,
      nodes: [L.client, L.nn, L.jobs, L.racks[rackOf(readNode)]],
      data: `open /data/events/2026-12-19.log, offset 0\nNameNode → block 1: ${erasure ? pipeline : first.map(nodeName).join(', ')}\nclient → ${erasure ? 'cells from 6 nodes' : nodeName(readNode)}: read ${blockMb} MB`,
    })

    if (dead.length === 0) {
      steps.push({
        text: `Nothing breaks in this run, so every block has all its copies. Try a failure to see what the Replication Monitor does. Remember that with ${erasure ? `${NODES} nodes` : `${copies} ${copies === 1 ? 'copy' : 'copies'}`} the cluster ${erasure ? `can lose any ${EC_PARITY} nodes` : copies === 1 ? 'loses data as soon as one node dies' : `can lose any ${copies - 1} nodes that hold the same block`}.`,
        nodes: [L.nn, L.repl],
        data: `dead nodes: 0\nunder-replicated blocks: 0\nlost blocks: 0`,
      })
    } else {
      let lost = 0
      let under = 0 // copies that must be made
      const worst = { alive: copies }
      if (!erasure) {
        for (const reps of layout) {
          const live = reps.filter((n) => !dead.includes(n)).length
          if (live === 0) lost++
          else if (live < copies) under += copies - live
          if (live < worst.alive) worst.alive = live
        }
      } else if (dead.length > EC_PARITY) {
        lost = groups
      }
      const deadNames = dead.map(nodeName).join(', ')
      const racksHit = [...new Set(dead.map(rackOf))].map((r) => L.racks[r])
      steps.push({
        text: `${FAILURES[fi]}: ${deadNames}. ${dead.length === 1 ? 'Its heartbeats stop' : 'Their heartbeats stop'}. For ${time(DEAD_AFTER_S)} the NameNode waits, because a restart or a short network break would otherwise cause a lot of useless copying. Then it marks the nodes dead and removes their blocks from the map. ${erasure ? `Each block group has lost ${dead.length} of its ${NODES} cells.` : `${shortNumber(layout.filter((r) => r.some((n) => dead.includes(n))).length)} of the ${shortNumber(blocks)} blocks lost at least one copy.`} ${alive} nodes are left.`,
        nodes: [...racksHit, L.nn],
        data: `silent: ${deadNames}\nafter ${DEAD_AFTER_S} s → marked dead, ${alive} of ${NODES} nodes left`,
      })

      if (erasure) {
        if (lost > 0) {
          steps.push({
            text: `${dead.length} cells are gone from every group, but ${EC_DATA + EC_PARITY} − ${EC_PARITY} = ${EC_DATA} cells are the least needed to rebuild, and only ${NODES - dead.length} are left. All ${shortNumber(groups)} block groups are lost: ${size(sizeMb)} cannot be read back. Erasure coding with ${EC_PARITY} parity cells survives ${EC_PARITY} lost nodes, not ${dead.length}.`,
            nodes: [L.nn, L.ec],
            data: `cells left per group: ${NODES - dead.length}, needed: ${EC_DATA}\nlost block groups: ${groups} of ${groups}`,
          })
        } else {
          const rebuildMb = (dead.length * stored) / NODES
          const readMb = rebuildMb * EC_DATA
          steps.push({
            text: `Every group still has ${NODES - dead.length} of ${NODES} cells and needs only ${EC_DATA}, so no data is lost, and reads keep working: the client reads any ${EC_DATA} cells and rebuilds the missing ones in memory (a degraded read, slower). To restore full safety, the cells are rebuilt: ${size(rebuildMb)} are lost (${dead.length} of ${NODES} nodes × ${size(stored / NODES)} each). To rebuild one cell the worker must read ${EC_DATA} others, so the network carries ${EC_DATA} × ${size(rebuildMb)} = ${size(readMb)}. That is the price of erasure coding: a failure costs ${EC_DATA}× more traffic than copying a replica. At ${COPY_MB_S} MB a second from each of ${alive} nodes it takes about ${time(readMb / (alive * COPY_MB_S))}.`,
            nodes: [L.nn, L.ec, ...L.racks],
            data: `cells lost per group: ${dead.length} (≤ ${EC_PARITY}: safe)\nrebuild reads ${EC_DATA} × ${size(rebuildMb)} = ${size(readMb)}\ntime ≈ ${size(readMb)} / (${alive} × ${COPY_MB_S} MB/s) = ${time(readMb / (alive * COPY_MB_S))}`,
          })
        }
      } else if (lost > 0 || under > 0) {
        const copyMb = under * blockMb
        const copyTime = copyMb / (alive * COPY_MB_S)
        steps.push({
          text: `The Replication Monitor scans the block map for blocks with fewer copies than wanted (${copies}). ${under > 0 ? `${shortNumber(under)} copies must be made: ${shortNumber(under)} × ${blockMb} MB = ${size(copyMb)}. Each surviving node reads and sends at ${COPY_MB_S} MB a second, so ${alive} nodes in parallel take ${size(copyMb)} ÷ ${alive * COPY_MB_S} MB/s = ${time(copyTime)}. The cluster is fully safe again ${time(DEAD_AFTER_S + copyTime)} after the failure (${time(DEAD_AFTER_S)} wait + ${time(copyTime)} copying). During that time a second failure can be fatal.` : 'No block can be copied from nothing.'} ${lost > 0 ? `${shortNumber(lost)} of the ${shortNumber(blocks)} blocks lost every copy: they are reported as MISSING and the file cannot be read in full. ${copies === 1 ? 'With one copy, every block on a dead node is gone.' : rackAware ? 'The failure was bigger than the copies could cover.' : 'Rack-aware placement would have kept more of them.'}` : 'Every block still had at least one copy, so nothing is lost.'}`,
          nodes: [L.nn, L.repl, ...L.racks],
          data: `blocks with 0 copies left: ${lost}\ncopies to make: ${under}${under ? ` × ${blockMb} MB = ${size(copyMb)}\ntime ≈ ${time(copyTime)} (${alive} nodes × ${COPY_MB_S} MB/s)` : ''}\nworst block: ${worst.alive} of ${copies} copies left`,
        })
      } else {
        steps.push({
          text: `No block had a copy on a dead node, so nothing needs copying. With ${blocks} blocks this can happen by luck.`,
          nodes: [L.nn, L.repl],
          data: `blocks affected: 0`,
        })
      }
    }

    steps.push({
      text: `Compare what each choice costs. Disk: ${erasure ? `erasure coding stores ${(stored / sizeMb).toFixed(1)}×` : `${copies} ${copies === 1 ? 'copy stores' : 'copies store'} ${copies}×`} the file, ${size(stored)} here. Survives: ${erasure ? `any ${EC_PARITY} lost nodes` : copies === 1 ? 'no failure at all' : `${copies - 1} lost nodes holding the same block`}. For 3 copies the numbers are 3× and 2 lost copies; for erasure coding with ${EC_DATA}+${EC_PARITY} they are 1.5× and 3 lost cells, which is half the disk for more safety. The cost is that writes are computed and reads and rebuilds touch ${EC_DATA} nodes, so teams keep hot data replicated and move cold data to erasure coding.`,
      nodes: [L.ec, L.nn, ...L.racks],
      data: `3 copies: 3.0× disk, survives 2\nerasure ${EC_DATA}+${EC_PARITY}: ${((EC_DATA + EC_PARITY) / EC_DATA).toFixed(1)}× disk, survives ${EC_PARITY}\nthis run: ${size(stored)} on disk`,
    })

    steps.push({
      text: `The NameNode keeps one object in memory for each file and each block, so the number of files matters more than their size. This ${size(sizeMb)} file is ${shortNumber(objects)} objects, about ${size(heap / 1_048_576)}. The same ${size(sizeMb)} stored as 1 MB files is ${shortNumber(smallFiles)} files and as many blocks: ${shortNumber(smallFiles * 2)} objects × ${OBJECT_BYTES} bytes = about ${size(smallHeap / 1_048_576)} of memory, ${Math.round(smallHeap / heap).toLocaleString('en-US')} times more, for the same data. This is the small-files problem: the cluster's size limit is the NameNode's memory, not the disks. The cure is to pack small files into big ones (Parquet files, SequenceFiles, an archive).`,
      nodes: [L.nn],
      data: `one big file: ${objects} objects → ${size(heap / 1_048_576)}\n${shortNumber(smallFiles)} files of 1 MB: ${shortNumber(smallFiles * 2)} objects → ${size(smallHeap / 1_048_576)}`,
    })

    steps.push({
      text: `The NameNode is the one box everything depends on. So two more run beside it. The active NameNode writes every change to 3 Journal Nodes, and counts it as saved once 2 of the 3 (a majority) have it. The Standby NameNode reads the same log and keeps its own copy of the map, and the DataNodes send their reports to both. If the active one dies, a failover controller (it uses ZooKeeper, a small coordination service) promotes the Standby, normally within a minute (an assumption: it depends on the setup). The old one is fenced off, cut off from the Journal Nodes, so two NameNodes can never both write.`,
      nodes: [L.nn, L.standby, L.journal],
      data: `edit #48211 → journal1 ✓ journal2 ✓ journal3 ✗  (2 of 3: saved)\nstandby replays edits up to #48211\nactive dies → standby becomes active; old active fenced`,
    })

    return {
      input: `${size(sizeMb)} · ${blockMb} MB blocks · ${erasure ? `erasure ${EC_DATA}+${EC_PARITY}` : `${copies} ${copies === 1 ? 'copy' : 'copies'}${copies > 1 ? (rackAware ? ', rack-aware' : ', random') : ''}`} · ${FAILURES[fi].toLowerCase()}`,
      steps,
    }
  },
}

export const distributedFileSystem: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'distributed-file-system',
  title: 'Distributed File System (HDFS and GFS)',
  blurb: 'Store files too big for one disk: a NameNode keeps the map, DataNodes keep the blocks, copies spread over racks, and lost blocks are copied again',
  guides: ['erasure-coding', 'scale-distributed-storage', 'scale-object-storage', 'db-consensus'],
  takeaways: [
    'Split every file into big blocks (64 to 256 MB) and keep the file-to-block map on one small metadata server, so the data path never goes through it.',
    'Keep three copies of each block on different nodes, with two of them on one rack and one on another, so a disk, a node or a whole rack can fail without losing data.',
    'Treat failure as normal: DataNodes send a heartbeat every 3 seconds, and a Replication Monitor copies any block that has fewer copies than wanted.',
    'The NameNode holds about 150 bytes per file and block in memory, so millions of tiny files break a cluster long before its disks fill.',
    'Erasure coding (6 data + 3 parity cells) stores 1.5× the data instead of 3× and survives 3 lost nodes, but a rebuild reads 6 cells for each cell it restores, so it suits cold data.',
    'Make the NameNode highly available with a shared edit log on 3 Journal Nodes and a Standby, and fence the old active one so only one NameNode ever writes.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'meta', label: 'Metadata (small, in memory)' },
      { id: 'data', label: 'Data (big, on disks)' },
    ],
    nodes: [
      { id: 'client', label: L.client, shape: 'ellipse', color: 'blue', group: null },
      { id: 'nn', label: L.nn, shape: 'rectangle', color: 'violet', group: 'meta' },
      { id: 'journal', label: L.journal, shape: 'rectangle', color: 'green', group: 'meta' },
      { id: 'standby', label: L.standby, shape: 'rectangle', color: 'violet', group: 'meta' },
      { id: 'repl', label: L.repl, shape: 'rectangle', color: 'orange', group: 'meta' },
      { id: 'racka', label: L.racks[0], shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'rackb', label: L.racks[1], shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'rackc', label: L.racks[2], shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'ec', label: L.ec, shape: 'rectangle', color: 'orange', group: 'data' },
      { id: 'jobs', label: L.jobs, shape: 'rectangle', color: 'violet', group: null },
    ],
    edges: [
      { from: 'client', to: 'nn', label: 'create, open (metadata only)', dashed: false },
      { from: 'nn', to: 'client', label: 'block locations', dashed: true },
      { from: 'client', to: 'racka', label: 'write block, read block', dashed: false },
      { from: 'racka', to: 'rackb', label: 'forward copy', dashed: false },
      { from: 'rackb', to: 'rackc', label: 'forward copy', dashed: false },
      { from: 'racka', to: 'nn', label: 'heartbeat, block report', dashed: true },
      { from: 'rackb', to: 'nn', label: 'heartbeat, block report', dashed: true },
      { from: 'rackc', to: 'nn', label: 'heartbeat, block report', dashed: true },
      { from: 'nn', to: 'journal', label: 'log every change', dashed: false },
      { from: 'standby', to: 'journal', label: 'read the log', dashed: false },
      { from: 'standby', to: 'nn', label: 'takes over if it dies', dashed: true },
      { from: 'nn', to: 'repl', label: 'under-replicated list', dashed: false },
      { from: 'repl', to: 'racka', label: 'copy this block', dashed: false },
      { from: 'repl', to: 'rackc', label: 'copy this block', dashed: false },
      { from: 'ec', to: 'nn', label: 'find cold files', dashed: false },
      { from: 'ec', to: 'rackb', label: 'write stripes, drop copies', dashed: false },
      { from: 'jobs', to: 'nn', label: 'where are the blocks?', dashed: false },
      { from: 'jobs', to: 'racka', label: 'read the local block', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'inodes',
        name: 'inodes',
        columns: [
          { name: 'inode_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'parent_id', type: 'bigint', pk: false, fk: 'inodes.inode_id', nullable: true, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'is_dir', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
          { name: 'owner', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'permissions', type: 'smallint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'block_size_mb', type: 'int', pk: false, fk: null, nullable: true, unique: false },
          { name: 'policy', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(parent_id, name): unique, walk a path one name at a time'],
      },
      {
        id: 'blocks',
        name: 'blocks',
        columns: [
          { name: 'block_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'inode_id', type: 'bigint', pk: false, fk: 'inodes.inode_id', nullable: false, unique: false },
          { name: 'index_in_file', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'length_bytes', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'generation_stamp', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(inode_id, index_in_file): the blocks of a file in order'],
      },
      {
        id: 'block_locations',
        name: 'block_locations',
        columns: [
          { name: 'block_id', type: 'bigint', pk: true, fk: 'blocks.block_id', nullable: false, unique: false },
          { name: 'datanode_id', type: 'text', pk: true, fk: 'datanodes.datanode_id', nullable: false, unique: false },
        ],
        indexes: ['(datanode_id): every block on a node, used when it dies'],
      },
      {
        id: 'datanodes',
        name: 'datanodes',
        columns: [
          { name: 'datanode_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'rack', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'capacity_gb', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'used_gb', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'last_heartbeat', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(rack): choose a node on another rack'],
      },
    ],
    relations: [
      { from: 'blocks', to: 'inodes', kind: 'one-to-many', label: 'is a piece of' },
      { from: 'block_locations', to: 'blocks', kind: 'one-to-many', label: 'copy of' },
      { from: 'block_locations', to: 'datanodes', kind: 'one-to-many', label: 'stored on' },
    ],
  },
  explanation: {
    title: 'Distributed File System (HDFS and GFS)',
    summary:
      'A distributed file system stores files that are too big, or too many, for one machine. It cuts each file into big blocks, spreads copies of every block over many cheap machines in different racks, and keeps the map from file to blocks on one small metadata server. Machines fail all the time, so it notices dead machines and copies their blocks again.',
    sections: [
      {
        heading: 'Overview',
        body: 'Google described the idea in its 2003 Google File System (GFS) paper, and Apache HDFS (Hadoop Distributed File System) copied it as open source. They store logs, crawled pages and the input of big data jobs: files of gigabytes to terabytes, written once and read many times.\n\nThe key move is to split the job in two. A NameNode (GFS calls it the master) keeps only metadata: the folder tree and which blocks make up each file. Many DataNodes (GFS: chunkservers) keep the blocks. A client asks the NameNode where to go, then talks to the DataNodes directly, so file bytes never pass through the NameNode.\n\nIn the simulator, 100 GB is written with 128 MB blocks and 3 rack-aware copies: 800 blocks, 300 GB on disk. When a whole rack dies, every block still has a copy elsewhere, and the Replication Monitor makes the missing copies. With one copy, the same failure loses data.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Create, append to, read and delete very large files, and list folders.\n- Read a file in parallel from many machines.\n- Keep working while machines and disks die.\n\nHow well it must do it:\n- No lost data when a disk, a node or a rack fails.\n- High throughput for big sequential reads and writes. Low latency for one small read is not the goal.\n- Grow by adding cheap machines.\n- Files are written once, then appended to or read. Editing the middle of a file is not supported.',
      },
      {
        heading: 'Capacity estimates',
        body: '- A 1 TB file with 128 MB blocks is 1,048,576 MB ÷ 128 MB = 8,192 blocks.\n- 3 copies: 8,192 × 3 = 24,576 block copies, 3 TB on disk.\n- NameNode memory: about 150 bytes for each file and block. 8,193 objects × 150 bytes = about 1.2 MB. The same 1 TB as 1 MB files is 1,048,576 files and as many blocks: 2,097,152 objects × 150 = about 315 MB.\n- A cluster with 100 million files and 200 million blocks needs 300 million objects × 150 bytes = 45 GB of heap.\n- Heartbeats: every 3 s, so 5k DataNodes send about 1,667 a second.\n- A node holding 24 TB that dies must be re-copied. At 100 MB a second that is 240,000 s (2.8 days) from one node. Spread over 100 nodes it is 2,400 s (40 minutes), which is why many nodes copy in parallel.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client (HDFS library) asks the NameNode (file and block map, in memory) to create a file. The NameNode saves the change to the Journal Nodes (3, shared edit log) and answers with the first block\'s DataNodes.\n2. The client sends the block to the first DataNode in DataNodes, Rack A (blocks on disk), which forwards it down a pipeline to DataNodes, Rack B (blocks on disk) and DataNodes, Rack C (blocks on disk).\n3. Every DataNode sends the NameNode heartbeats and block reports.\n4. To read, the client asks the NameNode for block locations and reads from the nearest copy. A Compute Job (runs next to its data) is started on a machine that already holds the block.\n5. When a node goes silent for 10.5 minutes, the NameNode marks it dead, and the Replication Monitor (re-copies lost blocks) copies every block that now has too few copies.\n6. The Erasure Coding Worker (cold files) rewrites old, rarely read files as erasure-coded stripes and drops the extra copies.\n7. The Standby NameNode (hot spare) follows the log in the Journal Nodes (3, shared edit log) and takes over if the active NameNode dies.',
      },
      {
        heading: 'Components',
        body: '- Client (HDFS library): asks the NameNode for locations, then reads and writes blocks on DataNodes directly.\n- NameNode (file and block map, in memory): keeps the folder tree, the blocks of each file and where the copies are, in memory.\n- Journal Nodes (3, shared edit log): three small servers that keep the log of every metadata change; a change counts once 2 of them have it.\n- Standby NameNode (hot spare): replays the log so its map is ready to take over.\n- DataNodes, Rack A (blocks on disk): machines in the first rack that store block copies and send heartbeats.\n- DataNodes, Rack B (blocks on disk): machines in the second rack that store block copies.\n- DataNodes, Rack C (blocks on disk): machines in the third rack that store block copies.\n- Replication Monitor (re-copies lost blocks): finds blocks with too few copies and tells a DataNode to copy them.\n- Erasure Coding Worker (cold files): turns cold files into erasure-coded stripes to save disk.\n- Compute Job (runs next to its data): a MapReduce or Spark task that the scheduler starts on a machine that holds its block.',
      },
      {
        heading: 'Key decisions',
        body: '- One metadata server, not many. One NameNode keeps the design simple and gives a single, consistent view of the folder tree. The limit is its memory, which is why files must be big.\n- Big blocks. A 128 MB block makes the block map small and the read a long, fast, sequential one. Small blocks mean more objects and more seeks.\n- Copies by rack. Two copies in one rack and one in another keep the write cheap (one hop between racks) and survive a rack failure.\n- Write once, append only. No in-place edits means copies never disagree.\n- Replicate hot data, erasure-code cold data. Replication is simple and fast to read; erasure coding halves the disk.\n- Failures are normal. Detect by heartbeat, repair by copying. Do not try to prevent failure.',
      },
      {
        heading: 'Scaling and failure',
        body: '- NameNode memory: the first limit. Pack small files; or split the folder tree over several NameNodes (HDFS federation).\n- NameNode failure: use the shared log and a Standby. Fence the old NameNode.\n- DataNode failure: heartbeats stop, the Replication Monitor copies. A second failure during the repair is the danger.\n- Disk corruption: every block has a checksum, checked on every read and by a background scan. A bad copy is deleted and copied again from a good one.\n- Slow disks: reads move to another copy.\n- Uneven disks: a balancer moves blocks from full nodes to empty ones.\n- Object stores such as S3 now take much of this work, since they offer the same big, durable files with no NameNode to run (see the Object Storage topic).',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why is the block 128 MB and not 4 KB?\n- What happens when the NameNode dies?\n- How do you place copies? Why two racks?\n- How do you know a DataNode is dead, and why wait 10 minutes?\n- Why do small files hurt?\n- When is erasure coding better than three copies?\n- How would you support appends or concurrent writers?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Choose where the copies of a block go',
        language: 'javascript',
        source: `// Rack-aware placement for 3 copies. Racks are lists of node names.
// 1st copy: any node. 2nd: a node in another rack. 3rd: a different node in that same rack.
function placeBlock(racks, copies = 3) {
  const pick = (list, not = []) => {
    const free = list.filter((n) => !not.includes(n))
    return free[Math.floor(Math.random() * free.length)]
  }
  const all = racks.flat()
  const first = pick(all)
  const result = [first]
  if (copies >= 2) {
    const other = racks.filter((r) => !r.includes(first))
    const rack = other[Math.floor(Math.random() * other.length)]
    const second = pick(rack)
    result.push(second)
    if (copies >= 3) result.push(pick(rack, [second]))
  }
  return result
}`,
        versions: [
          {
            language: 'python',
            source: `import random

def place_block(racks, copies=3):
    # 1st: any node. 2nd: another rack. 3rd: a different node in that same rack.
    first = random.choice([n for r in racks for n in r])
    result = [first]
    if copies >= 2:
        rack = random.choice([r for r in racks if first not in r])
        second = random.choice(rack)
        result.append(second)
        if copies >= 3:
            result.append(random.choice([n for n in rack if n != second]))
    return result`,
          },
          {
            language: 'java',
            source: `List<String> placeBlock(List<List<String>> racks, int copies) {
  Random rnd = new Random();
  List<String> all = racks.stream().flatMap(List::stream).toList();
  String first = all.get(rnd.nextInt(all.size()));
  List<String> result = new ArrayList<>(List.of(first));
  if (copies >= 2) {
    List<List<String>> others = racks.stream().filter(r -> !r.contains(first)).toList();
    List<String> rack = others.get(rnd.nextInt(others.size()));
    String second = rack.get(rnd.nextInt(rack.size()));
    result.add(second);
    if (copies >= 3) {
      List<String> rest = rack.stream().filter(n -> !n.equals(second)).toList();
      result.add(rest.get(rnd.nextInt(rest.size())));
    }
  }
  return result;
}`,
          },
        ],
      },
      {
        title: 'Find blocks that need another copy',
        language: 'javascript',
        source: `// The Replication Monitor's loop. blockMap: blockId -> Set of live node names.
// Nodes silent for more than 630 s are dead, and their blocks no longer count.
const DEAD_AFTER_MS = 630_000

function underReplicated(blockMap, lastHeartbeat, wanted = 3, now = Date.now()) {
  const live = (node) => now - lastHeartbeat.get(node) < DEAD_AFTER_MS
  const todo = []
  for (const [blockId, nodes] of blockMap) {
    const alive = [...nodes].filter(live)
    if (alive.length === 0) todo.push({ blockId, state: 'MISSING' }) // nothing to copy from
    else if (alive.length < wanted) todo.push({ blockId, state: 'COPY', from: alive[0], missing: wanted - alive.length })
  }
  // Blocks with the fewest live copies first: they are closest to being lost.
  return todo.sort((a, b) => (b.missing ?? 99) - (a.missing ?? 99))
}`,
      },
      {
        title: 'Memory the NameNode needs',
        language: 'javascript',
        source: `// About 150 bytes for every file and every block (a rule of thumb from HDFS).
const OBJECT_BYTES = 150

function nameNodeBytes(files, bytesPerFile, blockBytes = 128 * 2 ** 20) {
  const blocksPerFile = Math.max(1, Math.ceil(bytesPerFile / blockBytes))
  return files * (1 + blocksPerFile) * OBJECT_BYTES
}

// 1 TB as one file: ~1.2 MB.  1 TB as 1 MB files: 1,048,576 files, ~315 MB.
console.log(nameNodeBytes(1, 2 ** 40))
console.log(nameNodeBytes(2 ** 20, 2 ** 20))`,
      },
    ],
    related: ['Object storage', 'Erasure coding', 'Consistent hashing', 'Leader election', 'Database sharding'],
  },
  simulator,
}
