import { shortNumber } from '../learn/numbers'
import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch from the DNS standards (RFC 1034, RFC 1035) and the
// public root-server and TLD server lists published by IANA. IP addresses for
// the example sites come from the ranges reserved for documentation (RFC 5737).

/** Round-trip time in milliseconds for each hop, so the totals are real sums. */
const RTT = { stub: 8, root: 20, tld: 30, auth: 40 }

const SITES: Record<string, { tld: string; tldServer: string; tldIp: string; zone: string; ns: string; nsIp: string; ip: string }> = {
  'www.shop-example.com': { tld: 'com', tldServer: 'a.gtld-servers.net', tldIp: '192.5.6.30', zone: 'shop-example.com', ns: 'ns1.shop-dns.net', nsIp: '203.0.113.53', ip: '203.0.113.10' },
  'app.example.org': { tld: 'org', tldServer: 'a0.org.afilias-nst.info', tldIp: '199.19.56.1', zone: 'example.org', ns: 'ns1.example-dns.net', nsIp: '198.51.100.53', ip: '198.51.100.20' },
  'mail.example.net': { tld: 'net', tldServer: 'a.gtld-servers.net', tldIp: '192.5.6.30', zone: 'example.net', ns: 'ns1.example-dns.net', nsIp: '198.51.100.53', ip: '192.0.2.30' },
}

const TTLS: Record<string, number> = {
  '60 seconds': 60,
  '300 seconds (5 minutes)': 300,
  '86,400 seconds (1 day)': 86_400,
}

const CACHE = ['Nothing cached (cold start)', 'Resolver knows the .com/.org/.net servers', 'Resolver has the answer cached', 'Browser has the answer cached']

const simulator: Simulator = {
  fields: [
    { id: 'domain', label: 'Name to look up', options: Object.keys(SITES) },
    { id: 'cache', label: 'What is already cached', options: CACHE },
    { id: 'ttl', label: 'Record TTL (how long answers may be cached)', options: Object.keys(TTLS) },
  ],
  defaults: { domain: 'www.shop-example.com', cache: CACHE[0], ttl: '300 seconds (5 minutes)' },
  run({ domain, cache, ttl }) {
    const s = SITES[domain] ?? SITES['www.shop-example.com']
    const T = TTLS[ttl] ?? 300
    const level = Math.max(0, CACHE.indexOf(cache)) // 0 cold, 1 TLD known, 2 answer at resolver, 3 answer in browser
    const steps: Trace['steps'] = []
    let ms = 0

    steps.push({
      text: `The Browser needs an IP address for ${domain}. It first checks its own small cache.${level === 3 ? ' It finds the answer there and is done: no network call at all.' : ' It has nothing, so it asks the OS Stub Resolver.'}`,
      nodes: level === 3 ? ['Browser'] : ['Browser', 'OS Stub Resolver'],
      data: level === 3 ? `browser cache: ${domain} → ${s.ip} (TTL left ${Math.floor(T / 2)}s)\nlookup time: 0 ms` : `getaddrinfo("${domain}")\n→ not in browser cache, not in OS cache`,
    })

    if (level < 3) {
      ms += RTT.stub
      steps.push({
        text: `The OS Stub Resolver sends one UDP query to the Recursive Resolver (for example the one your ISP or 8.8.8.8 runs). It asks the resolver to do all the work and return one final answer. That round trip costs ${RTT.stub} ms.`,
        nodes: ['OS Stub Resolver', 'Recursive Resolver'],
        data: `UDP :53  QUERY  ${domain}.  IN A\nflags: rd (recursion desired)\nround trip: ${RTT.stub} ms`,
      })
      steps.push({
        text: level === 2
          ? `The Recursive Resolver looks in its Resolver Cache and has a fresh answer (cached ${Math.floor(T / 2)} s ago, so ${T - Math.floor(T / 2)} s of its TTL are left). It replies at once. Millions of users share this cache, so most lookups end here.`
          : 'The Recursive Resolver checks its Resolver Cache: no answer for this name. It must walk the tree of name servers itself.',
        nodes: ['Recursive Resolver', 'Resolver Cache'],
        data: level === 2 ? `cache HIT ${domain} A ${s.ip} ttl-left=${T - Math.floor(T / 2)}` : `cache MISS ${domain} A${level === 1 ? `\ncache HIT  NS for .${s.tld} → ${s.tldServer}` : ''}`,
      })
    }

    if (level === 0) {
      ms += RTT.root
      steps.push({
        text: `Step 1 of the walk: the Recursive Resolver asks a Root Server, one of 13 named addresses (a to m) served by hundreds of machines through anycast. The root does not know ${domain}, but it knows who runs .${s.tld}, and refers the resolver there. Round trip: ${RTT.root} ms.`,
        nodes: ['Recursive Resolver', 'Root Server'],
        data: `→ ${domain}. A?\n← REFERRAL  ${s.tld}.  NS  ${s.tldServer}.\n   glue: ${s.tldServer}  A ${s.tldIp}\n   (resolver caches this NS for 2 days)`,
      })
    }

    if (level <= 1) {
      ms += RTT.tld
      steps.push({
        text: `Step 2: the Recursive Resolver asks the TLD Server (top-level domain server) for .${s.tld}. It does not have the IP either, but it knows which name servers the owner of ${s.zone} chose, and refers the resolver there. Round trip: ${RTT.tld} ms.`,
        nodes: ['Recursive Resolver', 'TLD Server'],
        data: `→ ${domain}. A?\n← REFERRAL  ${s.zone}.  NS  ${s.ns}.\n   glue: ${s.ns}  A ${s.nsIp}`,
      })
      ms += RTT.auth
      steps.push({
        text: `Step 3: the Recursive Resolver asks the Authoritative Server for ${s.zone}. This server is the source of truth, and it reads the record from its Zone Database. Round trip: ${RTT.auth} ms.`,
        nodes: ['Recursive Resolver', 'Authoritative Server', 'Zone Database'],
        data: `→ ${domain}. A?\n← ANSWER  ${domain}.  ${T}  IN  A  ${s.ip}\n   flags: aa (authoritative answer)`,
      })
      steps.push({
        text: `The Recursive Resolver saves the answer in its Resolver Cache for ${T} s (the TTL, time to live, that the owner set), then returns it to the stub.`,
        nodes: ['Recursive Resolver', 'Resolver Cache'],
        data: `cache SET ${domain} A ${s.ip} ttl=${T}`,
      })
    }

    if (level < 3) {
      steps.push({
        text: `The answer travels back through the OS Stub Resolver to the Browser. Total lookup time: ${ms} ms (${level === 0 ? `${RTT.stub} + ${RTT.root} + ${RTT.tld} + ${RTT.auth}` : level === 1 ? `${RTT.stub} + ${RTT.tld} + ${RTT.auth}` : `${RTT.stub}`}).`,
        nodes: ['Recursive Resolver', 'OS Stub Resolver', 'Browser'],
        data: `${domain} → ${s.ip}\nlookup time: ${ms} ms`,
      })
    }

    steps.push({
      text: `Only now can the Browser open a connection to ${s.ip}. DNS is on the critical path of every first visit, which is why it is cached at every layer.`,
      nodes: ['Browser', 'Origin Server'],
      data: `TCP SYN → ${s.ip}:443\nDNS cost so far: ${ms} ms`,
    })

    const perHour = 3600 / T
    steps.push({
      text: `What the TTL of ${T} s means for the owner. One resolver that gets a query every second asks the Authoritative Server at most ${perHour >= 1 ? `${shortNumber(perHour)} times` : 'once every ' + T / 3600 + ' hours'} an hour (3600 ÷ ${T}), because the rest are cache hits. But if the owner moves the site to a new IP, some users keep the old one for up to ${T} s${T >= 3600 ? ` (${T / 3600} hours)` : T >= 60 ? ` (${T / 60} min)` : ''}. Failover also waits that long.`,
      nodes: ['Health Checker', 'Zone Database'],
      data: `TTL ${T} s\nauthoritative queries per hour per resolver ≤ ${perHour >= 1 ? perHour : (perHour).toFixed(3)}\nworst-case stale time after a change: ${T} s`,
    })

    return { input: `${domain} with "${cache}" and TTL ${T} s`, steps }
  },
}

export const dns: StaticTopic = {
  difficulty: 'Beginner',
  kind: 'static',
  id: 'dns',
  title: 'DNS: How a Name Becomes an IP Address',
  blurb: 'Resolvers, root, TLD and authoritative servers, caching and TTL',
  guides: ['primer-domain-name-system', 'how-does-the-domain-name-system-dns-lookup-work', 'dns-record-types-you-should-know', 'scale-dynamic-anycast-dns-infrastructure-at-hulu'],
  takeaways: [
    'DNS turns a name like www.shop-example.com into an IP address, and every first visit to a site starts with it.',
    'The Recursive Resolver does the walking: root server, then TLD server, then the domain\'s authoritative server.',
    'Every answer carries a TTL, and every layer (browser, OS, resolver) caches it, so most lookups never leave your device or ISP.',
    'A short TTL makes changes and failover fast but sends more queries; a long TTL does the opposite.',
    'DNS is eventually consistent by design: after a change, some users see the old IP until its TTL runs out.',
    'Root and TLD servers stay up through anycast (many machines sharing one IP address), and the authoritative side is often split across several providers.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'device', label: 'Your device' },
      { id: 'resolver', label: 'Resolver (ISP or public)' },
      { id: 'servers', label: 'Name servers' },
    ],
    nodes: [
      { id: 'browser', label: 'Browser', shape: 'ellipse', color: 'blue', group: 'device' },
      { id: 'stub', label: 'OS Stub Resolver', shape: 'rectangle', color: 'violet', group: 'device' },
      { id: 'recursive', label: 'Recursive Resolver', shape: 'rectangle', color: 'violet', group: 'resolver' },
      { id: 'cache', label: 'Resolver Cache', shape: 'rectangle', color: 'red', group: 'resolver' },
      { id: 'root', label: 'Root Server', shape: 'rectangle', color: 'violet', group: 'servers' },
      { id: 'tld', label: 'TLD Server', shape: 'rectangle', color: 'violet', group: 'servers' },
      { id: 'auth', label: 'Authoritative Server', shape: 'rectangle', color: 'violet', group: 'servers' },
      { id: 'zone', label: 'Zone Database', shape: 'rectangle', color: 'green', group: 'servers' },
      { id: 'health', label: 'Health Checker', shape: 'rectangle', color: 'orange', group: 'servers' },
      { id: 'origin', label: 'Origin Server', shape: 'rectangle', color: 'violet', group: null },
    ],
    edges: [
      { from: 'browser', to: 'stub', label: 'getaddrinfo()', dashed: false },
      { from: 'stub', to: 'recursive', label: 'UDP 53 query', dashed: false },
      { from: 'recursive', to: 'cache', label: 'check and store', dashed: false },
      { from: 'recursive', to: 'root', label: 'who runs .com?', dashed: false },
      { from: 'recursive', to: 'tld', label: 'who runs this domain?', dashed: false },
      { from: 'recursive', to: 'auth', label: 'what is the A record?', dashed: false },
      { from: 'auth', to: 'zone', label: 'read records', dashed: false },
      { from: 'health', to: 'zone', label: 'swap IP on failure', dashed: true },
      { from: 'browser', to: 'origin', label: 'connect to the IP', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'zones',
        name: 'zones',
        columns: [
          { name: 'zone_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'serial', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'records',
        name: 'records',
        columns: [
          { name: 'record_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'zone_id', type: 'bigint', pk: false, fk: 'zones.zone_id', nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'type', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'ttl', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'value', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(zone_id, name, type) — the lookup a query makes'],
      },
      {
        id: 'health_checks',
        name: 'health_checks',
        columns: [
          { name: 'check_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'record_id', type: 'bigint', pk: false, fk: 'records.record_id', nullable: false, unique: false },
          { name: 'target', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'interval_s', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'healthy', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [
      { from: 'records', to: 'zones', kind: 'one-to-many', label: 'belongs to' },
      { from: 'health_checks', to: 'records', kind: 'one-to-many', label: 'guards' },
    ],
  },
  explanation: {
    title: 'DNS: How a Name Becomes an IP Address',
    summary:
      'The Domain Name System turns names people remember into the IP addresses computers use. A Recursive Resolver walks a tree of servers (root, then TLD, then authoritative) and caches each answer for its TTL, so most lookups are answered from a cache close to the user.',
    sections: [
      {
        heading: 'Overview',
        body: 'Computers reach each other by IP address, such as 203.0.113.10. People remember names, such as www.shop-example.com. DNS is the phone book that connects them.\n\nIt is not one big server. It is a tree of servers, each responsible for one level of the name, with caches at every layer. This is what lets it answer trillions of lookups a day without one machine knowing everything.',
      },
      {
        heading: 'Requirements',
        body: 'In scope:\n- Turn a name into an IP address (and other record types such as mail servers).\n- Answer in a few milliseconds for most lookups.\n- Let a domain owner change where a name points, and fail over when a server dies.\n- Stay up even when parts of the system fail.\n\nOut of scope: DNSSEC key management, DNS over HTTPS details and registrar business rules.',
      },
      {
        heading: 'Capacity estimates',
        body: 'Example numbers, worked out:\n- One resolver serving 10 million users, each doing 50 lookups a day, gets 500 million queries a day, about 5.8k a second (500 million ÷ 86,400 s).\n- If 90% are cache hits, only about 580 a second go out to other servers.\n- A cold lookup takes four round trips here: 8 + 20 + 30 + 40 = 98 ms. A cached one takes 8 ms, and a browser-cached one 0 ms.\n- With a 300 s TTL, one resolver asks an authoritative server for one name at most 12 times an hour (3600 ÷ 300). With a 60 s TTL it is 60 times an hour.',
      },
      {
        heading: 'Step by step',
        body: '1. The Browser checks its cache, then asks the OS Stub Resolver.\n2. The OS Stub Resolver sends one query to the Recursive Resolver.\n3. The Recursive Resolver checks its Resolver Cache.\n4. On a miss, it asks a Root Server, which refers it to the right TLD Server.\n5. The TLD Server refers it to the domain\'s Authoritative Server.\n6. The Authoritative Server reads the record from its Zone Database and returns it with a TTL.\n7. The Recursive Resolver caches it and answers the OS Stub Resolver, then the Browser.\n8. The Browser connects to the Origin Server at that IP. A Health Checker can swap a dead IP in the Zone Database.',
      },
      {
        heading: 'Components',
        body: '- Browser: keeps its own short cache of recent answers.\n- OS Stub Resolver: a small client in the operating system that forwards questions to a resolver and keeps a cache.\n- Recursive Resolver: does the walking for you and caches what it learns; run by your ISP or a public service.\n- Resolver Cache: stores answers and referrals until their TTL runs out.\n- Root Server: knows which servers run each top-level domain; 13 addresses, hundreds of machines through anycast.\n- TLD Server: knows which name servers each domain under .com, .org and so on uses.\n- Authoritative Server: holds the real records for a domain and gives the final answer.\n- Zone Database: the records of a zone (a domain\'s set of records), usually loaded from a zone file or a database.\n- Health Checker: probes servers and removes dead IPs from answers (DNS failover).\n- Origin Server: the web server the IP points to.',
      },
      {
        heading: 'Key decisions',
        body: '- Recursive vs iterative. The stub asks recursively ("get me the answer"); the resolver asks iteratively ("who should I ask next?"). This keeps root servers cheap: they only refer.\n- TTL. Short TTLs (30 to 300 s) make failover and moves fast but multiply queries. Long TTLs (1 day) are cheap but slow to change. Lower the TTL before a planned move.\n- UDP first. Queries fit in one small UDP packet; TCP is used when an answer is too big or for zone transfers.\n- Eventual consistency. There is no way to recall a cached answer. That is the price of scale.\n- Negative caching. "This name does not exist" (NXDOMAIN) is cached too, for a time set by the zone.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Root and TLD servers use anycast: many machines announce the same IP, and the network sends each query to the nearest one.\n- Owners use two or more authoritative servers, often from different providers, so one outage does not take the name offline.\n- Resolvers can serve a stale answer when authoritative servers do not respond (serve-stale).\n- Attacks: a flood of queries (DDoS) and cache poisoning (a forged answer). Random source ports, query IDs and DNSSEC signatures defend against the second.\n- A huge TTL plus a bad change can leave users on a dead IP for a day.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- What happens when you type a URL in the browser? Where does DNS fit?\n- Why is DNS cached at so many layers? What can go wrong?\n- How would you do a zero-downtime migration to a new IP?\n- How does DNS-based load balancing work, and what are its limits?\n- How would you design a DNS cache (data structure, eviction, negative caching)?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'A resolver cache that respects TTL',
        language: 'javascript',
        source: `import { Resolver } from 'node:dns/promises'

const resolver = new Resolver()
const cache = new Map() // name -> { address, expiresAt }

export async function lookup(name) {
  const hit = cache.get(name)
  if (hit && hit.expiresAt > Date.now()) return hit.address // still fresh

  // { ttl: true } returns the TTL the authoritative server set.
  const [record] = await resolver.resolve4(name, { ttl: true })
  cache.set(name, { address: record.address, expiresAt: Date.now() + record.ttl * 1000 })
  return record.address
}`,
        versions: [
          {
            language: 'java',
            source: `import java.net.InetAddress;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class DnsCache {
  record Entry(String address, long expiresAt) {}
  private static final Map<String, Entry> cache = new ConcurrentHashMap<>();
  private static final long TTL_MS = 300_000; // the JDK does not expose the record TTL

  public static String lookup(String name) throws Exception {
    Entry hit = cache.get(name);
    if (hit != null && hit.expiresAt() > System.currentTimeMillis()) return hit.address(); // still fresh

    String address = InetAddress.getByName(name).getHostAddress();
    cache.put(name, new Entry(address, System.currentTimeMillis() + TTL_MS));
    return address;
  }
}`,
          },
          {
            language: 'typescript',
            source: `import { Resolver } from 'node:dns/promises'

const resolver = new Resolver()
const cache = new Map<string, { address: string; expiresAt: number }>() // name -> answer

export async function lookup(name: string): Promise<string> {
  const hit = cache.get(name)
  if (hit && hit.expiresAt > Date.now()) return hit.address // still fresh

  // { ttl: true } returns the TTL the authoritative server set.
  const [record] = await resolver.resolve4(name, { ttl: true })
  cache.set(name, { address: record.address, expiresAt: Date.now() + record.ttl * 1000 })
  return record.address
}`,
          },
        ],
      },
      {
        title: 'Watch the walk with dig',
        language: 'bash',
        source: `# Ask the resolver for the A record and see the TTL (the number before IN).
dig www.shop-example.com A +noall +answer

# Walk the tree yourself: root, then TLD, then authoritative.
dig www.shop-example.com +trace

# Ask the authoritative server directly, skipping every cache.
dig @ns1.shop-dns.net www.shop-example.com A +norecurse`,
      },
      {
        title: 'A zone file with a failover-friendly TTL',
        language: 'bash',
        source: `; zone file for shop-example.com (the Zone Database source)
$TTL 300                                   ; default TTL: 5 minutes
@    IN SOA ns1.shop-dns.net. admin.shop-example.com. (
         2027010101 ; serial: bump on every change
         3600       ; refresh for secondary servers
         600        ; retry
         1209600    ; expire
         300 )      ; negative-cache TTL
@    IN NS  ns1.shop-dns.net.
www  60  IN A     203.0.113.10             ; 60 s: this record may change fast
mail IN MX 10 mx1.shop-example.com.`,
      },
    ],
    related: ['Load balancer', 'CDN', 'Global load balancing', 'Service discovery', 'Caching'],
  },
  simulator,
}
