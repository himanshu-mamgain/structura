import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, json, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Service discovery: how Checkout finds a live "payments" instance when instances come and go.
// The simulator computes how long a dead instance stays in the list (the detection time plus the
// time the news takes to reach callers) and how many calls fail in that window.

const N = 3 // payments instances
const LEASE_S = 30 // an instance is dropped after 30 s without a heartbeat
const BEAT_S = LEASE_S / 3 // heartbeat every 10 s: three tries per lease
const PROBE_S = 5 // health prober interval
const PROBE_FAILS = 2 // consecutive failed probes before "unhealthy"
const PUSH_S = 1 // a watch pushes the change to callers in about 1 s
const DNS_TTL_S = 30 // DNS record TTL, and so how long a caller may keep an old answer
const DRAIN_S = 5 // a graceful instance keeps serving this long after it deregisters

// Counts like 10,333 are estimates, so show them rounded: about 10.3k.
const about = (n: number) => (n >= 1000 ? `${Number((n / 1000).toFixed(1))}k` : String(n))
const calls = (rps: number, seconds: number) => Math.round((rps * seconds) / N)

const simulator: Simulator = {
  fields: [
    { id: 'style', label: 'How callers find instances', options: ['Client-side registry (watch)', 'DNS records (30 s TTL)'] },
    { id: 'event', label: 'What happens to Payments 2', options: ['It crashes', 'It shuts down gracefully', 'It hangs (heartbeats continue)'] },
    { id: 'detect', label: 'How a dead instance is found', options: ['Heartbeat lease only (30 s)', 'Lease + health probes (5 s × 2)'] },
    { id: 'load', label: 'Traffic', options: ['1k calls/s', '100 calls/s'] },
  ],
  defaults: {
    style: 'Client-side registry (watch)',
    event: 'It crashes',
    detect: 'Heartbeat lease only (30 s)',
    load: '1k calls/s',
  },
  run({ style, event, detect, load }) {
    const client = style.startsWith('Client')
    const probes = detect.includes('probes')
    const rps = load.startsWith('1k') ? 1000 : 100
    const crash = event.startsWith('It crashes')
    const graceful = event.startsWith('It shuts')
    const probeS = PROBE_S * PROBE_FAILS
    const spread = client ? PUSH_S : DNS_TTL_S
    const view = client ? 'Resolver Cache' : 'DNS Record'

    const steps: Trace['steps'] = [
      {
        text: `Three Payments instances start. Each one registers with the Service Registry: its service name, address, and a lease of ${LEASE_S} s. A lease is a promise to renew; if it is not renewed in time, the entry is deleted.`,
        nodes: ['Payments 1', 'Payments 2', 'Payments 3', 'Service Registry'],
        data: `PUT /v1/services/payments/instances/i-7f3a\n${json({ host: '10.0.3.21', port: 8443, zone: 'ap-south-1a', version: '2.14.0', leaseSeconds: LEASE_S })}`,
      },
      {
        text: `Each instance sends a heartbeat every ${BEAT_S} s, which is ${LEASE_S} ÷ 3: three tries fit in one lease, so one lost packet does not remove a healthy instance. Each heartbeat pushes the lease expiry forward by ${LEASE_S} s.`,
        nodes: ['Payments 1', 'Payments 2', 'Payments 3', 'Service Registry'],
        data: `t=0 s    renew → expires at t=${LEASE_S} s\nt=${BEAT_S} s   renew → expires at t=${BEAT_S + LEASE_S} s\n${N} instances ÷ ${BEAT_S} s = ${(N / BEAT_S).toFixed(1)} renewals per second`,
      },
    ]

    if (client) {
      steps.push({
        text: `Checkout Service needs a Payments instance. Its Resolver Cache holds the list in memory, kept fresh by a watch (a long-lived stream) to the Service Registry. The lookup costs no network call, and the resolver picks the next instance in turn.`,
        nodes: ['Checkout Service', 'Resolver Cache', 'Service Registry'],
        data: `resolve("payments") → [\n  10.0.3.21:8443, 10.0.4.17:8443, 10.0.5.9:8443\n]  (revision 912)\nround-robin picks 10.0.4.17:8443`,
      })
    } else {
      steps.push({
        text: `The Service Registry publishes its healthy instances as DNS records with a ${DNS_TTL_S} s TTL (time to live: how long a caller may reuse an answer). Checkout Service resolves the name and keeps the answer until the TTL ends, so it can only learn of a change when the TTL runs out.`,
        nodes: ['Checkout Service', 'DNS Record', 'Service Registry'],
        data: `payments.internal. ${DNS_TTL_S} IN A 10.0.3.21\npayments.internal. ${DNS_TTL_S} IN A 10.0.4.17\npayments.internal. ${DNS_TTL_S} IN A 10.0.5.9`,
      })
    }

    steps.push({
      text: `Calls now spread over the ${N} instances, about ${shortNumber(Math.round(rps / N))} calls a second each at ${shortNumber(rps)} calls a second in total. The Health Checker also probes each instance's /health path every ${PROBE_S} s.`,
      nodes: ['Checkout Service', 'Payments 1', 'Payments 2', 'Payments 3', 'Health Checker'],
      data: `${shortNumber(rps)} calls/s ÷ ${N} instances ≈ ${Math.round(rps / N)} calls/s each\nGET /health → 200 OK (every ${PROBE_S} s)`,
    })

    // The event.
    let window = 0
    if (graceful) {
      steps.push({
        text: `Payments 2 is being replaced in a deploy. On SIGTERM it first deregisters itself, then keeps serving for ${DRAIN_S} s so calls already on the way can finish. The registry removes it at once, with no wait for a lease.`,
        nodes: ['Payments 2', 'Service Registry'],
        data: `DELETE /v1/services/payments/instances/i-9c1e\nregistry: 2 instances left\nPayments 2: draining for ${DRAIN_S} s, then exits`,
      })
      window = spread
      steps.push({
        text: client
          ? `The registry pushes the change to the Resolver Cache in about ${PUSH_S} s, which is shorter than the ${DRAIN_S} s drain. Every caller stops choosing Payments 2 before it exits.`
          : `The old DNS answer can live for ${DNS_TTL_S} s in a caller, longer than the ${DRAIN_S} s drain. Callers holding it keep sending calls to Payments 2 after it has exited.`,
        nodes: [view, 'Checkout Service'],
        data: client
          ? `watch event: DELETE i-9c1e (revision 913)\nstale window ${PUSH_S} s < drain ${DRAIN_S} s`
          : `stale window up to ${DNS_TTL_S} s > drain ${DRAIN_S} s\n${DNS_TTL_S - DRAIN_S} s of calls land on a dead address`,
      })
    } else if (crash) {
      steps.push({
        text: `Payments 2 crashes just after sending a heartbeat. The registry still lists it as healthy, so Checkout Service keeps choosing it for one call in three. Those calls fail.`,
        nodes: ['Payments 2', 'Checkout Service'],
        data: `t=0 s   Payments 2 killed (OOM)\n${Math.round(rps / N)} calls/s still go to 10.0.4.17:8443 → connection refused`,
      })
    } else {
      steps.push({
        text: `Payments 2 hangs: its heartbeat thread still runs, but the request threads are stuck. The registry sees a steady heartbeat and keeps the instance, while one call in three times out.`,
        nodes: ['Payments 2', 'Service Registry', 'Checkout Service'],
        data: `heartbeat: PUT .../i-9c1e ✓ every ${BEAT_S} s\nGET /health → no answer (timeout)\n${Math.round(rps / N)} calls/s still go to 10.0.4.17:8443 → timeout`,
      })
    }

    let detectS = 0
    let never = false
    if (!graceful) {
      if (probes) {
        detectS = probeS
        steps.push({
          text: `The Health Checker probes Payments 2 every ${PROBE_S} s. After ${PROBE_FAILS} failed probes in a row, it marks the instance unhealthy and tells the Service Registry to remove it. That takes ${PROBE_FAILS} × ${PROBE_S} = ${probeS} s${crash ? `, faster than waiting for the ${LEASE_S} s lease` : ''}.`,
          nodes: ['Health Checker', 'Payments 2', 'Service Registry'],
          data: `t=${PROBE_S} s   probe → timeout (1 of ${PROBE_FAILS})\nt=${probeS} s  probe → timeout (2 of ${PROBE_FAILS}) → unhealthy\nregistry: remove i-9c1e`,
        })
      } else if (crash) {
        detectS = LEASE_S
        steps.push({
          text: `Nothing renews the lease. When ${LEASE_S} s have passed since the last heartbeat, the registry's sweeper deletes the entry. Until then the instance stays in the list.`,
          nodes: ['Service Registry', 'Payments 2'],
          data: `t=${LEASE_S} s   lease expired → sweeper deletes i-9c1e\ndetection time = lease = ${LEASE_S} s`,
        })
      } else {
        never = true
        steps.push({
          text: `There are no health probes, and the heartbeat keeps the lease alive, so the registry never removes Payments 2. A lease only proves the process is running, not that it works. This lasts until a person restarts the instance.`,
          nodes: ['Service Registry', 'Payments 2'],
          data: `lease renewed every ${BEAT_S} s → never expires\nfailing calls: ${Math.round(rps / N)}/s, and counting`,
        })
      }
      if (!never) {
        window = detectS + spread
        steps.push({
          text: client
            ? `The registry deletes the entry and pushes the change. About ${PUSH_S} s later the Resolver Cache drops Payments 2, so no more calls go there. The bad window is ${detectS} + ${PUSH_S} = ${window} s.`
            : `The registry deletes the entry and updates DNS. But callers may keep the old answer for up to ${DNS_TTL_S} s, so the bad window is ${detectS} + ${DNS_TTL_S} = ${window} s.`,
          nodes: ['Service Registry', view, 'Checkout Service'],
          data: client
            ? `watch event: DELETE i-9c1e (revision 913)\nresolver list: 2 instances`
            : `payments.internal. ${DNS_TTL_S} IN A 10.0.3.21\npayments.internal. ${DNS_TTL_S} IN A 10.0.5.9\nold answers expire within ${DNS_TTL_S} s`,
        })
      }
    }

    const failed = never ? 0 : graceful ? calls(rps, Math.max(0, window - DRAIN_S)) : calls(rps, window)
    const outcome = never
      ? `No end: ${shortNumber(Math.round(rps / N))} calls a second keep failing, and the loss is about ${about(Math.round((rps / N) * 60))} calls a minute, until someone restarts Payments 2.`
      : failed === 0
        ? 'No call failed.'
        : `About ${about(failed)} calls failed (${shortNumber(rps)} calls/s × ${graceful ? `(${window} − ${DRAIN_S})` : window} s ÷ ${N} instances).`
    steps.push({
      text: `${outcome} ${client ? 'A watch is quick, and probes make the detection step shorter.' : 'A DNS TTL puts a floor under the stale window; a shorter TTL cuts it but multiplies the lookups.'} Callers can hide the rest with a timeout and one retry on another instance.`,
      nodes: ['Checkout Service', 'Payments 1', 'Payments 3'],
      data: never
        ? `healthy: Payments 1, Payments 3 · broken but listed: Payments 2`
        : `stale window = ${graceful ? `${window} s` : `${detectS} s detect + ${spread} s spread = ${window} s`}\nfailed calls ≈ ${about(failed)}\nretry on another instance → +1 timeout (say 500 ms) instead of an error`,
    })

    return {
      input: `${client ? 'client-side registry' : 'DNS'}, ${graceful ? 'graceful stop' : crash ? 'crash' : 'hang'}, ${probes ? 'lease + probes' : 'lease only'}, ${shortNumber(rps)} calls/s → ${never ? 'never removed' : `${about(failed)} failed calls`}`,
      steps,
    }
  },
}

export const serviceDiscovery: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'service-discovery',
  title: 'Service Discovery',
  blurb: 'How a service finds a live instance of another service: registry, heartbeats, health checks and DNS',
  guides: [
    'primer-domain-name-system',
    'primer-load-balancer',
    'primer-availability-patterns',
    'primer-reverse-proxy-web-server',
    'scale-zookeeper-at-twitter',
    'scale-chubby-lock-service-for-loosely-coupled-distributed-systems-at-google',
    'primer-availability-vs-consistency',
  ],
  takeaways: [
    'Instances come and go all the time, so callers look up addresses by service name instead of hard-coding them.',
    'A service registry stores the live instances; instances renew a lease with heartbeats, and a missed lease removes them.',
    'Client-side discovery has the caller pick an instance; server-side discovery hides this behind a load balancer or proxy.',
    'Staleness is the cost: bad window = detection time + the time the change takes to reach callers.',
    'A heartbeat proves the process runs; a health probe proves it works. Use both, and deregister on a graceful stop.',
    'Callers should cache the list, keep using it when the registry is down, and retry on another instance.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'registry', label: 'Registry cluster' },
      { id: 'payments', label: 'Payments service (3 instances)' },
    ],
    nodes: [
      { id: 'checkout', label: 'Checkout Service', shape: 'ellipse', color: 'blue', group: null },
      { id: 'resolver', label: 'Resolver Cache', shape: 'rectangle', color: 'red', group: null },
      { id: 'dns', label: 'DNS Record', shape: 'cloud', color: 'blue', group: null },
      { id: 'registry', label: 'Service Registry', shape: 'rectangle', color: 'violet', group: 'registry' },
      { id: 'store', label: 'Registry Store', shape: 'rectangle', color: 'green', group: 'registry' },
      { id: 'health', label: 'Health Checker', shape: 'diamond', color: 'orange', group: 'registry' },
      { id: 'p1', label: 'Payments 1', shape: 'rectangle', color: 'violet', group: 'payments' },
      { id: 'p2', label: 'Payments 2', shape: 'rectangle', color: 'violet', group: 'payments' },
      { id: 'p3', label: 'Payments 3', shape: 'rectangle', color: 'violet', group: 'payments' },
    ],
    edges: [
      { from: 'checkout', to: 'resolver', label: 'resolve "payments"', dashed: false },
      { from: 'resolver', to: 'registry', label: 'watch for changes', dashed: true },
      { from: 'registry', to: 'store', label: 'replicate (Raft)', dashed: false },
      { from: 'p1', to: 'registry', label: 'register + heartbeat', dashed: false },
      { from: 'p2', to: 'registry', label: 'register + heartbeat', dashed: false },
      { from: 'p3', to: 'registry', label: 'register + heartbeat', dashed: false },
      { from: 'health', to: 'p1', label: 'probe /health', dashed: true },
      { from: 'health', to: 'p2', label: 'probe /health', dashed: true },
      { from: 'health', to: 'p3', label: 'probe /health', dashed: true },
      { from: 'health', to: 'registry', label: 'mark unhealthy', dashed: true },
      { from: 'registry', to: 'dns', label: 'publish A records', dashed: true },
      { from: 'checkout', to: 'dns', label: 'or: resolve by DNS', dashed: true },
      { from: 'resolver', to: 'p1', label: 'call a chosen instance', dashed: false },
      { from: 'resolver', to: 'p2', label: 'call a chosen instance', dashed: false },
      { from: 'resolver', to: 'p3', label: 'call a chosen instance', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'services',
        name: 'services',
        columns: [
          { name: 'name', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'lease_seconds', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'health_path', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'instances',
        name: 'instances',
        columns: [
          { name: 'instance_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'service_name', type: 'text', pk: false, fk: 'services.name', nullable: false, unique: false },
          { name: 'host', type: 'inet', pk: false, fk: null, nullable: false, unique: false },
          { name: 'port', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'zone', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'version', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'lease_expires_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(service_name, status) — the lookup', '(lease_expires_at) — the sweeper scans the oldest first'],
      },
      {
        id: 'health_checks',
        name: 'health_checks',
        columns: [
          { name: 'instance_id', type: 'text', pk: true, fk: 'instances.instance_id', nullable: false, unique: false },
          { name: 'checked_at', type: 'timestamptz', pk: true, fk: null, nullable: false, unique: false },
          { name: 'ok', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
          { name: 'consecutive_failures', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'registry_events',
        name: 'registry_events',
        columns: [
          { name: 'revision', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'service_name', type: 'text', pk: false, fk: 'services.name', nullable: false, unique: false },
          { name: 'instance_id', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'change', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(service_name, revision) — a watcher resumes from its last revision'],
      },
    ],
    relations: [
      { from: 'services', to: 'instances', kind: 'one-to-many', label: 'has' },
      { from: 'instances', to: 'health_checks', kind: 'one-to-many', label: 'is probed' },
      { from: 'services', to: 'registry_events', kind: 'one-to-many', label: 'logs changes' },
    ],
  },
  explanation: {
    title: 'Service Discovery',
    summary:
      'In a system with many services, instances start, stop and move all the time, so their addresses keep changing. Service discovery lets a caller ask for "payments" by name and get the address of an instance that is alive right now. A registry keeps the list; heartbeats and health checks keep it true.',
    sections: [
      {
        heading: 'Overview',
        body: 'Without service discovery, Checkout would have the Payments address written in a config file. That works until Payments scales from 3 instances to 30, or one dies, or a deploy replaces all of them with new addresses. In the cloud, an instance may live for only minutes.\n\nSo each instance registers itself in a service registry (a database of who is running where). Callers look up the service by name. Two designs exist. In client-side discovery, the caller reads the list and picks an instance itself (Netflix Eureka works this way). In server-side discovery, the caller sends to a fixed address (a load balancer, a proxy, or a Kubernetes Service) and that component picks.\n\nThe hard part is keeping the list true. A registry that shows a dead instance sends calls to nothing. The bad window is the time to detect the failure plus the time for callers to hear about it.',
      },
      {
        heading: 'Requirements',
        body: '- Lookup by name returns only instances that are alive.\n- New instances become visible in seconds; dead ones disappear in seconds.\n- Lookups are fast and do not depend on the registry being up at that moment.\n- The registry has no single point of failure.\n- Graceful stops lose no calls.\n- Works for hundreds of services and thousands of instances.',
      },
      {
        heading: 'Capacity estimates',
        body: 'An example with 200 services and 2k instances in total, each with a 30 s lease and a heartbeat every 10 s.\n- Heartbeat writes: 2k ÷ 10 s = 200 a second. Small, but it is the registry\'s steady load. With a 90 s lease and a 30 s heartbeat (the Eureka defaults) it falls to about 67 a second.\n- Lookups: if every one of 50k calls a second asked the registry, it would be the busiest service in the company. A local cache removes this; lookups are then memory reads.\n- Change fan-out: say every instance restarts once a day, which is 2 changes (one removal, one add) per instance, so 4k changes a day. Each goes to 2k watching callers: 4k × 2k = 8 million messages a day, about 93 a second.\n- DNS alternative: 2k callers each re-resolving every 30 s makes 2k ÷ 30 ≈ 67 lookups a second.\n- Bad window: crash with a 30 s lease and a 1 s push is 31 s. At 1k calls a second over 3 instances, about 10.3k calls fail without retries.',
      },
      {
        heading: 'Step by step',
        body: '1. Payments 1, Payments 2 and Payments 3 start and register with the Service Registry, each with a lease.\n2. Each instance sends a heartbeat before its lease ends; the Service Registry stores the state in the Registry Store.\n3. Checkout Service asks the Resolver Cache for "payments".\n4. The Resolver Cache holds the list in memory, kept fresh by a watch on the Service Registry.\n5. The Resolver Cache picks an instance in turn and the call goes to it.\n6. The Health Checker probes each instance and reports failures to the Service Registry.\n7. If an instance stops, its lease expires or the Health Checker marks it unhealthy, and the Service Registry removes it.\n8. The change reaches the Resolver Cache by the watch (or reaches callers through the DNS Record after its TTL).',
      },
      {
        heading: 'Components',
        body: '- Checkout Service: the caller; it knows only the name "payments".\n- Resolver Cache: an in-process copy of the instance list, with load balancing and ejection of failing instances.\n- DNS Record: an alternative path; the registry publishes A records, and callers resolve the name. Simple, but answers are cached for the TTL.\n- Service Registry: takes registrations, heartbeats and deregistrations, expires leases, and streams changes to watchers.\n- Registry Store: the replicated storage under the registry (3 or 5 nodes, with Raft, as etcd and Consul do), so the registry survives a node loss.\n- Health Checker: probes each instance on its health path and reports unhealthy ones; it catches an instance that is running but broken.\n- Payments 1: one running copy of the Payments service.\n- Payments 2: a second copy; the one that fails in the simulator.\n- Payments 3: a third copy; it takes over the load when another fails.',
      },
      {
        heading: 'Key decisions',
        body: '- Client-side or server-side: client-side saves a network hop and lets the caller choose smartly, but every language needs the client library. Server-side keeps callers simple, at the cost of one more hop and a component that must stay up.\n- Lease length: short leases find failures faster but cost more heartbeats and false removals on a slow network. A common rule is a lease of three heartbeats.\n- Heartbeat or probe: a heartbeat is sent by the instance and shows that it is alive; a probe is sent by someone else and shows that it works. A hung instance passes the first and fails the second.\n- Push or poll: a watch pushes changes in about a second. Polling every 30 s is simpler and costs a lookup per caller.\n- Consistency: a registry used for discovery should prefer availability. An old list is better than no list (Eureka does this; ZooKeeper-based registries lean the other way).\n- Graceful shutdown: deregister first, then drain; do not wait for a lease to expire.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Registry down: callers keep using their cached list. New instances stay unseen until it returns, but traffic goes on.\n- Network partition: part of the fleet cannot renew leases and gets removed even though it is healthy. Eureka\'s self-preservation mode stops expiring entries when too many leases fail at once.\n- Thundering herd: after a registry restart, thousands of instances register at once. Add random jitter to the first heartbeat.\n- Stale entries: a caller that sees a connect error should eject the instance for a short time and retry another one.\n- Scale: shard the registry by service, give each caller a cache, and fetch only the services it uses.\n- Kubernetes: the platform is the registry. A Service has a stable virtual address, EndpointSlices list ready pods, and readiness probes remove a failing pod.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Client-side or server-side discovery: when would you choose each?\n- How does the registry know an instance has died? What if it hangs?\n- What happens to callers when the registry is down?\n- Why is DNS often not enough for discovery?\n- How do you avoid dropping calls during a deploy?\n- Should the registry be CP or AP, and why?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'A registry with leases and a watch',
        language: 'javascript',
        source: `// In-memory registry: register, renew a lease, expire it, tell watchers.
class Registry {
  instances = new Map() // id -> { service, host, port, expiresAt }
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

  // Run every second: delete instances whose lease has run out.
  sweep() {
    for (const [id, i] of this.instances) if (i.expiresAt <= Date.now()) this.deregister(id)
  }

  list(service) {
    return [...this.instances].filter(([, i]) => i.service === service).map(([id, i]) => ({ id, ...i }))
  }

  emit(type, id, service) {
    this.revision += 1
    for (const w of this.watchers) w({ revision: this.revision, type, id, service })
  }
}`,
        versions: [
          {
            language: 'java',
            source: `import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

class Registry {
  record Instance(String id, String service, String host, int port, long leaseMs, long expiresAt) {}
  record Change(long revision, String type, String id, String service) {}

  private final Map<String, Instance> instances = new ConcurrentHashMap<>();
  private final List<Consumer<Change>> watchers = new ArrayList<>();
  private long revision = 0;

  void register(String id, String service, String host, int port, long leaseMs) {
    instances.put(id, new Instance(id, service, host, port, leaseMs, System.currentTimeMillis() + leaseMs));
    emit("PUT", id, service);
  }

  boolean heartbeat(String id) {
    Instance i = instances.get(id);
    if (i == null) return false; // expired already: register again
    instances.put(id, new Instance(id, i.service(), i.host(), i.port(), i.leaseMs(), System.currentTimeMillis() + i.leaseMs()));
    return true;
  }

  void deregister(String id) {
    Instance i = instances.remove(id);
    if (i != null) emit("DELETE", id, i.service());
  }

  // Run every second: delete instances whose lease has run out.
  void sweep() {
    long now = System.currentTimeMillis();
    for (Instance i : instances.values()) if (i.expiresAt() <= now) deregister(i.id());
  }

  private synchronized void emit(String type, String id, String service) {
    revision += 1;
    Change c = new Change(revision, type, id, service);
    watchers.forEach(w -> w.accept(c));
  }
}`,
          },
        ],
      },
      {
        title: 'Caller: cached list, round robin, eject on error',
        language: 'javascript',
        source: `// The Resolver Cache: lookups never leave the process.
class Resolver {
  list = [] // [{ id, host, port }]
  banned = new Map() // id -> time when the ban ends
  next = 0

  constructor(registry, service) {
    this.list = registry.list(service)
    // A watch keeps the copy fresh in about a second.
    registry.watchers.add((c) => {
      if (c.service !== service) return
      this.list = registry.list(service)
    })
  }

  pick() {
    const live = this.list.filter((i) => (this.banned.get(i.id) ?? 0) < Date.now())
    if (live.length === 0) throw new Error('no instances for service')
    return live[this.next++ % live.length]
  }

  async call(path, retries = 1) {
    const i = this.pick()
    try {
      return await fetch(\`http://\${i.host}:\${i.port}\${path}\`, { signal: AbortSignal.timeout(500) })
    } catch (err) {
      this.banned.set(i.id, Date.now() + 10_000) // skip it for 10 s
      if (retries > 0) return this.call(path, retries - 1) // try another instance
      throw err
    }
  }
}`,
        versions: [
          {
            language: 'typescript',
            source: `type Inst = { id: string; host: string; port: number }

class Resolver {
  private list: Inst[] = []
  private banned = new Map<string, number>()
  private next = 0

  constructor(private registry: Registry, private service: string) {
    this.list = registry.list(service)
    // A watch keeps the copy fresh in about a second.
    registry.watchers.add((c) => {
      if (c.service === service) this.list = registry.list(service)
    })
  }

  pick(): Inst {
    const live = this.list.filter((i) => (this.banned.get(i.id) ?? 0) < Date.now())
    if (live.length === 0) throw new Error('no instances for service')
    return live[this.next++ % live.length]
  }

  async call(path: string, retries = 1): Promise<Response> {
    const i = this.pick()
    try {
      return await fetch(\`http://\${i.host}:\${i.port}\${path}\`, { signal: AbortSignal.timeout(500) })
    } catch (err) {
      this.banned.set(i.id, Date.now() + 10_000) // skip it for 10 s
      if (retries > 0) return this.call(path, retries - 1) // try another instance
      throw err
    }
  }
}`,
          },
        ],
      },
      {
        title: 'The lookup and the lease sweep (SQL)',
        language: 'sql',
        source: `-- Lookup: live instances of one service, for a caller's first load.
SELECT instance_id, host, port
FROM instances
WHERE service_name = 'payments' AND status = 'UP' AND lease_expires_at > now();

-- Heartbeat: push the lease 30 s ahead. Zero rows updated means the lease
-- had already expired, so the instance must register again.
UPDATE instances
SET lease_expires_at = now() + interval '30 seconds'
WHERE instance_id = 'i-9c1e';

-- Sweep: runs every second; each deleted row also writes a registry_events row.
DELETE FROM instances WHERE lease_expires_at <= now();`,
      },
    ],
    related: ['Service registry', 'Client-side discovery', 'Server-side discovery', 'Health checks', 'DNS', 'Consul and etcd', 'Kubernetes Services'],
  },
  simulator,
}
