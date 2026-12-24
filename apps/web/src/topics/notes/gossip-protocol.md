# Gossip Protocol & Failure Detection (SWIM)

> 💡 **TL;DR**: A **gossip protocol** lets a big group of machines share news the way office rumours travel: every second, each machine tells a few random others what it knows, and those pass it on. News reaches all `n` machines in about log₂ `n` rounds, with no central server. **SWIM** (Scalable Weakly-consistent Infection-style process group Membership) adds a cheap way to spot dead machines: each machine pings one other machine per second, asks helpers when a ping fails, and only then starts a countdown to declare it dead.

## What it is, and what problem it solves

A **cluster** is a group of machines that work together as one system, for example a database spread over 100 servers. Each server (a **node**) must know which other nodes are alive, because it should send work only to healthy ones. That list is called **membership**.

You have three simple ways to keep membership, and each has a cost:

- **A central checker.** One server pings everybody. If it dies, nobody knows who is alive. It is a single point of failure.
- **Everyone pings everyone.** Every node sends a heartbeat (a small "I am alive" message) to every other node each second. For 100 nodes that is 100 × 99 = 9,900 messages a second. For 1,000 nodes it is 1,000 × 999 = 999,000. The work grows with the square of the cluster size.
- **Gossip.** Each node does a small, fixed amount of work: ping one peer per second and share news with a few random peers. 100 nodes send 200 messages a second (1 ping + 1 reply each). 1,000 nodes send 2k. The work per node does not grow.

The price of gossip is that nodes do not agree at the same instant. For a second or two, node A may think node 4 is alive while node B thinks it is dead. This is **eventual consistency**: given a little time without new changes, all nodes end up with the same view.

## At a glance

| Idea | What it means | Number in our 100-node example |
|---|---|---|
| Round | One gossip tick; every node that knows a fact tells peers | 1 round = 200 ms |
| Fanout | How many random peers a node tells per round | 3 peers |
| Spread time | Rounds until all nodes know a fact | 7 rounds = 1.4 s |
| Probe period | How often a node pings one member | 1 s |
| Ack timeout | How long it waits for the reply (the ack, short for acknowledgement) | 500 ms |
| Helpers | Other nodes asked to ping a silent node (indirect probe) | 3 nodes |
| Suspicion timeout | How long a suspect has to prove it is alive | 8 s (4 × log₁₀(101) × 1 s) |
| Incarnation | A counter a node raises to override rumours about itself | starts at 1 |

The timer values are the default LAN (local area network, one data centre) settings of HashiCorp's memberlist, a Go library that implements SWIM and powers Consul and Nomad.

## How it works underneath

### Part 1: spreading news (infection-style gossip)

Say a new node joins and the seed (the well-known node it contacts first) learns of it. Round 0: 1 node of 100 knows. Each round, every node that knows the fact picks 3 random other nodes and tells them. Our simulator (a seeded random generator, so it is repeatable) gives:

| Round | Nodes that know (of 100) |
|---|---|
| 0 | 1 |
| 1 | 4 |
| 2 | 14 |
| 3 | 45 |
| 4 | 84 |
| 5 | 99 |
| 6 | 99 |
| 7 | 100 |

The number roughly multiplies by 3 to 4 each round at the start (1 → 4 → 14 → 45), so it takes about log₄(100) ≈ 3.3 rounds to reach half. The last few nodes take longer, because a random pick often lands on a node that already knows. So the total is a bit more than log: 7 rounds here, which is 7 × 200 ms = 1.4 s. For 1,000 nodes the same setup needs 8 rounds (1.6 s). Ten times more nodes costs about one extra round. That is why gossip scales.

If each node told only 1 peer, the number would only double each round, and 100 nodes need 14 rounds (2.8 s). With 3 peers it is 7 rounds, but 3 times more messages. This is the fanout trade-off.

### Part 2: finding dead nodes (SWIM)

SWIM splits the problem in two: detecting failures, and telling everyone.

1. **Probe.** Each node has its own shuffled list of the other members and walks through it, one per period. Every node is therefore probed by every other node once within n − 1 periods, and by someone almost at once (in our simulator the first probe of the crashed node happens in period 2).
2. **Ping.** Node 1 sends a ping. A live node replies with an ack within 500 ms.
3. **Indirect probe.** No ack? Node 1 does not conclude anything yet. It asks 3 helpers to ping the target (a ping-req). Maybe only the path between node 1 and the target is bad. Helpers have different paths. If any helper gets an ack, the target is fine.
4. **Suspect.** If nobody gets an ack by the end of the 1 s period, node 1 marks the target **suspect** and starts the suspicion timer. Suspect is a waiting room between alive and dead.
5. **Refute.** The suspect rumour spreads, and eventually reaches the target itself. A live target answers with "alive, incarnation 2". A higher incarnation number beats an older rumour about the same node, so the suspicion is cleared everywhere.
6. **Dead.** If the timer ends with no refutation, the node is marked **dead** and that is gossiped too.

Time to agree for a crash in our 100-node default: about 2 s to first notice (period 2), 8 s suspicion timeout (4 × max(1, log₁₀(100 + 1)) × 1 s = 8.02 s), and 1.4 s to spread: about 11.4 s total.

### Why the news rides on pings

Rumours are not sent as separate messages. Each ping and ack carries a few recent rumours as extra bytes (piggybacking). So gossip adds almost no new packets. Each rumour is re-sent only a limited number of times: 4 × ceil(log₁₀(n + 1)), which is 12 for 100 nodes and 16 for 1,000. After that it is dropped, so old news cannot circulate forever.

## One example from start to end

Node 4 crashes at t = 0 in a 100-node cluster (3 peers per round, 3 helpers):

| Time | What happens |
|---|---|
| 0 s | Node 4 crashes. Every other node still lists it as alive, incarnation 1. |
| 1 to 2 s | Period 2: Node 1's list reaches Node 4. Ping, no ack in 500 ms. |
| 1.5 to 2 s | Node 1 asks 3 helpers to ping Node 4. No ack. |
| 2 s | Node 4 is marked **suspect** (incarnation 1). Rumour starts; timer set to 8 s. |
| 2 to 3.4 s | Suspect rumour spreads over 7 rounds. Nobody can refute. |
| 10 s | Timer ends. Node 1 marks Node 4 **dead**. |
| 10 to 11.4 s | Dead rumour spreads in 7 rounds. |
| 11.4 s | All 99 live nodes route around Node 4. |

Now the same scenario with a **slow link** instead of a crash: Node 1's path to Node 4 takes 650 ms (ack timeout is 500 ms), but Node 4 is fine. With helpers, Node 2 pings Node 4 and gets an ack in 2 ms, and relays it. Cost: 1 ping + 3 ping-req + 3 pings + 3 acks + 3 relays = 13 messages, once. With helpers off, Node 4 is suspect for about 2 s before it refutes, and 100 nodes do extra work for nothing.

## Code you can run

The first block simulates push gossip: node 0 knows a fact, and each round every node that knows it tells `fanout` random others. It returns how many rounds until all `n` nodes know.

```js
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
console.log(rounds(100, 3)) // usually 7 or 8
```

The second block is the rule that decides which of two rumours about the same node wins. A higher incarnation wins; on a tie, suspect and dead beat alive. That is why an old "alive, incarnation 1" cannot undo "suspect, incarnation 1", but "alive, incarnation 2" can.

```js
export function wins(msg, cur) {
  if (!cur) return true
  if (msg.state === 'dead') return msg.inc >= cur.inc
  if (cur.state === 'dead') return msg.state === 'alive' && msg.inc > cur.inc
  if (msg.state === 'alive') return msg.inc > cur.inc
  return cur.state === 'alive' ? msg.inc >= cur.inc : msg.inc > cur.inc
}
```

## Who uses it

| System | What gossip does there |
|---|---|
| Apache Cassandra (a distributed database) | Nodes gossip once a second with up to 3 peers about who is up, and share schema and load. It uses a phi accrual detector (a score of how unlikely the silence is) rather than fixed timeouts. |
| HashiCorp Consul (service discovery) | Uses SWIM through memberlist to track the nodes in a datacenter. |
| Redis Cluster | Nodes gossip over a second port to share which nodes hold which hash slots, and to flag failures. |
| Amazon Dynamo-style stores (Riak, Voldemort) | Gossip membership and ring changes. |

## How to choose

| Need | Pick | Why |
|---|---|---|
| Hundreds to thousands of nodes, find failures, no master | Gossip with SWIM | Constant work per node, no single point of failure |
| An exact agreed answer, such as "who is the leader" | Consensus (Raft, see [Leader election](/?topic=leader-election&read)) | Gossip views can differ for a moment |
| A small cluster (under about 10 nodes) | A central registry or all-to-all heartbeats | The simple way costs little at this size |
| A catalogue other services query | A registry such as [Service discovery](/?topic=service-discovery&read) | Clients want one answer, not a convergent view |
| Spread large data (files, tables) | Not gossip | Rumours are tiny; move big data with a direct copy |

Rule of thumb: use gossip to learn **who is there and who is healthy**. Use consensus for **who decides** and for anything where two nodes disagreeing means lost money.

## ⚠️ Critical Mistakes

- **Declaring dead at the first missed ping.** A garbage-collection pause (the language runtime freezing for a second to clean memory) or one lost packet looks like a crash. Use suspect, helpers and a timeout.
- **Skipping indirect probes.** One bad link then makes a healthy node look dead. Three helpers over different paths remove most such false alarms.
- **Setting the suspicion timeout too short.** If it is shorter than the time a rumour needs to reach the suspect and the answer to come back (about 2 × the spread time), live nodes get declared dead. Scale it with log₁₀(n + 1).
- **Using gossip for decisions that must be exact.** Two nodes can briefly disagree about who is alive. Never let that decide who may write, or who holds a lock. Use [Locking](/?topic=locking&read) or consensus.
- **Forgetting the incarnation number.** Without it, a rumour "suspect" can never be cleared, and a restarted node cannot rejoin because its old "dead" entry keeps winning.
- **No full state sync.** Gossip messages are small and can be lost. Nodes should also swap their full member list with one random peer every so often (anti-entropy), or lost updates cause long-lived disagreement.
- **Seeds that are a single point of failure.** Give new nodes 2 or 3 seed addresses. The seed is needed only to join.

## Interview Q&As

I searched PracHub, LeetCode Discuss and Glassdoor-based guides for reports that name gossip and found none, so no company is attached to the questions below. They are the follow-ups interviewers typically push with.

**Q: Why does gossip reach every node in about log n rounds?**
A: Each round, every node that knows the news tells `f` random nodes, so the number that know grows by about a factor of `1 + f` early on. 1 → 4 → 14 → 45 → 84 with `f` = 3 in our simulation. It takes about log base (1 + f) of `n` rounds to reach most nodes, plus a few more for the stragglers. For 100 nodes it was 7 rounds; for 1,000 it was 8. Say this in the interview: "ten times the nodes costs about one more round."

**Q: Why not have every node heartbeat every other node?**
A: It takes n × (n − 1) messages per period: 9,900 for 100 nodes and 999,000 for 1,000. SWIM sends one ping and one ack per node: 200 and 2k. Both find a crash in seconds, but one cost explodes.

**Q: Why does SWIM have a "suspect" state?**
A: A missed ack can mean a dead node, or a pause, a lost packet or a busy network. Suspect gives the node a chance to say "I am alive" before it is declared dead, which would remove it from the cluster and trigger expensive data re-copying.

**Q: What does an incarnation number do?**
A: It is a counter that only the node itself can raise. When a node hears it is suspected, it raises its incarnation (1 → 2) and spreads "alive, incarnation 2". Any node that sees both rumours keeps the higher number, so the suspicion is cleared everywhere. Only the real node can do this, so a dead node cannot.

**Q: What do indirect probes fix, and what do they not fix?**
A: They fix a bad path between two nodes (a congested link, one bad switch): helpers have other paths, so they get through. They do not fix a node that is truly slow for everyone, or a network partition that cuts off the helpers too.

**Q: What happens in a network partition?**
A: Each side declares the other dead and carries on with its smaller cluster. When the partition heals, the dead nodes see the rumour about themselves, raise their incarnation and rejoin. Gossip alone cannot stop both sides from accepting writes, so do not use it to choose who may write.

**Q: How would you test it?**
A: Run the protocol in a simulator with a seeded random generator, as this page does, and check: spread rounds against log n, no false deaths with 5% packet loss, and detection time under a bound. Then add fault injection: kill a node, add 650 ms latency to one link, freeze a process for 3 s.

## Related topics

- [Leader election](/?topic=leader-election&read): consensus, for when an exact answer is needed.
- [Service discovery](/?topic=service-discovery&read): a registry-based way to find healthy instances.
- [Consistent hashing](/?topic=consistent-hashing&read): the ring whose membership changes gossip announces.
- [Key-value store](/?topic=key-value-store&read): a Dynamo-style store that gossips membership.
- [Redis replication](/?topic=redis-replication&read): Redis Cluster uses gossip between nodes.

## Sources

- [SWIM: Scalable Weakly-consistent Infection-style Process Group Membership Protocol](https://www.cs.cornell.edu/projects/Quicksilver/public_pdfs/SWIM.pdf), Das, Gupta and Motivala, 2002.
- [hashicorp/memberlist](https://github.com/hashicorp/memberlist) (MPL-2.0): the default LAN timings used on this page (probe interval 1 s, probe timeout 500 ms, gossip interval 200 ms, 3 gossip nodes, 3 indirect checks, suspicion multiplier 4, retransmit multiplier 4). Checked against its `DefaultLANConfig`.
- [Consul gossip protocol](https://developer.hashicorp.com/consul/docs/concepts/gossip)
- [Cassandra gossip architecture](https://cassandra.apache.org/doc/latest/cassandra/architecture/gossip.html)

## Why This Matters

Every large distributed system has to answer "who is alive right now?" without a single machine that can fail and take the answer with it. Gossip is the answer that scales: constant work per node, news in log n rounds, and a suspect state that keeps one bad packet from tearing a healthy node out of the cluster. If you can explain why all-to-all heartbeats do not scale, what SWIM changes, and what an incarnation number is for, you can reason about Cassandra, Consul and Redis Cluster in an interview.
