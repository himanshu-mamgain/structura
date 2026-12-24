import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, json, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Gossip and SWIM failure detection. The simulator really runs the rumour spreading
// (a seeded random generator picks the peers) and the probe schedule, so the round
// counts on screen are computed, not canned. Timer values are the LAN defaults of
// HashiCorp's memberlist (a SWIM library): probe every 1 s, ack timeout 500 ms,
// gossip every 200 ms, 3 helpers for indirect probes, suspicion multiplier 4.

const PROBE_INTERVAL_S = 1
const PROBE_TIMEOUT_MS = 500
const GOSSIP_MS = 200
const HELPERS = 3
const SUSPICION_MULT = 4

const CLIENT = 'Client (App Request)'
const SEED = 'Seed Node (join point)'
const N1 = 'Node 1'
const N2 = 'Node 2'
const N3 = 'Node 3'
const N4 = 'Node 4 (the one that changes)'
const DETECTOR = 'Failure Detector (ping)'
const TIMER = 'Suspicion Timer'
const RUMORS = 'Rumor Buffer (piggyback)'
const LIST = 'Member List (per node)'

/** A small seeded random generator (mulberry32), so the same input gives the same story. */
function rng(seed: number) {
  let a = seed | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Push gossip: node 0 learns a fact. Each round, every node that knows it tells `fanout`
 * random other nodes. Returns how many nodes know it after each round, and the round in
 * which node 1 (our "Node 4") first hears it.
 */
export function spread(n: number, fanout: number) {
  const rnd = rng(n * 10 + fanout)
  const knows = new Uint8Array(n)
  knows[0] = 1
  let count = 1
  const counts = [1]
  let nodeOneRound = 0
  while (count < n && counts.length < 80) {
    const told: number[] = []
    for (let i = 0; i < n; i++) {
      if (!knows[i]) continue
      for (let k = 0; k < fanout; k++) {
        let j = Math.floor(rnd() * (n - 1))
        if (j >= i) j++ // never tell yourself
        told.push(j)
      }
    }
    for (const j of told) if (!knows[j]) { knows[j] = 1; count++ }
    counts.push(count)
    if (!nodeOneRound && knows[1]) nodeOneRound = counts.length - 1
  }
  return { counts, rounds: counts.length - 1, nodeOneRound }
}

/**
 * SWIM probing: each node walks its own shuffled list of the others, one per period, so Node 4
 * sits at a random place in each of the n − 1 lists. The first period in which any live node
 * reaches it is the smallest of those places.
 */
export function firstProbe(n: number) {
  const rnd = rng(n * 7 + 1)
  let first = Infinity
  for (let i = 0; i < n - 1; i++) first = Math.min(first, 1 + Math.floor(rnd() * (n - 1)))
  return first
}

/** How long a suspect waits before it is declared dead: 4 × max(1, log10(n + 1)) probe periods. */
export const suspicionSeconds = (n: number) => SUSPICION_MULT * Math.max(1, Math.log10(n + 1)) * PROBE_INTERVAL_S

const sec = (x: number) => `${Number(x.toFixed(1))} s`
const countLines = (counts: number[], n: number, shown = 8) =>
  counts
    .slice(0, shown)
    .map((c, r) => `round ${r}: ${c} of ${n} know${r === 0 ? ' (the seed)' : ''}`)
    .join('\n') + (counts.length > shown ? `\n… round ${counts.length - 1}: ${n} of ${n} know` : '')

const SCENARIOS = ['Node 4 crashes', 'Node 4 joins', 'Link to Node 4 is slow, Node 4 is alive'] as const

const simulator: Simulator = {
  fields: [
    { id: 'scenario', label: 'What happens', options: [...SCENARIOS] },
    { id: 'size', label: 'Cluster size', options: ['16 nodes', '100 nodes', '1,000 nodes'] },
    { id: 'fanout', label: 'Peers told per round', options: ['1 peer', '2 peers', '3 peers'] },
    { id: 'indirect', label: 'Indirect probes (ask helpers)', options: ['3 helpers', 'Off'] },
  ],
  defaults: { scenario: 'Node 4 crashes', size: '100 nodes', fanout: '3 peers', indirect: '3 helpers' },
  run({ scenario, size, fanout, indirect }) {
    const n = Number(size.replace(/\D/g, '')) || 100
    const f = Number(fanout.replace(/\D/g, '')) || 3
    const helpers = indirect === 'Off' ? 0 : HELPERS
    const g = spread(n, f)
    const roundsMs = g.rounds * GOSSIP_MS
    const T = suspicionSeconds(n)
    const k = firstProbe(n)
    const input = `${scenario}, ${n.toLocaleString()} nodes, ${f} peer${f > 1 ? 's' : ''} per round${scenario === SCENARIOS[2] ? `, ${helpers ? '3 helpers' : 'no helpers'}` : ''}`
    const steps: Trace['steps'] = []

    if (scenario === 'Node 4 joins') {
      steps.push(
        {
          text: `A new machine, Node 4, starts. Its config holds just one address: the seed. It does not need to know the other ${n - 1} nodes yet.`,
          nodes: [N4, SEED],
          data: `join 10.0.1.10:7946   # the only address in Node 4's config\nPOST /join {"name":"node-4","addr":"10.0.1.14:7946","incarnation":1}`,
        },
        {
          text: `The seed sends back its whole member list in one go (a full state sync over TCP, ${n} entries). Now Node 4 knows everyone. Nobody knows Node 4 yet, except the seed.`,
          nodes: [SEED, LIST, N4],
          data: `members: ${n} entries, each "name, address, state, incarnation"\nnode-4 → ${LIST}: ${n} members loaded`,
        },
        {
          text: `The seed does not call all ${n - 1} other nodes. It puts one small fact, "Node 4 is alive, incarnation 1", in its rumor buffer. Every ${GOSSIP_MS} ms, it adds the fact to messages it already sends to ${f} random peer${f > 1 ? 's' : ''}.`,
          nodes: [SEED, RUMORS],
          data: `rumor: {"state":"alive","node":"node-4","incarnation":1}\nevery ${GOSSIP_MS} ms: pick ${f} random peer${f > 1 ? 's' : ''}, send up to a few rumors (UDP, under about 1,400 bytes)`,
        },
        {
          text: `Everyone who hears the rumor starts passing it on. The number of nodes that know roughly multiplies each round, so the spread is fast at first, then slows when most peers already know.`,
          nodes: [RUMORS, N1, N2, N3],
          data: countLines(g.counts, n),
        },
        {
          text: `After ${g.rounds} rounds (${g.rounds} × ${GOSSIP_MS} ms = ${sec(roundsMs / 1000)}), all ${n} nodes list Node 4. The seed sent only ${f} messages per round, never ${n - 1} at once. Each node's work stays the same however big the cluster is.`,
          nodes: [N1, N2, N3, LIST],
          data: `rounds: ${g.rounds}   time: ${g.rounds} × ${GOSSIP_MS} ms = ${roundsMs} ms\nmessages the seed sent in one round: ${f}   (telling everyone by hand: ${n - 1})`,
        },
        {
          text: `Node 1 adds Node 4 to its shuffled probe list at a random place. Within ${n - 1} probe periods (${n - 1} s) Node 1 will have pinged Node 4 once, and so will every other node. From now on Node 4 is watched like everyone else.`,
          nodes: [N1, DETECTOR, N4, CLIENT],
          data: `probe list of node-1: … node-61, node-4, node-17 …   (inserted at a random place)\nrequests that need node-4's data can now be routed to it`,
        },
      )
      return { input, steps }
    }

    if (scenario === SCENARIOS[2]) {
      steps.push(
        {
          text: `A request arrives at Node 1. Node 4 is healthy, but the network path from Node 1 to Node 4 is congested: an ack takes 650 ms to come back, and Node 1 only waits ${PROBE_TIMEOUT_MS} ms.`,
          nodes: [CLIENT, N1, N4],
          data: `GET /orders/8841 → Node 1\nnode-1 → node-4: round trip 650 ms   (ack timeout ${PROBE_TIMEOUT_MS} ms)\nnode-2 → node-4: round trip 2 ms   (a different path, fine)`,
        },
        {
          text: `This period, the Failure Detector in Node 1 picks Node 4 from its list and sends a ping. No ack comes within ${PROBE_TIMEOUT_MS} ms. Node 1 cannot yet tell if Node 4 is dead or only the path is bad.`,
          nodes: [DETECTOR, N4],
          data: `t = 0 ms     ping → node-4\nt = ${PROBE_TIMEOUT_MS} ms   no ack (it will arrive at 650 ms, too late)`,
        },
      )
      if (helpers) {
        steps.push(
          {
            text: `Node 1 asks ${helpers} other nodes to ping Node 4 for it (a ping-req). The diagram shows Node 2 and Node 3. Their paths are fine, so Node 4 answers them in 2 ms, and they pass the ack back to Node 1.`,
            nodes: [DETECTOR, N2, N3, N4],
            data: `t = ${PROBE_TIMEOUT_MS} ms   ping-req(node-4) → ${helpers} helpers\nt = ${PROBE_TIMEOUT_MS + 3} ms   helper pings node-4, ack in 2 ms\nt = ${PROBE_TIMEOUT_MS + 5} ms   helper → node-1: "node-4 is alive"\nmessages this period: 1 ping + ${helpers} ping-req + ${helpers} pings + ${helpers} acks + ${helpers} relays = ${1 + helpers * 4}`,
          },
          {
            text: `Node 4 stays alive in the Member List. Nothing is suspected and no rumor is started. One slow link cost ${1 + helpers * 4} small messages, once, and nothing else changed.`,
            nodes: [DETECTOR, LIST],
            data: `node-4: alive, incarnation 1   (unchanged)\nrumors started: 0`,
          },
        )
      } else {
        const refuteMs = Math.round((PROBE_INTERVAL_S * 1000) + g.nodeOneRound * GOSSIP_MS)
        const clearMs = refuteMs + roundsMs
        steps.push(
          {
            text: `Indirect probes are off, so Node 1 has no second opinion. The period ends with no ack, and Node 1 marks Node 4 as suspect and starts the Suspicion Timer (${sec(T)} for ${n.toLocaleString()} nodes).`,
            nodes: [DETECTOR, TIMER, LIST],
            data: `t = ${PROBE_INTERVAL_S * 1000} ms   node-4: alive → suspect (incarnation 1)\ntimer = ${SUSPICION_MULT} × max(1, log10(${n} + 1)) × ${PROBE_INTERVAL_S} s = ${sec(T)}`,
          },
          {
            text: `The suspect rumor spreads. It reaches Node 4 itself in round ${g.nodeOneRound} (${g.nodeOneRound * GOSSIP_MS} ms). Node 4 sees "you are suspect", so it raises its own incarnation number from 1 to 2 and spreads "alive, incarnation 2". A higher incarnation beats the older suspect rumor.`,
            nodes: [RUMORS, N4, N2],
            data: `rumor: {"state":"suspect","node":"node-4","incarnation":1}\nnode-4 refutes: {"state":"alive","node":"node-4","incarnation":2}\nreached node-4 at t = ${refuteMs} ms`,
          },
          {
            text: `By t = ${sec(clearMs / 1000)} every node has heard the refutation, long before the ${sec(T)} timer ends. Node 4 is never declared dead. But for about ${sec(clearMs / 1000 - PROBE_INTERVAL_S)} it was marked suspect for no reason, and ${n} nodes did extra work. Indirect probes avoid even that.`,
            nodes: [TIMER, LIST, N1],
            data: `timer cancelled   node-4: suspect(1) → alive(2)\nnoise: suspicion lasted ${sec(clearMs / 1000 - PROBE_INTERVAL_S)}; with 3 helpers it lasts 0 s`,
          },
        )
      }
      return { input, steps }
    }

    // Node 4 crashes
    const detectAt = k * PROBE_INTERVAL_S
    const deadAt = detectAt + T
    const allKnow = deadAt + roundsMs / 1000
    const everyone = n * (n - 1)
    steps.push(
      {
        text: `Node 4 crashes at t = 0. A request that needs Node 4's data reaches Node 1. Node 1 has no way to know yet, so it would still send work to a dead machine.`,
        nodes: [CLIENT, N1, N4],
        data: `GET /orders/8841 → Node 1\nMember List of node-1: node-4 = alive, incarnation 1   (stale)`,
      },
      {
        text: `Every ${PROBE_INTERVAL_S} s, every node probes one member of its own shuffled list. That is 1 ping per node per period, so ${n} nodes send about ${shortNumber(n)} pings a period, not ${shortNumber(everyone)} as "everyone pings everyone" would. Among the ${n - 1} live nodes, the first one to reach Node 4 does so in period ${k}.`,
        nodes: [DETECTOR, N1, N4],
        data: `each node: 1 ping per ${PROBE_INTERVAL_S} s, target = next in its shuffled list\nfirst probe of node-4 anywhere: period ${k}   (every node meets node-4 within ${n - 1} periods)\nall-to-all heartbeats would be ${n} × ${n - 1} = ${everyone.toLocaleString()} messages per period`,
      },
      {
        text: `Node 1 pings Node 4 and waits ${PROBE_TIMEOUT_MS} ms. No ack comes, because the machine is down.`,
        nodes: [DETECTOR, N4],
        data: `t = ${detectAt - PROBE_INTERVAL_S} s   ping → node-4\n+${PROBE_TIMEOUT_MS} ms   no ack`,
      },
    )
    if (helpers) {
      steps.push({
        text: `Node 1 does not trust one failed ping. It asks ${helpers} helpers (Node 2 and Node 3 are drawn) to ping Node 4 too. They wait the rest of the period. Nobody gets an ack.`,
        nodes: [DETECTOR, N2, N3, N4],
        data: `ping-req(node-4) → ${helpers} helpers\n${helpers} helpers ping node-4 → no ack\n${helpers} helpers → node-1: nack (no ack by ${PROBE_INTERVAL_S * 1000} ms)`,
      })
    }
    steps.push(
      {
        text: `The period ends at t = ${sec(detectAt)}. Node 1 marks Node 4 suspect, not dead, and starts the Suspicion Timer. It lasts ${sec(T)}: ${SUSPICION_MULT} × max(1, log10(${n} + 1)) × ${PROBE_INTERVAL_S} s. A bigger cluster waits longer, because rumors need more rounds to reach Node 4 for it to say "I am here".`,
        nodes: [DETECTOR, TIMER, LIST],
        data: `t = ${sec(detectAt)}   node-4: alive → suspect (incarnation 1)\ntimer = ${SUSPICION_MULT} × max(1, log10(${n + 1})) × ${PROBE_INTERVAL_S} s = ${sec(T)}\nthe suspect rumor spreads in ${g.rounds} rounds (${sec(roundsMs / 1000)})`,
      },
      {
        text: `The suspect rumor spreads, but nobody can refute it: a dead node cannot raise its incarnation. The timer runs to the end at t = ${sec(deadAt)}.`,
        nodes: [TIMER, RUMORS, N2],
        data: `rumor: {"state":"suspect","node":"node-4","incarnation":1}\nno "alive, incarnation 2" arrives\nt = ${sec(deadAt)}   timer fires`,
      },
      {
        text: `Node 1 marks Node 4 dead and puts that in its rumor buffer. Each round, ${f} random peer${f > 1 ? 's' : ''} hear${f > 1 ? '' : 's'} it and pass it on. The counts show the spread:`,
        nodes: [TIMER, LIST, RUMORS, N3],
        data: countLines(g.counts, n),
      },
      {
        text: `The whole cluster agrees at t = ${sec(allKnow)}: ${sec(detectAt)} to detect, ${sec(T)} to be sure, ${sec(roundsMs / 1000)} to tell everyone. Requests are now routed away from Node 4.`,
        nodes: [N1, N2, N3, CLIENT],
        data: json({ detect_s: detectAt, suspicion_s: Number(T.toFixed(2)), spread_s: roundsMs / 1000, everyone_knows_at_s: Number(allKnow.toFixed(2)) }),
      },
    )
    return { input, steps }
  },
}

export const gossipProtocol: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'gossip-protocol',
  title: 'Gossip Protocol & Failure Detection (SWIM)',
  blurb: 'How a big cluster learns who is alive, with no central server and constant work per node',
  guides: ['db-consensus', 'primer-availability-vs-consistency', 'primer-consistency-patterns'],
  takeaways: [
    'Gossip means each node tells a few random peers what it knows, every round, so a fact reaches all n nodes in about log n rounds.',
    'SWIM failure detection costs each node one ping per period, however big the cluster is, while all-to-all heartbeats cost n × (n − 1).',
    'One missed ping is not a death: ask helpers to ping the node (indirect probe), then mark it suspect, and only later dead.',
    'A suspect node can fight back: it raises its incarnation number and the higher number beats the old rumor, so slow is not mistaken for dead.',
    'Gossip is eventually consistent: for a short time two nodes can disagree, so use it for membership and health, not for money or locks.',
    'Cassandra, Consul, Redis Cluster and DynamoDB-style stores use gossip to find each other and to spot failures.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [{ id: 'cluster', label: 'Cluster (every node runs the same code)' }],
    nodes: [
      { id: 'client', label: CLIENT, shape: 'ellipse', color: 'blue', group: null },
      { id: 'seed', label: SEED, shape: 'rectangle', color: 'violet', group: null },
      { id: 'n1', label: N1, shape: 'rectangle', color: 'violet', group: 'cluster' },
      { id: 'n2', label: N2, shape: 'rectangle', color: 'violet', group: 'cluster' },
      { id: 'n3', label: N3, shape: 'rectangle', color: 'violet', group: 'cluster' },
      { id: 'n4', label: N4, shape: 'rectangle', color: 'violet', group: 'cluster' },
      { id: 'det', label: DETECTOR, shape: 'diamond', color: 'violet', group: 'cluster' },
      { id: 'timer', label: TIMER, shape: 'rectangle', color: 'orange', group: 'cluster' },
      { id: 'rumors', label: RUMORS, shape: 'rectangle', color: 'yellow', group: 'cluster' },
      { id: 'list', label: LIST, shape: 'rectangle', color: 'green', group: 'cluster' },
    ],
    edges: [
      { from: 'client', to: 'n1', label: 'request', dashed: false },
      { from: 'n4', to: 'seed', label: 'join', dashed: true },
      { from: 'seed', to: 'rumors', label: 'new fact', dashed: false },
      { from: 'n1', to: 'det', label: 'every 1 s', dashed: false },
      { from: 'det', to: 'n4', label: 'ping', dashed: false },
      { from: 'det', to: 'n2', label: 'ping-req', dashed: true },
      { from: 'det', to: 'n3', label: 'ping-req', dashed: true },
      { from: 'n2', to: 'n4', label: 'indirect ping', dashed: true },
      { from: 'det', to: 'timer', label: 'no ack: suspect', dashed: false },
      { from: 'timer', to: 'list', label: 'mark dead', dashed: false },
      { from: 'list', to: 'rumors', label: 'state change', dashed: false },
      { from: 'rumors', to: 'n2', label: 'piggyback', dashed: false },
      { from: 'rumors', to: 'n3', label: 'piggyback', dashed: false },
      { from: 'n4', to: 'rumors', label: 'refute (higher incarnation)', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'members',
        name: 'members (in memory, on every node)',
        columns: [
          { name: 'name', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'address', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'state', type: "enum('alive','suspect','dead')", pk: false, fk: null, nullable: false, unique: false },
          { name: 'incarnation', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'state_changed_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'rumors',
        name: 'rumors (queue, in memory)',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'about', type: 'text', pk: false, fk: 'members.name', nullable: false, unique: false },
          { name: 'state', type: "enum('alive','suspect','dead')", pk: false, fk: null, nullable: false, unique: false },
          { name: 'incarnation', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'sent_times', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [{ from: 'members', to: 'rumors', kind: 'one-to-many', label: 'is the subject of' }],
  },
  explanation: {
    title: 'Gossip Protocol & Failure Detection (SWIM)',
    summary:
      'In a cluster of hundreds of machines, each one must know who is alive. Asking a central server fails when it dies, and all-to-all heartbeats grow with the square of the cluster. Gossip fixes both: each node pings one peer per second and tells a few random peers what it knows, so news reaches everyone in a handful of rounds.',
    sections: [
      {
        heading: 'Overview',
        body: 'A cluster is a group of machines that work as one system, such as a Cassandra database with 100 nodes. Each node must know which others are alive, so it can send work only to healthy ones. A central health checker is one more thing that can fail. Having every node ping every other node every second takes n × (n − 1) messages: 9,900 for 100 nodes and 999,000 for 1,000. Gossip is the fix. Every node does the same small job each round: ping one peer, and share what it knows with a few random peers. SWIM (Scalable Weakly-consistent Infection-style process group Membership) is the best-known design for it.',
      },
      {
        heading: 'Requirements',
        body: '- Every node learns when a node joins, crashes or leaves.\n- A crash is found fast: within seconds, not minutes.\n- A slow link or a slow node is not mistaken for a dead node (few false alarms).\n- The work per node stays the same when the cluster grows from 100 to 1,000 nodes.\n- No single point of failure: no master, no central health checker.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Messages per period: SWIM sends 1 ping and 1 ack per node, so 100 nodes send 200 and 1,000 nodes send 2k. All-to-all heartbeats send 9,900 and 999,000.\n- Spread time: with 3 peers told per round and one round every 200 ms, the simulator needs 7 rounds for 100 nodes (1.4 s) and 8 rounds for 1,000 nodes (1.6 s). Ten times more nodes costs one more round.\n- Suspicion timeout: 4 × max(1, log10(n + 1)) probe periods of 1 s: 8 s for 100 nodes, 12 s for 1,000 nodes.\n- First probe of a crashed node: with 99 live nodes, each walks its own shuffled list, so the earliest probe is about period 2 (period 1 for 1,000 nodes in the simulator).\n- Retransmits: a rumor is sent 4 × ceil(log10(n + 1)) times: 12 for 100 nodes, 16 for 1,000.',
      },
      {
        heading: 'Step by step',
        body: '1. A new Node 4 (the one that changes) contacts the Seed Node (join point), which sends its Member List (per node) and learns about the new node.\n2. The Seed Node (join point) puts the new fact in its Rumor Buffer (piggyback), and every 200 ms tells a few random peers.\n3. Each Node 1, Node 2 and Node 3 that hears it passes it on, so the fact spreads in about log n rounds.\n4. Every 1 s, the Failure Detector (ping) in Node 1 pings one member of its shuffled list, such as Node 4 (the one that changes).\n5. With no ack, Node 1 asks Node 2 and Node 3 to ping Node 4 (the one that changes) too (ping-req).\n6. If nobody gets an ack, the node becomes suspect and the Suspicion Timer starts.\n7. A live suspect refutes by raising its incarnation number. A dead one cannot, so when the timer ends, the Member List (per node) says dead.\n8. That change goes into the Rumor Buffer (piggyback) and spreads, and the Client (App Request) is routed to healthy nodes only.',
      },
      {
        heading: 'Components',
        body: '- Client (App Request): sends reads and writes to any node, which routes them using its own Member List.\n- Seed Node (join point): a well-known address a new node contacts first. It gives out the member list and starts the gossip about the newcomer. It is only needed to join.\n- Node 1: a normal cluster node that probes others and gossips.\n- Node 2: a normal node; it also acts as a helper for indirect probes.\n- Node 3: a normal node; the second helper in the diagram (the default asks 3).\n- Node 4 (the one that changes): the node that joins, crashes or is slow, depending on the scenario.\n- Failure Detector (ping): sends one ping a period to one member, then ping-req to helpers if no ack arrives.\n- Suspicion Timer: gives a suspect time to refute before it is declared dead.\n- Rumor Buffer (piggyback): the small queue of recent changes, added to the messages a node already sends.\n- Member List (per node): that node\'s own view of every member: state and incarnation number.',
      },
      {
        heading: 'Key decisions',
        body: '- Gossip vs central registry: a registry (like ZooKeeper or etcd) gives one agreed answer but needs a consensus group. Gossip is cheaper and has no master, but views differ for a moment.\n- Gossip vs all-to-all heartbeats: all-to-all finds a crash in one period but costs n × (n − 1) messages. SWIM spreads the cost: n pings per period.\n- Suspect before dead: marking dead at the first missed ping gives many false alarms. A suspicion period lets a live node say "I am here".\n- Indirect probes: the direct path may be bad while the node is fine. Three helpers with independent paths remove most false alarms.\n- Piggyback vs separate messages: rumors ride on pings and acks, so there is no extra traffic, only slightly bigger packets.\n- Fanout: telling 3 peers per round instead of 1 cut 100 nodes from 14 rounds to 7 in the simulator, at 3 times the messages.',
      },
      {
        heading: 'Scaling and failure',
        body: '- More nodes: per-node traffic is constant, spread time grows with log n, and the suspicion timeout grows with log10(n + 1).\n- Network partition: each side thinks the other side died. When it heals, nodes with higher incarnation numbers win, and the sides merge. Do not use gossip membership to decide who may write.\n- A node that pauses (a long garbage-collection pause or a VM freeze) may be declared dead and then come back. Its next message with a higher incarnation corrects everyone.\n- Rumor storms: every rumor is sent a limited number of times (4 × ceil(log10(n + 1))), then dropped, so old news cannot loop forever.\n- Lost messages: gossip uses UDP, which may drop packets. Repeats make the loss harmless. Nodes also do a full list sync with one random peer now and then, to repair any gaps.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why does gossip reach all nodes in about log n rounds, and what happens with a fanout of 1?\n- Why does SWIM use a suspect state, and what does an incarnation number do?\n- How do indirect probes cut false positives, and what do they not fix?\n- How is gossip different from Raft or Paxos, and when would you use each?\n- Which systems use gossip, and for what (membership, schema, health, counters)?\n- What happens in a network partition, and when it heals?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Spread a rumor by push gossip',
        language: 'javascript',
        source: `// n nodes; node 0 learns a fact. Each round every node that knows it tells \`fanout\` random others.
export function rounds(n, fanout) {
  const knows = new Array(n).fill(false)
  knows[0] = true
  let count = 1
  let round = 0
  while (count < n) {
    const told = []
    for (let i = 0; i < n; i++) {
      if (!knows[i]) continue
      for (let k = 0; k < fanout; k++) {
        let j = Math.floor(Math.random() * (n - 1))
        if (j >= i) j++ // never pick yourself
        told.push(j)
      }
    }
    for (const j of told) if (!knows[j]) { knows[j] = true; count++ }
    round++
  }
  return round
}

console.log(rounds(100, 3)) // usually 7 or 8: about log n, not n`,
        versions: [
          {
            language: 'java',
            source: `import java.util.ArrayList;
import java.util.List;
import java.util.Random;

public class Gossip {
  // n nodes; node 0 learns a fact. Each round every node that knows it tells fanout random others.
  static int rounds(int n, int fanout, Random rnd) {
    boolean[] knows = new boolean[n];
    knows[0] = true;
    int count = 1, round = 0;
    while (count < n) {
      List<Integer> told = new ArrayList<>();
      for (int i = 0; i < n; i++) {
        if (!knows[i]) continue;
        for (int k = 0; k < fanout; k++) {
          int j = rnd.nextInt(n - 1);
          if (j >= i) j++; // never pick yourself
          told.add(j);
        }
      }
      for (int j : told) if (!knows[j]) { knows[j] = true; count++; }
      round++;
    }
    return round;
  }

  public static void main(String[] args) {
    System.out.println(rounds(100, 3, new Random())); // usually 7 or 8
  }
}`,
          },
        ],
      },
      {
        title: 'Which rumor wins: incarnation numbers',
        language: 'javascript',
        source: `// A node gets a message about member "node-4". Does it replace what we know?
// This is the SWIM rule: a higher incarnation wins, and suspect/dead beat alive on a tie.
export function wins(msg, cur) {
  if (!cur) return true
  if (msg.state === 'dead') return msg.inc >= cur.inc
  if (cur.state === 'dead') return msg.state === 'alive' && msg.inc > cur.inc // a rejoin
  if (msg.state === 'alive') return msg.inc > cur.inc
  return cur.state === 'alive' ? msg.inc >= cur.inc : msg.inc > cur.inc // suspect
}

let view = { state: 'alive', inc: 1 }
const suspect = { state: 'suspect', inc: 1 }
if (wins(suspect, view)) view = suspect // Node 1 suspects node-4
const refute = { state: 'alive', inc: 2 } // node-4 raised its incarnation
console.log(wins(refute, view)) // true: alive(2) beats suspect(1)
console.log(wins({ state: 'alive', inc: 1 }, view)) // false: the old "alive" cannot undo suspect`,
        versions: [
          {
            language: 'java',
            source: `public class Rumors {
  enum State { ALIVE, SUSPECT, DEAD }
  record Entry(State state, int inc) {}

  // A higher incarnation wins; suspect and dead beat alive on a tie.
  static boolean wins(Entry msg, Entry cur) {
    if (cur == null) return true;
    if (msg.state() == State.DEAD) return msg.inc() >= cur.inc();
    if (cur.state() == State.DEAD) return msg.state() == State.ALIVE && msg.inc() > cur.inc(); // a rejoin
    if (msg.state() == State.ALIVE) return msg.inc() > cur.inc();
    return cur.state() == State.ALIVE ? msg.inc() >= cur.inc() : msg.inc() > cur.inc(); // suspect
  }

  public static void main(String[] args) {
    Entry view = new Entry(State.SUSPECT, 1);
    System.out.println(wins(new Entry(State.ALIVE, 2), view)); // true
    System.out.println(wins(new Entry(State.ALIVE, 1), view)); // false
  }
}`,
          },
        ],
      },
      {
        title: 'Join a cluster with HashiCorp memberlist (Go)',
        language: 'go',
        source: `package main

import (
	"fmt"
	"github.com/hashicorp/memberlist"
)

func main() {
	cfg := memberlist.DefaultLANConfig() // probe 1 s, ack timeout 500 ms, gossip 200 ms, 3 peers
	cfg.Name = "node-4"
	list, err := memberlist.Create(cfg)
	if err != nil {
		panic(err)
	}
	// Only the seed's address is needed; the full member list comes back in one sync.
	if _, err := list.Join([]string{"10.0.1.10:7946"}); err != nil {
		panic(err)
	}
	for _, m := range list.Members() {
		fmt.Println(m.Name, m.Addr)
	}
}`,
      },
    ],
    related: ['Leader election (Raft)', 'Consistent hashing', 'Service discovery', 'Key-value store', 'Eventual consistency'],
  },
  simulator,
}
