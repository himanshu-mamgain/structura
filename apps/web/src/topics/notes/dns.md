# DNS: How a Name Becomes an IP Address

> 💡 **TL;DR**: **DNS** (the Domain Name System) is the internet's phone book. Computers find each other by **IP address** (a number such as `203.0.113.10`), but people remember **names** (`www.shop-example.com`). DNS turns the name into the number. It is not one server: it is a tree of servers, with a cache at every layer, so most lookups are answered in a few milliseconds from somewhere close to you. Every answer carries a **TTL** (time to live): the number of seconds a cache may keep it. Without DNS, you would type numbers, and a site could never move to a new server without telling every user.

## At a glance

| Question | Answer |
|---|---|
| What it is | A worldwide, cached, tree-shaped database that maps names to records (mostly IP addresses) |
| What problem it solves | People remember names; computers need numbers; the number may change |
| Who does the walking | The **recursive resolver**: a server run by your ISP (internet service provider) or a public service such as 8.8.8.8 |
| Who knows the real answer | The **authoritative server** of the domain: the source of truth |
| How long an answer lives | Its **TTL**, in seconds, set by the domain owner |
| Transport | UDP (User Datagram Protocol) port 53 for most queries; TCP when an answer is too big |
| What it costs | A cold lookup adds about 100 ms before the first byte of a first visit |
| Where it stops | A cached answer cannot be recalled: a change takes up to one TTL to spread |
| Main failure | A wrong or stale record sends users to a dead server |

## What DNS is, and why it exists

Every device on the internet has an **IP address**: `203.0.113.10` is an IPv4 address (four numbers from 0 to 255). Routers move packets by these numbers only.

Without DNS, you would have to know the number of every site you visit. Worse, the number changes: a site moves to a new server, adds a second data centre, or switches provider. DNS adds one level of indirection: the name stays the same, and the number behind it can change.

Before DNS (until 1983) the whole internet used one file, `HOSTS.TXT`, that everyone downloaded from one machine. That could not grow. DNS replaced it with a **distributed** database: thousands of servers, each responsible for a small part, so no single server knows everything and none is a single point of failure.

## The tree: root, TLD, authoritative

A name is read from right to left. Take `www.shop-example.com.` (the final dot stands for the root and is usually hidden):

| Part | What it is | Who knows about it |
|---|---|---|
| `.` (root) | The top of the tree | **Root servers**: 13 addresses named `a.root-servers.net` to `m.root-servers.net`, run by 12 organisations. Each address is **anycast**: many real machines share it, and the network sends you to the nearest |
| `com` | A **TLD** (top-level domain). Others: `org`, `net`, `in`, `uk` | **TLD servers**, run by a registry (for `.com`, Verisign) |
| `shop-example.com` | A **zone**: the records one owner controls | **Authoritative servers** the owner chose, such as `ns1.shop-dns.net` |
| `www` | A name inside the zone | A record in the **Zone Database** |

Each level only knows the level below. The root knows who runs `.com`. The `.com` server knows which name servers `shop-example.com` uses. Only the authoritative server knows the IP of `www`.

**Anycast** means many machines announce the same IP address, and internet routing sends each packet to the closest one. It is how the 13 root addresses are served by hundreds of machines worldwide.

## Follow one lookup all the way through

A shopper in Bengaluru opens `https://www.shop-example.com`. The resolver is in the same city and has nothing cached. Round-trip times (the time for a message to go and the reply to come back) are the example values used in the simulator: device to resolver 8 ms, resolver to root 20 ms, to TLD 30 ms, to authoritative 40 ms.

| Step | What happens | Box in the diagram | Time |
|---|---|---|---|
| 1 | The browser checks its own cache: nothing | Browser | 0 ms |
| 2 | It calls the OS (operating system) function `getaddrinfo()`. The OS's small client, the **stub resolver**, has no cache entry either and sends one UDP query to the resolver | OS Stub Resolver → Recursive Resolver | 8 ms |
| 3 | The resolver checks its cache: a miss | Recursive Resolver → Resolver Cache | 0 ms |
| 4 | It asks a root server "`www.shop-example.com`?". The root replies: "I do not know, but `.com` is run by `a.gtld-servers.net` (`192.5.6.30`)" | Root Server | 20 ms |
| 5 | It asks the TLD server. Reply: "`shop-example.com` uses `ns1.shop-dns.net` (`203.0.113.53`)" | TLD Server | 30 ms |
| 6 | It asks the authoritative server, which reads its zone and answers `www.shop-example.com. 300 IN A 203.0.113.10` | Authoritative Server → Zone Database | 40 ms |
| 7 | The resolver stores the answer for 300 s and returns it. The browser connects to `203.0.113.10` | Resolver Cache → Browser → Origin Server | 0 ms |

Total: 8 + 20 + 30 + 40 = **98 ms** before the first packet to the website. If the resolver already knew the `.com` servers (step 4 skipped): 8 + 30 + 40 = 78 ms. If it had the answer cached: **8 ms**. If the browser had it: **0 ms**.

The referrals in steps 4 and 5 include **glue**: the IP of the name server, sent along so the resolver does not need another lookup to find it.

## Recursive and iterative: who does the work

- The stub asks **recursively**: "give me the final answer, I will wait."
- The resolver asks everyone else **iteratively**: "tell me who I should ask next." Each server replies with an answer or a **referral** (a pointer to the next server).

This split is the reason DNS scales. Root and TLD servers never walk the tree for anyone. They only say "ask them", which is cheap. The expensive walking happens on resolvers, which share their cache among millions of users.

## Record types and what they cost to get wrong

A **record** is one line in a zone. The common ones:

| Type | Meaning | Example |
|---|---|---|
| `A` | Name → IPv4 address | `www 300 IN A 203.0.113.10` |
| `AAAA` | Name → IPv6 address | `www IN AAAA 2001:db8::10` |
| `CNAME` | This name is an alias of another name | `blog IN CNAME shop-example.ghost.io.` |
| `MX` | Mail servers for the domain, lower number first | `@ IN MX 10 mx1.shop-example.com.` |
| `NS` | The authoritative servers of a zone | `@ IN NS ns1.shop-dns.net.` |
| `TXT` | Free text: email authentication, ownership proofs | `@ IN TXT "v=spf1 include:_spf.example ~all"` |
| `SOA` | Start of authority: the zone's serial number and timers | see the zone file below |

Two rules cost people outages. A `CNAME` cannot sit at the zone's top name (`shop-example.com` itself) because that name must also hold `NS` and `SOA` records; providers offer an "alias" or "flattening" record as a workaround. And a name with a `CNAME` cannot have other records beside it.

## TTL: the dial between fast changes and fewer queries

Every record has a **TTL** in seconds. Caches keep the answer for that long and count it down. Two lookups for the same name 100 s apart, with TTL 300, give the second one a cache hit with 200 s left.

What the dial does (one resolver that receives one query a second for a name):

| TTL | Queries reaching the authoritative server per hour | Worst-case time to see a change |
|---|---|---|
| 60 s | 3600 ÷ 60 = 60 | 1 minute |
| 300 s | 3600 ÷ 300 = 12 | 5 minutes |
| 86,400 s (1 day) | 3600 ÷ 86,400 ≈ 0.04 (one query every 24 hours) | 1 day |

So a short TTL buys fast failover and costs load and lookup time. A long TTL is cheap and fast but makes a move slow. The standard trick for a planned move: a day before, lower the TTL to 60 s; wait one old TTL so every cache has the short one; switch the IP; later raise the TTL again.

Note that the TTL counts down in each cache separately. The real worst case for a change is one TTL after the change, because a cache might have fetched the old answer a moment before.

## Negative answers and caching them

A name that does not exist gets the reply `NXDOMAIN` (non-existent domain). Resolvers cache that too, for the time set in the zone's `SOA` record (its last field, as laid down in RFC (request for comments, the internet's standards series) 2308). Without it, a typo or a misconfigured app asking for a missing name a thousand times a second would hit the authoritative servers every time.

The flip side: if you create a record a minute after someone looked it up, they may still see "does not exist" for the negative TTL (300 s in the zone below).

## DNS for failover and load balancing

Because the answer can change, DNS can steer traffic:

- **Failover.** A **health checker** probes each server (for example an HTTPS request every 10 s). When one fails three times in a row, the record is removed from answers. Users see the change after at most one TTL, so failover speed is the TTL plus the detection time (10 s × 3 = 30 s), so about 90 s with a 60 s TTL.
- **Round robin.** Return several `A` records and rotate their order. Cheap, but it does not know which server is busy or dead.
- **Geo or latency routing.** The authoritative server looks at where the query came from and returns the nearest data centre. It sees the resolver's address, not the user's; an extension called EDNS (extension mechanisms for DNS) Client Subnet passes part of the user's address along. Read [Global vs Local Load Balancing](/topic/global-load-balancing/) for Route 53 and anycast.

The limit: DNS cannot drain a server in a second. Clients and resolvers may ignore TTLs (some browsers and Java programs hold answers for a fixed time), so use a load balancer behind the DNS answer for quick control.

## Real code and commands

The first snippet is a tiny resolver cache that honours TTL. It asks for the A record with the TTL flag, stores the address with an expiry time, and serves it until that time. The Java version cannot read the record's TTL from the JDK (Java Development Kit), so it uses a fixed 300 s.

The `dig` command shows the real walk. `dig www.shop-example.com +trace` starts at the root and follows each referral, printing every server asked. `+norecurse` with `@server` asks one server directly and skips its cache, which is how you check what the authoritative side really says.

The zone file holds the records the Authoritative Server serves. `$TTL 300` is the default TTL: 5 minutes. The `SOA` numbers are the serial (bump it on each change so secondary servers know to copy), refresh (3600 s: how often they check), retry (600 s), expire (1,209,600 s = 14 days: when they stop answering if the primary is gone) and the negative-cache TTL (300 s). The `www` line overrides the TTL to 60 s because that record may move quickly.

## Capacity numbers for a resolver

One public resolver with 10 million users, each making 50 lookups a day:

- 10 million × 50 = 500 million queries a day.
- 500 million ÷ 86,400 seconds = about 5.8k queries a second on average (peaks are 2 to 3 times higher).
- With a 90% hit ratio, only 10% leave the resolver: about 580 a second go to other servers.
- A query and answer are small: about 50 to 100 bytes in, 100 to 500 bytes out. Classic DNS limits a UDP reply to 512 bytes; with the EDNS0 (extension mechanisms for DNS, version 0) extension, resolvers usually advertise 1,232 bytes to avoid IP fragmentation. Larger answers switch to TCP.

## What goes wrong

- **A long TTL and a bad change.** A wrong IP cached for a day stays wrong for a day. Lower TTLs before risky changes.
- **Expecting instant change.** Users behind resolvers, browsers and apps that cache past the TTL see the old IP. Keep the old server alive until traffic drains.
- **A single authoritative provider.** If their network is attacked, your name vanishes from the internet, even though your servers are fine. Large sites use two providers.
- **Cache poisoning.** An attacker forges an answer and the resolver caches it. Defences: random source ports and query IDs, and **DNSSEC** (DNS Security Extensions), which signs records so a resolver can check them.
- **Query floods (DDoS).** Attackers send huge numbers of queries. Anycast and rate limits on the authoritative side absorb them.
- **Privacy.** Plain DNS is readable on the network. DoH (DNS over HTTPS) and DoT (DNS over TLS) encrypt the query to the resolver.

## How to choose

| If you need | Pick |
|---|---|
| Fast failover (under 2 minutes) | TTL 30 to 60 s plus health checks; accept more queries |
| A stable site that rarely moves | TTL 3600 s to 86,400 s; lower it before any change |
| Send users to the nearest region | Latency or geo routing at a managed DNS provider, and anycast for the front door |
| Instant control of which server gets traffic | A load balancer behind one stable DNS name |
| Resilience against a provider outage | Two authoritative providers |
| Private lookups | A resolver that supports DoH or DoT |

## ⚠️ Critical Mistakes

- **Changing the IP without lowering the TTL first.** Users stay on the dead server for up to a full old TTL.
- **Putting a `CNAME` at the top of the zone.** It breaks the `NS`, `SOA` and `MX` records there. Use an alias record.
- **Forgetting the serial number.** A secondary server copies the zone only when the `SOA` serial goes up.
- **Using DNS as a fast load balancer.** Caches and clients ignore your wishes for up to a TTL (and sometimes longer).
- **Hard-coding IPs in apps.** You lose every benefit of the indirection when the server moves.
- **One name server, or two in the same network.** Use servers in different networks.
- **Not caching `NXDOMAIN` in your own client.** A retry loop on a missing name hammers the resolver.

## Interview Q&As

I searched PracHub, IGotAnOffer and LeetCode Discuss for candidates' reports of DNS questions and found none that named a company with a page to link, so no company is attached to any question below. These are the questions interviewers usually push with.

**Q: What happens when you type a URL in the browser? Where does DNS fit?**
A: The browser checks its caches, then asks the OS stub resolver, which asks a recursive resolver. On a miss, the resolver walks root → TLD → authoritative and caches the result for its TTL. Only then does the browser open a TCP and TLS connection to the IP. Say: "DNS is the first, cached, UDP step, and a cold lookup is about 100 ms here: 8 + 20 + 30 + 40."

**Q: What is the difference between a recursive and an authoritative server?**
A: A recursive resolver does the walking for a client and caches answers; it holds no zones. An authoritative server holds the real records of a zone and answers only for it. Root and TLD servers are authoritative too, but only for referrals.

**Q: Why is DNS cached at so many layers, and what goes wrong?**
A: A lookup is on the path of every first request, and the same names are asked again and again. Caches in the browser, OS and resolver cut latency and load (a 90% hit ratio leaves 580 of 5.8k queries a second). The cost: changes spread only after the TTL, and a bad record stays bad that long.

**Q: How would you do a zero-downtime migration to a new IP?**
A: Lower the TTL to 60 s a day ahead; wait one old TTL; bring the new server up; switch the record; keep the old server serving until traffic drains (at least one old TTL); then raise the TTL again. Never switch off the old server at the moment of the change.

**Q: Why not use DNS round robin as your load balancer?**
A: It cannot see server load or health, clients may pick the same address, and caches hold the old list up to a TTL. Use it to spread across a few load balancers, not across application servers.

**Q: What breaks at 10× the query load?**
A: Resolvers first: the cache hit ratio and the upstream query rate matter, so add resolver capacity and raise minimum TTLs. On the authoritative side use anycast across more sites and rate limits. Query floods are absorbed at the edge, not at the zone.

**Q: Design a DNS cache.**
A: A hash map from (name, type) to (answer, expiry time), with LRU (least recently used) eviction to bound memory, a lock or single-flight per key so 1,000 simultaneous misses cause one upstream query, negative caching for `NXDOMAIN`, and serve-stale when upstream is down. Write the TTL countdown as an absolute expiry time, not a counter.

**Q: How do you test DNS changes?**
A: Query the authoritative server directly with `dig @ns1... +norecurse` (skips caches), then query several public resolvers to see propagation, and watch the TTL left.

## Related topics

- [Global vs Local Load Balancing](/topic/global-load-balancing/): Route 53 and anycast.
- [CDN](/topic/cdn/): how DNS sends each visitor to a nearby point of presence.
- [Load Balancer](/topic/load-balancer/): the fast control DNS cannot give.
- [Service Discovery](/topic/service-discovery/): DNS inside a cluster.
- [OSI Model and TCP/IP](/topic/osi-model/): the UDP and TCP under a query.

## Sources

- RFC 1034 and RFC 1035, Domain Names: Concepts and Facilities, and Implementation and Specification (IETF): https://www.rfc-editor.org/rfc/rfc1034 and https://www.rfc-editor.org/rfc/rfc1035
- RFC 2308, Negative Caching of DNS Queries: https://www.rfc-editor.org/rfc/rfc2308
- RFC 5737, IPv4 Address Blocks Reserved for Documentation (the example IPs used here): https://www.rfc-editor.org/rfc/rfc5737
- IANA, Root Servers: https://www.iana.org/domains/root/servers
- System Design Primer, Domain name system (CC BY 4.0): https://github.com/donnemartin/system-design-primer#domain-name-system

## Why This Matters

DNS is the first step of almost every request, so it quietly sets your speed and your outage time. Knowing the walk, the caches and the TTL tells you why a change "has not spread yet", how to move a site safely, and why a DNS provider outage can take down sites whose servers are fine. In interviews, it is the layer under "what happens when you type a URL", load balancing and failover.
