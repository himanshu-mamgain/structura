# Service Discovery: How Services Find Each Other

> 💡 **TL;DR**: In the cloud, a service runs as many copies called **instances**, and they start, stop and move all day, so their addresses keep changing. **Service discovery** is the system that lets a caller ask for "payments" by name and get the address of an instance that is alive right now. Each instance writes itself into a **service registry** (a database of who runs where) and keeps a **lease** (a promise to renew) alive with **heartbeats** (small "I'm here" messages). Without it, you would hard-code addresses and edit config files on every deploy. The price is **staleness**: for a short time, the list can show an instance that is already dead.

## What service discovery is, and the problem it solves

A shop has a Checkout Service that must call a Payments Service. On day one, Payments runs on one server at `10.0.3.21`, and Checkout has that address in a config file. That works.

Then things change:

- Payments grows from 1 copy to 3, and later to 30 at sale time. Each copy is an **instance** (one running copy of a service).
- One instance crashes at night, and the platform starts a new one on a new address.
- A deploy replaces all three instances with new ones, so all three addresses change.

A config file cannot keep up. You would edit and redeploy Checkout every time Payments changed. With 200 services, that is a full-time job, and every mistake becomes an outage.

**Service discovery** solves this with one rule: callers use a **name** ("payments"), and a lookup turns the name into a list of live addresses. The lookup is the part that has to stay true.

## At a glance

| | Client-side discovery | Server-side discovery | DNS-based discovery |
|---|---|---|---|
| Who picks the instance | The caller, from a list it holds | A load balancer or proxy in the middle | The caller, from a DNS (domain name system) answer |
| How fresh the list is | A second or so, with a watch (a push stream) | Seconds; the load balancer keeps its own list | Up to the record's TTL (time to live: how long an answer may be reused) |
| Extra network hop | None | One | None |
| Needs a library in each caller | Yes | No | No |
| Example | Netflix Eureka with a client library | A Kubernetes Service, or an AWS load balancer | Consul's DNS interface, Kubernetes CoreDNS |
| Main risk | Every language needs a good client | The middle part must stay up | Stale answers cached for the TTL |

## The pieces

1. **Registration.** When an instance starts, it sends the registry its service name, address, port and a few labels (zone, version). The registry stores this as an entry with a **lease**: for example, "valid for 30 seconds".
2. **Heartbeats.** The instance renews the lease before it ends. A common rule is one heartbeat every third of the lease, so three tries fit in one lease and one lost packet removes nobody. Lease 30 s ÷ 3 = a heartbeat every 10 s.
3. **Expiry.** If the lease runs out, a **sweeper** (a timer that scans for old entries) deletes the instance. This is how a crashed instance, which cannot say goodbye, leaves the list.
4. **Health checks.** A heartbeat only proves the process is running. A **health check** (also called a probe) is a call from someone else to a path such as `/health` that proves the instance really works. A hung instance can keep heart-beating while every request times out, so you need both.
5. **Lookup.** The caller asks for "payments" and gets the live instances. Callers cache the list and refresh it with a **watch** (a long-lived connection on which the registry pushes changes), so a lookup is a memory read.
6. **Deregistration.** On a planned stop, the instance deletes its own entry first, then keeps serving for a few seconds to finish calls on the way. This is called **draining**.

## How a registry works underneath

The registry is a small database with leases and a change log. Its data fits in memory: 2k instances × about 500 bytes = 1 MB.

| Part | What it holds | Why |
|---|---|---|
| `services` | Name, lease length, health path | One row per service |
| `instances` | Id, address, port, zone, version, status, lease expiry | The live list; a lookup reads it |
| `health_checks` | Instance, time, ok, failures in a row | Decides "unhealthy" after N misses |
| `registry_events` | A growing revision number and each change | A watcher that disconnects resumes from its last revision and loses nothing |

The registry itself must not be a single point of failure, so it runs on 3 or 5 nodes that agree with the **Raft** protocol (a way for a group of nodes to elect a leader and keep one copy of the data; see [Leader Election](/?topic=leader-election&read)). etcd and Consul work this way. ZooKeeper uses a similar protocol, and its entries are **ephemeral nodes** (entries that vanish when the owner's session ends), which gives the same effect as a lease.

## One example, end to end: a crash, with numbers

Take 3 Payments instances, a 30 s lease, a heartbeat every 10 s, and Checkout sending 1k calls a second, shared evenly. Payments 2 crashes just after a heartbeat, which is the worst case.

| Time | What happens | What Checkout sees |
|---|---|---|
| t = 0 s | Payments 2 is killed (it ran out of memory). The last heartbeat was a moment ago. | The registry still lists 3 instances |
| t = 0 to 30 s | No heartbeats arrive; the lease has 30 s left. | 1k ÷ 3 ≈ 333 calls a second go to a dead address and fail |
| t = 30 s | The lease runs out; the sweeper deletes the entry. | Still 3 instances in the caller's copy |
| t = 31 s | The watch pushes the delete; the Resolver Cache (the caller's copy) drops Payments 2. | 2 instances; calls succeed again |

The **bad window** is the time to detect the failure plus the time for the news to reach callers: 30 s + 1 s = 31 s. Failed calls ≈ 1k calls/s × 31 s ÷ 3 instances = 10,333, about 10.3k.

Now change one thing at a time (the simulator on this page does this):

| Change | Detect | Spread | Bad window | Failed calls (1k/s) |
|---|---|---|---|---|
| The example above | 30 s | 1 s | 31 s | about 10.3k |
| Add health probes (every 5 s, 2 misses = 10 s) | 10 s | 1 s | 11 s | about 3.7k |
| Use DNS with a 30 s TTL instead of a watch | 30 s | 30 s | 60 s | 20k |
| DNS and probes | 10 s | 30 s | 40 s | about 13.3k |
| Retry once on another instance | any | any | same | about 0 errors; each retry adds one timeout (say 500 ms) |

Graceful stop is the best case: the instance deregisters, drains for 5 s, then exits. With a watch, callers hear in 1 s, which is less than 5 s, so 0 calls fail. With a 30 s DNS TTL, callers keep the old answer for up to 30 s, so (30 − 5) s × 1k ÷ 3 ≈ 8.3k calls fail even though you did everything politely.

## Client-side, server-side, and DNS

**Client-side discovery** puts the logic in the caller. The caller keeps the list, picks an instance (round robin, or the least loaded), and can skip a bad one at once. There is no extra hop. The cost is a client library in every language you use. Eureka with Spring Cloud is the classic case.

**Server-side discovery** moves the logic into a middle part. The caller sends to one fixed address, and a load balancer or proxy looks up the list and picks. Callers stay simple. The cost is one more hop and one more thing that must stay up. A Kubernetes Service works like this: a stable virtual address in front of changing pods (a pod is one running copy of a container group).

**DNS-based discovery** puts the list in DNS records. It is attractive because every program already speaks DNS. But a DNS answer is cached by the operating system and often by the program's own runtime (a Java process, for example, caches positive answers for 30 s by default when no security manager is set). A new instance appears within a TTL; a dead one lingers for a TTL. Shorter TTLs cut staleness but multiply lookups: 2k callers × one lookup every 30 s = 67 lookups a second, and every 5 s means 400 a second.

## Real code: a registry with leases and a watch

The first block is an in-memory registry. `register` stores an entry with a lease, `heartbeat` pushes the lease forward, and `sweep` (run once a second) deletes entries whose lease ended. Each change is sent to the watchers with a revision number. `leaseMs` is 30,000 for a 30 s lease.

```js
class Registry {
  instances = new Map() // id -> { service, host, port, leaseMs, expiresAt }
  watchers = new Set()
  revision = 0

  register(id, service, host, port, leaseMs) {
    this.instances.set(id, { service, host, port, leaseMs, expiresAt: Date.now() + leaseMs })
    this.emit('PUT', id, service)
  }

  heartbeat(id) {
    const i = this.instances.get(id)
    if (!i) return false // expired already: the instance must register again
    i.expiresAt = Date.now() + i.leaseMs
    return true
  }

  deregister(id) {
    const i = this.instances.get(id)
    if (this.instances.delete(id)) this.emit('DELETE', id, i.service)
  }

  sweep() {
    for (const [id, i] of this.instances) if (i.expiresAt <= Date.now()) this.deregister(id)
  }

  emit(type, id, service) {
    this.revision += 1
    for (const w of this.watchers) w({ revision: this.revision, type, id, service })
  }
}
```

Note that `heartbeat` returns `false` for an unknown id. That is on purpose: if a network partition made the lease expire, the instance learns it was removed and registers again, instead of heart-beating into the void.

The caller side keeps a local copy of the list, picks in turn, puts a failing instance aside for 10 s, and retries once on another one. The `500` is a 500 ms timeout per call, so a retry costs at most 0.5 s extra.

```js
async call(path, retries = 1) {
  const i = this.pick() // round robin over instances that are not banned
  try {
    return await fetch(`http://${i.host}:${i.port}${path}`, { signal: AbortSignal.timeout(500) })
  } catch (err) {
    this.banned.set(i.id, Date.now() + 10_000) // skip this instance for 10 s
    if (retries > 0) return this.call(path, retries - 1)
    throw err
  }
}
```

## What it costs, and where it stops

| Question | Answer |
|---|---|
| Heartbeat load | 2k instances ÷ 10 s = 200 writes a second. Eureka's defaults (30 s heartbeat, 90 s lease) cut this to about 67 a second, but a dead instance then stays for up to 90 s |
| Lookup load | Zero if callers cache. Without a cache, 50k calls a second would each hit the registry |
| Change fan-out | 2k instances restarting once a day = 4k changes (one removal and one add each). Each goes to 2k watchers: 4k × 2k = 8 million messages a day, about 93 a second |
| What a lease cannot see | An instance that runs but does not work. Add health probes |
| What a watch cannot do | Reach a caller that is partitioned from the registry. That caller keeps its last list |

Where it stops: a registry tells you who is there, not who is good. It does not balance load by itself, does not retry, and does not protect a failing service. Pair it with timeouts, retries and a [circuit breaker](/?topic=circuit-breaker&read).

## How to choose

| If you… | Use |
|---|---|
| Run on Kubernetes | The built-in Service, EndpointSlices and readiness probes. Do not add a second registry |
| Run on a cloud with load balancers (for example AWS) | Server-side: a load balancer in front of each service. See [Load Balancer](/?topic=load-balancer&read) |
| Run a mix of virtual machines (VMs), containers and several data centres | A registry such as Consul or etcd, with health checks and DNS or an API |
| Have one language and want no extra hop | Client-side with a library (Eureka and Spring Cloud) |
| Have a handful of stable services | A DNS name per service and a load balancer; do not build a registry |
| Need every caller to see the same list at the same instant | Do not rely on discovery; use one load balancer and accept its hop |

Choose **availability over consistency** for the registry. During a partition, an old list (some dead entries) is better than no list. In CAP terms (consistency, availability and partition tolerance: a partitioned system can keep only one of the first two), discovery wants AP (stays available and tolerates partitions). Eureka is built this way; ZooKeeper-based registries lean the other way (they are CP (consistent, partition tolerant)).

## ⚠️ Critical Mistakes

1. **A lease that is too long.** A 90 s lease means a dead instance stays in the list for 90 s. At 1k calls a second over 3 instances, that is 30k failed calls. Pair a longer lease with probes.
2. **A lease that is too short.** A 3 s lease with a slow network or a long garbage-collection pause (a stop in a program while it cleans memory) removes healthy instances, which then re-register in a loop.
3. **Heartbeat only, no probe.** A hung instance keeps its lease for ever and takes one call in three with it.
4. **Skipping deregistration on deploy.** Every deploy then creates a bad window of a full lease. Deregister on `SIGTERM` (the "please stop" signal), then drain.
5. **Caller does not cache.** Every call hits the registry, which becomes the busiest and most critical service you run.
6. **No fallback when the registry is down.** Callers should keep their last list. A registry outage should block only new instances from being seen.
7. **Trusting a DNS TTL you did not set.** Operating systems, language runtimes and proxies may cache for longer than the record says.
8. **A mass restart.** After a registry restart, thousands of instances register at once. Add random jitter to the first heartbeat.
9. **Expiring everything in a partition.** If a caller or the registry loses part of the network, healthy instances look dead. Eureka's self-preservation mode stops expiry when too many renewals fail at once, because mass death is more likely a network fault.

## Interview Q&As

These are questions candidates have reported for this topic. I could not open the report pages from this environment, so no company is named for them; the link goes to the page that lists them.

**Q: Propose a high-level design for a service discovery system that can handle millions of requests in a dynamic environment** ([Prepfully](https://prepfully.com/answers/service-discovery))

A: Say the problem first: instances change all the time, so callers look up by name. Then give the parts: a registry with leases, heartbeats and a sweeper; health probes; a replicated store (3 or 5 nodes with Raft); watches to push changes. Then the scale trick: "millions of requests" never reach the registry, because every caller caches the list. The registry sees only heartbeats (2k instances ÷ 10 s = 200 writes a second) and changes (about 93 messages a second). Finish with failure: callers keep the last list, retry on another instance, and a graceful stop deregisters first.

**Q: Design a discovery mechanism that supports both client-side and server-side lookup** ([Prepfully](https://prepfully.com/answers/service-discovery))

A: One registry, two front ends. The registry holds the truth. A client library reads it (with a watch) for callers that want to choose. A proxy or load balancer also reads it and exposes one fixed address for callers that do not want a library, such as scripts or other teams' services. Both read the same data, so health decisions are made once.

**Q: What are the key considerations when designing a highly available and consistent service registry?** ([Prepfully](https://prepfully.com/answers/service-discovery))

A: Run 3 or 5 nodes with Raft, so it survives 1 or 2 failures (a cluster of 2f + 1 nodes survives f). Then say why you do not want strong consistency on reads: callers read from a local cache, so they get the last known list during a partition (AP behaviour). Writes (register, expire) go through the leader. Add jitter against thundering herds, a revision number for resuming watches, and self-preservation against mass expiry.

**Q: How does the registry know an instance has died, and what if it only hangs?**

A: A crash is found by a missed lease: no heartbeat for 30 s means delete. A hang is found only by a probe, because the heartbeat thread may keep running. Say the numbers: probes every 5 s with 2 misses = 10 s. Say this in the interview: "the lease proves the process runs, the probe proves it works".

**Q: Why not just use DNS?**

A: DNS works well for stable names and is supported everywhere. The problem is caching: the TTL, plus the operating system, the runtime and proxies, decide how long a caller keeps a dead address. With a 30 s TTL, a crash costs 60 s of bad window (30 s detect + 30 s TTL), against 31 s with a watch. A 1 s TTL helps but raises the lookup rate 30 times. DNS is fine when callers retry and the TTL is short; use it for coarse discovery.

**Q: What happens to callers when the registry is down?**

A: Nothing, for a while. Callers hold a cached list. Calls continue to the last known instances. New instances are not seen and dead ones are not removed until it returns, so retries and an ejection list on the caller matter more.

**Q: How do you deploy without dropping calls?**

A: Deregister first, then drain. On `SIGTERM`, the instance deletes its entry, keeps serving for longer than the time the change needs to reach callers (5 s drain > 1 s watch push), then exits. With DNS and a 30 s TTL, the drain would need to be 30 s or more.

**Q: Should discovery be CP or AP?**

A: AP. A stale list is better than no list, because callers can retry. A CP registry that rejects reads during a partition turns a network fault into a total outage. Use CP stores (etcd, ZooKeeper) underneath for the registry's own writes, but keep reads cached and available at the edge.

## Related topics

- [Load Balancer](/?topic=load-balancer&read): the middle part of server-side discovery, and its health checks.
- [Leader Election (Raft)](/?topic=leader-election&read): how the registry's own nodes agree on one copy of the data.
- [Circuit Breaker](/?topic=circuit-breaker&read): what callers do when an instance in the list keeps failing.
- [API Gateway](/?topic=api-gateway&read): a gateway looks up its upstream services through discovery.
- [Global Load Balancing](/?topic=global-load-balancing&read): DNS-based routing across regions.
- [Metrics & Monitoring](/?topic=metrics-monitoring&read): alert on the number of instances per service.

## Sources

- Chris Richardson, microservices.io: [Client-side discovery](https://microservices.io/patterns/client-side-discovery.html), [Server-side discovery](https://microservices.io/patterns/server-side-discovery.html) and [Service registry](https://microservices.io/patterns/service-registry.html)
- Netflix Eureka wiki: [Eureka at a glance](https://github.com/Netflix/eureka/wiki/Eureka-at-a-glance) (heartbeats, lease expiry and self-preservation; defaults are a 30 s renewal and a 90 s expiry)
- HashiCorp: [Consul architecture](https://developer.hashicorp.com/consul/docs/architecture) (agents, health checks, DNS interface)
- etcd: [Lease API](https://etcd.io/docs/v3.5/learning/api/#lease-api)
- Kubernetes documentation: [Service](https://kubernetes.io/docs/concepts/services-networking/service/) and [Configure liveness, readiness and startup probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)
- Prepfully: [Service discovery questions](https://prepfully.com/answers/service-discovery)

## Why This Matters

Every microservice design in an interview has arrows between services, and a sharp interviewer asks "how does Checkout know where Payments is?" A weak answer is "a load balancer" or "DNS". A strong answer names the registry, the lease and heartbeat, the difference between a heartbeat and a probe, and the bad window, and then does the arithmetic: detection plus spread, times the call rate, shared across instances. It also shows that you know what to do on the bad day: cached lists, retries on another instance, deregister-then-drain, and an AP registry that never turns a small fault into a full outage.
