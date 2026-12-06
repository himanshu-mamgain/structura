# Consistent Hashing

> 💡 **TL;DR**: When data is spread over several servers (cache nodes, database shards), something must decide **which server owns which key**. The obvious way, `hash(key) % N` (N is the number of servers), breaks badly when N changes: adding a fifth server to four moves about **80%** of keys, and every moved key is a cache miss that falls on the database. **Consistent hashing** places both keys and servers on a **ring** of hash values; a key belongs to the first server clockwise from it. Adding or removing a server then moves only the keys next to it, about **1 in N+1** (20% when going from 4 to 5). Giving each server many **virtual nodes** (tokens) on the ring keeps the shares even.

## At a glance

| Question | Answer |
|---|---|
| The problem | Choosing which of N servers stores each key, so that N can change |
| The naive way | `hash(key) % N`: even, but changing N moves almost every key |
| The ring | Hash values from 0 to 2^32 − 1 arranged in a circle |
| Where a key goes | Hash the key onto the ring, walk clockwise, first server wins |
| Add a server | Only keys between it and the server before it move: about 1/(N+1) |
| Remove a server | Only its own keys move, to the next server clockwise |
| Virtual nodes | Each server placed many times (here 100) so the shares even out |
| Used by | Cache clients for Memcached, Amazon's Dynamo design, Cassandra, load balancers |
| Close relative | Redis Cluster: a fixed 16,384 hash slots instead of a ring |

## What consistent hashing is, and the problem it solves

Say you have four cache servers, Cache Node A to D, holding user profiles. Your app needs a rule that turns a key such as `user:1001` into one server, the same one every time, without asking anyone. A **hash function** helps: it turns any text into a big number that looks random but is always the same for the same text. In this topic, `hash32("user:1001")` = 2,322,934,078.

The first rule everyone thinks of is **modulo**: divide by the number of servers and keep the remainder.

```javascript
const nodes = ['A', 'B', 'C', 'D']
const owner = (key) => nodes[hash32(key) % nodes.length]
owner('user:1001')   // 2,322,934,078 % 4 = 2 → 'C'
```

It spreads keys perfectly evenly. The trouble starts when the number of servers changes. Add a fifth server, and the same key is now `2,322,934,078 % 5 = 3` → D. It moved, even though nothing about C changed. Almost every key moves the same way.

**Consistent hashing** is a rule where changing the number of servers moves only the keys that have to move. It was introduced in a 1997 research paper by Karger and others for web caching, and became famous through Amazon's Dynamo design in 2007.

## Follow the numbers: what a new server costs

The topic's simulator measures 10k sample keys (`user:0` to `user:9999`) on four nodes, then adds Cache Node E:

| How keys find a node | Shares on 4 nodes | Keys that move when E joins | Extra database reads (at 20k reads a second) |
|---|---|---|---|
| `hash % N` | A 24.9%, B 24.9%, C 25.3%, D 25.0% | **79.6%** | 20k × 0.796 ≈ **15.9k a second** |
| Ring, 1 token per node | A 45.7%, B 9.0%, C 42.0%, D 3.3% | 5.5% (by luck) | about 1.1k a second |
| Ring, 100 tokens per node | A 27.2%, B 23.6%, C 20.9%, D 28.4% | **18.2%** | 20k × 0.182 ≈ **3.6k a second** |

Every key that moves is a **cache miss** on its new node: the data isn't there yet, so the read falls through to the database. A database sized for a warm cache's few misses suddenly gets 15.9k extra reads a second with modulo. That's how "we added one cache server" becomes an outage.

Why those numbers:

- **Modulo**: a key stays put only if `h % 4` and `h % 5` happen to give the same server, which is true for about 1 key in 5. So about 4 in 5 (80%) move; the simulator measured 79.6%.
- **Ring**: the new server takes over a share of the ring, and only the keys in that share move. With 5 servers, a fair share is 1/5 = 20%; with 100 tokens per node it measured 18.2%.

## How the ring works

Picture the hash values 0 to 2^32 − 1 (about 4.3 billion) bent into a circle, like a clock face:

1. **Place the servers.** Hash each server's name, such as `hash32("Cache Node A#0")`, and put a marker, called a **token**, at that position.
2. **Place the key.** `hash32("user:1001")` = 2,322,934,078, which is 2,322,934,078 ÷ 2^32 × 360° ≈ **194.7°** round the ring.
3. **Walk clockwise** from the key to the first token. That token's server owns the key. Past the top, wrap around to 0.

```javascript
// ring: tokens sorted by position, e.g. [{ pos: 120334, node: 'Cache Node C' }, …]
function ownerOnRing(ring, h) {
  let lo = 0
  let hi = ring.length
  while (lo < hi) {                       // binary search: first token with pos >= h
    const mid = (lo + hi) >> 1
    if (ring[mid].pos < h) lo = mid + 1
    else hi = mid
  }
  return ring[lo % ring.length]           // past the last token? wrap to the first
}
```

The tokens are kept in a sorted array, so finding the owner is a **binary search**: about log₂(400) ≈ 9 comparisons for 4 nodes × 100 tokens. That runs in the app itself (the **Cache Router**, a client library), so there's no extra network hop.

**Adding a server** puts its tokens on the ring. Each new token takes over only the keys between it and the previous token, which used to belong to whichever server came next. Every other key keeps its owner.

**Removing a server** (or a crash) deletes its tokens. Its keys now walk a little further, to the next token clockwise. Keys on the other servers don't move at all: when Cache Node B crashed in the simulation, 0 keys moved between the healthy nodes, whereas with modulo about half of them did.

## Virtual nodes: why one token isn't enough

With one token per server, each server owns one arc, and the arc sizes are pure luck. The measurement above shows it: A owned 45.7% of the keys and D only 3.3%. A is overloaded, D is idle, and when one fails, all its load lands on a single neighbour.

**Virtual nodes** (vnodes) fix this: each server is placed on the ring many times, as `A#0`, `A#1` … `A#99`. Each server then owns many small arcs scattered round the ring, and the luck averages out: with 100 tokens each, the shares were 20.9% to 28.4%.

Two more benefits:

- **Spreading the load of a failure.** When B goes down, its 100 small arcs go to many different neighbours, not all to one.
- **Different-sized servers.** A server with twice the memory gets twice as many tokens, and so about twice the keys.

The cost is a bigger ring to keep in memory and search: 4 nodes × 100 tokens = 400 entries here, still tiny.

## Who knows the ring? Membership

Every app server must use the **same** list of nodes, or two of them will send the same key to different places. A **Membership Service** (ZooKeeper, etcd, or the cache cluster's own gossip protocol, where nodes tell each other who's alive) holds the current list. Routers watch it and rebuild their ring when it changes.

While a change spreads, some routers briefly use the old ring. For a cache that only costs a few misses. For a database that stores data, a node must first copy the data it's taking over, then start serving it.

## Where it's used, and Redis's variant

- **Cache clients**: Memcached clients commonly use a ring with many points per server, so adding a server doesn't empty the whole cache.
- **Distributed databases**: Amazon's Dynamo design, and Apache Cassandra, place nodes on a token ring and store each key on the first few nodes clockwise (its **replicas**: copies of the data).
- **Load balancers**: sending the same user to the same backend (useful for caches on that backend) while backends come and go.

**Redis Cluster** uses a related idea: **hash slots**. Every key goes to one of exactly 16,384 slots (`CRC16(key) % 16384`, where CRC16 is a simple checksum function), and each node owns a range of slots. Adding a node means moving some slots to it. The slot count never changes, so the modulo is safe; the cluster just reassigns slots instead of moving every key.

## The numbers, worked out

- **Ring size**: 2^32 = 4,294,967,296 positions, one for every possible 32-bit hash value.
- **Key position**: `user:1001` hashes to 2,322,934,078; ÷ 4,294,967,296 × 360° = **194.7°**.
- **Keys moved by modulo, 4 → 5 servers**: a key stays only when both remainders pick the same server, about 1 in 5, so about **80%** move (measured 79.6%).
- **Keys moved by the ring, 4 → 5 servers**: the new server's fair share, 1 ÷ 5 = **20%** (measured 18.2% with 100 tokens).
- **Extra database load**: 20k reads a second × 79.6% ≈ 15.9k reads a second with modulo; × 18.2% ≈ 3.6k with the ring, until the moved keys are cached again.
- **Lookup cost**: binary search over 400 tokens ≈ 9 comparisons, in memory.

## What it costs and where it stops

- **Still not perfectly even**: shares vary (here 20.9% to 28.4%). More tokens per node narrow it.
- **Hot keys aren't fixed**: one key read a million times a second still lands on one node. Replicate or cache that key separately.
- **Moved keys are still misses**: consistent hashing makes the damage small, not zero. Add nodes at quiet times, or warm them first.
- **Everyone must agree on the node list**: a membership service, and care during changes.
- **For stored data, moving keys means copying data**: the ring decides *what* moves, not *how* to move it safely.

## How to choose

- **A fixed number of servers that never changes?** `hash % N` is simplest and perfectly even.
- **A cache or store whose servers come and go?** A consistent-hash ring with many virtual nodes (100 or more per server is common).
- **Using Redis Cluster?** It already uses hash slots; you don't build a ring yourself.
- **Need the fewest moves and perfect balance, with servers only added or removed at the end?** **Jump consistent hash** (Google, 2014): no ring, tiny memory, but you can't remove a server from the middle.
- **Want to pick the best of several servers per key?** **Rendezvous hashing** (highest random weight): score every server for the key, take the highest.

## ⚠️ Critical Mistakes

- **Using `hash % N` for a cache that will grow.** One new server empties most of the cache and floods the database.
- **One token per server.** Shares come down to luck: in the measurement, one node held 45.7% and another 3.3%.
- **Routers with different node lists.** The same key goes to different nodes; you get misses and stale copies.
- **A weak or slow hash.** Similar keys (`user:1`, `user:2`) must spread out; use a well-mixed hash such as murmur3 or xxHash, not a simple sum of characters.
- **Expecting it to fix a hot key.** It spreads many keys, not the traffic of one key.

## Interview Q&As

**Q: Why not just use `hash(key) % N`?**

A: Because changing N changes almost every key's server. Going from 4 to 5 servers moves about 80% of keys; in a cache, each is a miss that hits the database at once. Consistent hashing moves only about 1/(N+1) of keys.

**Q: How does consistent hashing work?**

A: Hash servers and keys onto the same ring of values. A key belongs to the first server clockwise from it. Adding a server only takes over keys between it and its predecessor; removing one only moves its own keys to the next server.

**Q: What are virtual nodes, and why use them?**

A: Each physical server is placed on the ring many times. That evens out the shares (one token per server gave 3.3% to 45.7% in the measurement; 100 tokens gave 20.9% to 28.4%), spreads a failed server's keys over many neighbours, and lets bigger servers take more keys.

**Q: How does Redis Cluster decide where a key lives?**

A: It hashes the key into one of 16,384 fixed hash slots with CRC16, and each node owns a range of slots. Adding a node moves some slots to it. It's the same goal as consistent hashing, with a fixed slot table instead of a ring.

## Related topics

- [Distributed Cache](/?topic=distributed-cache&read): the cache cluster this decides placement for.
- [Database Sharding](/?topic=database-sharding&read): splitting data across databases, including by hash.
- [Key-Value Store](/?topic=key-value-store&read): a Dynamo-style store built on a ring with replicas.
- [Redis Basics](/?topic=redis-basics&read): Redis, and the cluster's hash slots.

## Sources

- Karger et al.: [Consistent Hashing and Random Trees](https://dl.acm.org/doi/10.1145/258533.258660) (STOC 1997)
- DeCandia et al. (Amazon): [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) (SOSP 2007)
- Redis: [Scale with Redis Cluster (hash slots)](https://redis.io/docs/latest/operate/oss_and_stack/management/scaling/)
- Lamping and Veach (Google): [A Fast, Minimal Memory, Consistent Hash Algorithm](https://arxiv.org/abs/1406.2294) (jump consistent hash, 2014)

## Why This Matters

Consistent hashing comes up whenever an interview design has more than one cache or database server: "what happens when you add a node?" is the question that separates a design that scales from one that falls over. Knowing why modulo fails, how the ring limits the damage to about 1/(N+1) of keys, and why virtual nodes are needed, lets you answer it with numbers.
