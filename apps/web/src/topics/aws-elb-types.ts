import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written for Structura from AWS's Elastic Load Balancing documentation (checked 2 January 2027):
// the four types and their layers, cross-zone defaults, routing algorithms, sticky-session
// cookies, deregistration delay, NLB static IPs and client IP preservation, GWLB's GENEVE
// port, and Auto Scaling's target tracking policy.

type Kind = 'alb' | 'nlb' | 'gwlb' | 'clb'

const WORKLOADS: Record<string, { kind: Kind; why: string; request: string }> = {
  'HTTPS website with /api and /admin paths': {
    kind: 'alb',
    why: 'It is HTTP: the load balancer must read the path (/api, /admin) and end HTTPS. Only a Layer 7 load balancer reads requests, so this is an Application Load Balancer.',
    request: 'GET https://shop.example.com/api/orders/42',
  },
  'TCP game server that needs fixed IP addresses': {
    kind: 'nlb',
    why: 'It is raw TCP, not HTTP, and players\' routers allow-list fixed IPs. A Network Load Balancer works at Layer 4, gets one static IP per zone (an Elastic IP if you want), and passes the connection straight through.',
    request: 'TCP 203.0.113.50:7777 → game.example.com:7777',
  },
  'UDP traffic: voice calls or DNS': {
    kind: 'nlb',
    why: 'UDP has no HTTP request to read. Of the current load balancers, only the Network Load Balancer takes UDP (and TCP, TLS and QUIC).',
    request: 'UDP 198.51.100.7:40123 → voice.example.com:5060',
  },
  'Send all traffic through third-party firewalls': {
    kind: 'gwlb',
    why: 'The goal is not to serve requests but to inspect every packet with firewall appliances from a vendor. A Gateway Load Balancer works at Layer 3, sits in the route as the next hop, and spreads traffic over the appliances.',
    request: 'IP packet 203.0.113.9 → 10.0.2.15:443 (any port)',
  },
  'An old app still on a Classic Load Balancer': {
    kind: 'clb',
    why: 'A Classic Load Balancer is the previous generation, working at Layers 4 and 7 with fewer features. AWS recommends migrating; new work uses an ALB or an NLB. It is here so you recognise it in old stacks and exam questions.',
    request: 'GET http://legacy.example.com/report',
  },
}

const LB_NODE: Record<Kind, string> = { alb: 'ALB (Layer 7)', nlb: 'NLB (Layer 4)', gwlb: 'GWLB (Layer 3)', clb: 'CLB (Previous Generation)' }

// Two zones with uneven targets: the classic cross-zone example.
const ZONE_A = 2
const ZONE_B = 8

/** Share of all traffic each target gets. DNS sends half the clients to each zone's node. */
export function shares(crossZone: boolean, a = ZONE_A, b = ZONE_B) {
  if (crossZone) {
    const each = 1 / (a + b)
    return { a: each, b: each }
  }
  return { a: 0.5 / a, b: 0.5 / b }
}

const pct = (x: number) => `${+(x * 100).toFixed(2)}%`

const simulator: Simulator = {
  fields: [
    { id: 'workload', label: 'What are you balancing?', options: Object.keys(WORKLOADS) },
    { id: 'crossZone', label: 'Cross-zone load balancing', options: ['Default for this type', 'On', 'Off'] },
    { id: 'sticky', label: 'Sticky sessions', options: ['Off', 'On'] },
    { id: 'load', label: 'Traffic', options: ['Normal (CPU 40%)', 'A spike (CPU 90%)'] },
  ],
  defaults: { workload: 'HTTPS website with /api and /admin paths', crossZone: 'Default for this type', sticky: 'Off', load: 'Normal (CPU 40%)' },
  run(v) {
    const w = WORKLOADS[v.workload] ?? WORKLOADS['HTTPS website with /api and /admin paths']
    const lb = LB_NODE[w.kind]
    const steps: Trace['steps'] = []

    steps.push({
      text: `The Client looks up the load balancer's DNS name. ${w.kind === 'nlb' ? 'For a Network Load Balancer it gets back one fixed IP address per zone, which never changes, so firewalls can allow-list them.' : 'It gets back the IP addresses of the load balancer\'s nodes, one per enabled zone; these can change, so always use the DNS name, never the IPs.'}`,
      nodes: ['Client', 'Load Balancer DNS Name'],
      data: w.kind === 'nlb'
        ? 'game.example.com  → my-nlb-1a2b.elb.ap-south-1.amazonaws.com\n  13.200.10.11 (zone a, Elastic IP)\n  13.200.10.12 (zone b, Elastic IP)'
        : 'shop.example.com  → my-lb-3c4d.ap-south-1.elb.amazonaws.com\n  3.108.x.x (zone a node)\n  3.109.x.x (zone b node)   (may change: use the name)',
    })

    steps.push({
      text: `Which Type? ${w.why}`,
      nodes: ['Which Type?', lb],
      data: `${w.request}\n→ ${lb}`,
    })

    if (w.kind === 'gwlb') {
      steps.push({
        text: 'The route table of the app\'s subnet sends traffic to a Gateway Load Balancer endpoint, which hands it to the GWLB. The GWLB wraps each packet in GENEVE (a tunnelling protocol) on port 6081 and sends it to one of the Firewall Appliances, keeping each flow (its 5-tuple: protocol, source and destination IP and port) on the same appliance. Allowed packets come back and carry on to the app.',
        nodes: ['GWLB (Layer 3)', 'Firewall Appliances'],
        data: 'flow: TCP 203.0.113.9:51514 → 10.0.2.15:443\n→ GENEVE (UDP 6081) to appliance fw-2\n← allowed, returned to the GWLB\n→ delivered to the app',
      })
    }

    // Cross-zone: the default depends on the type.
    const def = w.kind === 'alb' // ALB: always on at the load balancer level; NLB, GWLB: off by default; CLB: on in the console
    const crossZone = v.crossZone === 'On' ? true : v.crossZone === 'Off' ? w.kind === 'alb' ? true : false : w.kind === 'clb' ? true : def
    const s = shares(crossZone)
    const albNote = w.kind === 'alb' && v.crossZone === 'Off' ? ' An ALB always has cross-zone on at the load balancer level (you can turn it off only per target group), so it stays on here.' : ''
    const target = w.kind === 'gwlb' ? 'Firewall Appliances' : 'Targets in Zone a (2)'
    steps.push({
      text: crossZone
        ? `Cross-zone load balancing is on${w.kind === 'alb' ? ' (always, at the load balancer level, for an ALB)' : w.kind === 'clb' ? ' (the console\'s default for a CLB)' : ''}: each node spreads its half of the traffic over all ${ZONE_A + ZONE_B} targets in both zones, so each target gets ${pct(s.a)}.${albNote}`
        : `Cross-zone load balancing is off (the default for ${w.kind === 'nlb' ? 'an NLB' : 'a GWLB'}): each node keeps its half of the traffic inside its own zone. Zone a has only ${ZONE_A} targets, so each gets ${pct(s.a)} of all traffic, while each of zone b's ${ZONE_B} gets ${pct(s.b)}: the zone a targets work ${Math.round(s.a / s.b)} times harder. Turn it on, or keep the same number of targets in every zone.`,
      nodes: ['LB Node (zone a)', 'LB Node (zone b)', target, 'Targets in Zone b (8)'],
      data: `DNS split: 50% → zone a node, 50% → zone b node\nzone a: ${ZONE_A} targets × ${pct(s.a)} = ${pct(s.a * ZONE_A)}\nzone b: ${ZONE_B} targets × ${pct(s.b)} = ${pct(s.b * ZONE_B)}`,
    })

    // Picking a target, and stickiness.
    const sticky = v.sticky === 'On'
    const algo = w.kind === 'alb' ? 'round robin (the default; least outstanding requests and weighted random are the other choices)' : w.kind === 'clb' ? 'least outstanding requests for HTTP (round robin for TCP)' : 'a flow hash of protocol, source and destination IP and port: one TCP connection always goes to one target'
    steps.push({
      text: sticky
        ? w.kind === 'nlb' || w.kind === 'gwlb'
          ? `${lb} has no cookies to stick with: it cannot read HTTP. Its "stickiness" is by source IP address, so every connection from one client IP goes to the same target (and many users behind one office NAT all land on one target).`
          : `Sticky sessions are on. The first request picks a target by ${algo}; the load balancer then sets a cookie (AWSALB for an ALB) so the same browser keeps going to the same target until the cookie expires. If that target fails its health check, a new one is chosen. The cost: load gets uneven, and a target that is leaving keeps its users until they expire.`
        : `Each ${w.kind === 'alb' || w.kind === 'clb' ? 'request' : 'connection'} is sent to a healthy target by ${algo}. Without stickiness, any target can serve any user, so keep session data in a shared store (Redis, DynamoDB) rather than in a server's memory.`,
      nodes: [lb, target, 'Health Checks'],
      data: sticky && (w.kind === 'alb' || w.kind === 'clb')
        ? 'first request → target i-0a1 (zone a)\n← Set-Cookie: AWSALB=…; Expires=in 1 hour\nnext requests with that cookie → i-0a1'
        : sticky
          ? 'client IP 198.51.100.7 → always target i-0b4\nclient IP 203.0.113.9  → always target i-0a1'
          : `picks: ${w.kind === 'alb' ? 'a1 b1 b2 b3 …' : 'each new connection hashed to one target'}`,
    })

    steps.push({
      text: 'Health Checks ask every target at a set interval. A target that fails enough in a row gets no new traffic. When the Auto Scaling Group removes a target, the load balancer first stops new requests and lets the ones in flight finish: the deregistration delay, 300 seconds by default (at least 120 is recommended for an NLB).',
      nodes: ['Health Checks', 'Targets in Zone b (8)', 'Auto Scaling Group'],
      data: 'i-0b7  draining  (deregistration delay 300 s)\n  new requests:     none\n  requests in flight: allowed to finish',
    })

    const spike = v.load.startsWith('A spike')
    const now = ZONE_A + ZONE_B
    const desired = spike ? Math.ceil((now * 90) / 50) : now
    steps.push({
      text: spike
        ? `CloudWatch Metrics show average CPU at 90%, above the target tracking policy's target of 50%. The Auto Scaling Group works out about ${now} × 90 ÷ 50 = ${(now * 90 / 50).toFixed(0)}, so it asks for ${desired} instances, launches ${desired - now} more, spread across both zones, and registers them with the load balancer, which sends them traffic once they pass their health checks.`
        : `CloudWatch Metrics show average CPU at 40%, under the target tracking policy's 50%: the Auto Scaling Group keeps ${now} instances. (A long quiet spell would let it scale in, slowly, so a short dip doesn't remove capacity.)`,
      nodes: ['CloudWatch Metrics', 'Auto Scaling Group', 'Targets in Zone a (2)', 'Targets in Zone b (8)'],
      data: `policy: target tracking, average CPU 50%\nnow: ${now} instances at ${spike ? 90 : 40}% CPU\ndesired: ${desired}${spike ? ` (+${desired - now})` : ''}`,
    })

    return { input: `${v.workload} → ${lb} · cross-zone ${crossZone ? 'on' : 'off'} · ${sticky ? 'sticky' : 'not sticky'} · ${spike ? `spike → ${desired}` : 'steady'}`, steps }
  },
}

const run = (o: Partial<Record<'workload' | 'crossZone' | 'sticky' | 'load', string>>) => ({ ...simulator.defaults, ...o })

export const awsElbTypes: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'aws-elb-types',
  title: 'AWS Load Balancer Types: ALB, NLB, GWLB and CLB',
  blurb: 'Which of AWS\'s four load balancers to pick, and how cross-zone balancing, sticky sessions, draining and Auto Scaling work with them',
  guides: ['cloud-load-balancer-cheat-sheet', 'key-use-cases-for-load-balancers', 'load-balancer-realistic-use-cases-you-may-not-know', 'tf-aws-nlb-complete', 'tf-aws-alb', 'primer-load-balancer'],
  story: {
    title: 'The two busy servers',
    dek: 'A shop moves its game lobby to a Network Load Balancer, two servers out of ten start melting, and the fix is a setting whose default differs by load balancer type.',
    chapters: [
      {
        heading: 'Four load balancers, one name',
        body: `**Elastic Load Balancing** (ELB) is AWS's load balancing service, and it comes in four types:
- **Application Load Balancer** (ALB): Layer 7. It reads HTTP requests, so it can route by path and host, end HTTPS and set cookies.
- **Network Load Balancer** (NLB): Layer 4. It passes TCP, UDP, TLS and QUIC connections through, handles millions of requests a second, and has a fixed IP address per zone.
- **Gateway Load Balancer** (GWLB): Layer 3. It sends every packet through firewall or inspection appliances.
- **Classic Load Balancer** (CLB): the previous generation, at Layers 4 and 7. AWS recommends moving off it.

The layers are those of the OSI model (Open Systems Interconnection): Layer 7 is the application (HTTP), Layer 4 transport (TCP and UDP), Layer 3 network (IP packets).`,
        replay: { label: 'Route an HTTPS request', values: run({}) },
      },
      {
        heading: 'A game lobby on TCP',
        body: `The shop added a multiplayer game. Its lobby servers speak their own protocol over TCP on port 7777, not HTTP, and some players' office firewalls only let traffic out to addresses on a list.

An ALB couldn't carry it. An NLB could: it forwards TCP, and it gives one static IP per zone, which the players could allow-list.`,
        replay: { label: 'Route the game traffic', values: run({ workload: 'TCP game server that needs fixed IP addresses' }) },
      },
      {
        heading: 'Two servers out of ten',
        body: `The lobby ran 10 instances: 2 in zone a (it had just been added) and 8 in zone b. Within an hour the two in zone a were at 95% CPU and the eight in zone b at 25%.

DNS sends about half the players to each zone's load balancer node. With **cross-zone load balancing off**, each node only uses targets in its own zone: zone a's 2 instances shared 50% of the players (25% each), while zone b's 8 shared the other 50% (6.25% each). Four times the work.

For an ALB, cross-zone is always on. For an NLB and a GWLB, it is **off by default**. One setting later, all 10 got 10% each.`,
        replay: { label: 'See it with cross-zone off', values: run({ workload: 'TCP game server that needs fixed IP addresses', crossZone: 'Off' }) },
      },
      {
        heading: 'Growing with the traffic',
        body: `On launch night, CPU went to 90%. The **Auto Scaling Group** had a **target tracking** policy keeping average CPU at 50%, so it worked out 10 × 90 ÷ 50 = 18 instances, launched 8 more across both zones, and registered them with the load balancer. When traffic fell, it removed instances slowly, each one first **drained**: no new connections, 300 seconds for the old ones to finish.`,
        replay: { label: 'Send a spike', values: run({ workload: 'TCP game server that needs fixed IP addresses', crossZone: 'On', load: 'A spike (CPU 90%)' }) },
      },
    ],
  },
  takeaways: [
    'AWS has four load balancers: ALB for HTTP at Layer 7, NLB for TCP, UDP and TLS at Layer 4, GWLB for firewall appliances at Layer 3, and the older CLB.',
    'Pick an ALB when you need to read requests (paths, hosts, cookies, HTTPS), and an NLB for other protocols, fixed IPs or the lowest delay.',
    'Cross-zone load balancing is always on for an ALB but off by default for an NLB and a GWLB, so uneven zones overload the smaller one.',
    'Sticky sessions keep a user on one target with a cookie, but make load uneven; shared session storage is usually better.',
    'Deregistration delay (300 seconds by default) lets in-flight requests finish before a target leaves.',
    'An Auto Scaling Group with a target tracking policy adds and removes instances to keep a metric, such as average CPU, near its target.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'elb', label: 'Elastic Load Balancing' },
      { id: 'zones', label: 'Two Availability Zones' },
    ],
    nodes: [
      { id: 'client', label: 'Client', shape: 'ellipse', color: 'blue', group: null },
      { id: 'dns', label: 'Load Balancer DNS Name', shape: 'rectangle', color: 'violet', group: null },
      { id: 'choose', label: 'Which Type?', shape: 'diamond', color: 'violet', group: null },
      { id: 'alb', label: 'ALB (Layer 7)', shape: 'rectangle', color: 'violet', group: 'elb' },
      { id: 'nlb', label: 'NLB (Layer 4)', shape: 'rectangle', color: 'violet', group: 'elb' },
      { id: 'gwlb', label: 'GWLB (Layer 3)', shape: 'rectangle', color: 'violet', group: 'elb' },
      { id: 'clb', label: 'CLB (Previous Generation)', shape: 'rectangle', color: 'violet', group: 'elb' },
      { id: 'nodeA', label: 'LB Node (zone a)', shape: 'rectangle', color: 'violet', group: 'zones' },
      { id: 'nodeB', label: 'LB Node (zone b)', shape: 'rectangle', color: 'violet', group: 'zones' },
      { id: 'ta', label: 'Targets in Zone a (2)', shape: 'rectangle', color: 'orange', group: 'zones' },
      { id: 'tb', label: 'Targets in Zone b (8)', shape: 'rectangle', color: 'orange', group: 'zones' },
      { id: 'fw', label: 'Firewall Appliances', shape: 'rectangle', color: 'orange', group: null },
      { id: 'hc', label: 'Health Checks', shape: 'rectangle', color: 'violet', group: null },
      { id: 'asg', label: 'Auto Scaling Group', shape: 'rectangle', color: 'orange', group: null },
      { id: 'cw', label: 'CloudWatch Metrics', shape: 'rectangle', color: 'green', group: null },
    ],
    edges: [
      { from: 'client', to: 'dns', label: 'look up', dashed: false },
      { from: 'dns', to: 'choose', label: 'connect', dashed: false },
      { from: 'choose', to: 'alb', label: 'HTTP, HTTPS', dashed: false },
      { from: 'choose', to: 'nlb', label: 'TCP, UDP, TLS', dashed: false },
      { from: 'choose', to: 'gwlb', label: 'inspect packets', dashed: false },
      { from: 'choose', to: 'clb', label: 'legacy', dashed: true },
      { from: 'alb', to: 'nodeA', label: '', dashed: false },
      { from: 'alb', to: 'nodeB', label: '', dashed: false },
      { from: 'nlb', to: 'nodeA', label: '', dashed: false },
      { from: 'nlb', to: 'nodeB', label: '', dashed: false },
      { from: 'gwlb', to: 'fw', label: 'GENEVE 6081', dashed: false },
      { from: 'nodeA', to: 'ta', label: 'own zone', dashed: false },
      { from: 'nodeB', to: 'tb', label: 'own zone', dashed: false },
      { from: 'nodeA', to: 'tb', label: 'cross-zone', dashed: true },
      { from: 'nodeB', to: 'ta', label: 'cross-zone', dashed: true },
      { from: 'hc', to: 'ta', label: 'check', dashed: true },
      { from: 'hc', to: 'tb', label: 'check', dashed: true },
      { from: 'cw', to: 'asg', label: 'CPU 90%', dashed: false },
      { from: 'asg', to: 'ta', label: 'launch, register', dashed: false },
      { from: 'asg', to: 'tb', label: 'launch, register', dashed: false },
    ],
  },
  database: null,
  explanation: {
    title: 'AWS Load Balancer Types',
    summary:
      'Elastic Load Balancing (ELB) has four types. An Application Load Balancer (ALB) reads HTTP at Layer 7. A Network Load Balancer (NLB) forwards TCP, UDP and TLS at Layer 4, with a fixed IP per zone. A Gateway Load Balancer (GWLB) sends packets through firewall appliances at Layer 3. A Classic Load Balancer (CLB) is the older type. Around them: cross-zone balancing, sticky sessions, draining and Auto Scaling.',
    sections: [
      {
        heading: 'Overview',
        body: 'A load balancer gives many servers one address and spreads traffic over the healthy ones. AWS\'s service for this, Elastic Load Balancing, has four types, and the first question is always which one.\n\nThe Application Load Balancer understands HTTP: it routes by path, host and headers, ends HTTPS, redirects and sets sticky cookies. The Network Load Balancer works below HTTP, on TCP and UDP connections: it is very fast, keeps the client\'s IP address, and has a static IP per zone. The Gateway Load Balancer is for security appliances that must see every packet. The Classic Load Balancer is the previous generation.\n\nThe simulator picks the type for your workload, works out each target\'s share of traffic with cross-zone balancing on or off, shows stickiness per type, and runs the Auto Scaling target tracking maths.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Give clients one stable name for many servers, in at least two Availability Zones.\n- Carry the protocol: HTTP and HTTPS, raw TCP and UDP, or every IP packet.\n- Send traffic only to healthy targets, and let leaving targets finish their work.\n- Add and remove servers as traffic changes.\n\nHow well it must do it:\n- Survive the loss of one zone.\n- Spread load evenly even when zones have different numbers of servers.\n- No dropped requests during deploys or scale-in.',
      },
      {
        heading: 'Capacity estimates',
        body: '- DNS sends about half the clients to each of 2 zone nodes.\n- Cross-zone off, 2 targets in zone a and 8 in zone b: zone a targets get 50% ÷ 2 = 25% each; zone b targets get 50% ÷ 8 = 6.25% each, a 4× difference.\n- Cross-zone on: all 10 targets get 100% ÷ 10 = 10% each.\n- Target tracking at 50% CPU with 10 instances at 90%: 10 × 90 ÷ 50 = 18 instances, so 8 more.\n- Draining: with a 300-second deregistration delay, scaling in 8 instances takes at least 5 minutes before they stop; a 30-second delay cuts that to half a minute if your requests are short.',
      },
      {
        heading: 'Step by step',
        body: '1. The Client looks up the Load Balancer DNS Name and connects to a node in one zone.\n2. Which Type? decides the path: HTTP and HTTPS to the ALB (Layer 7), TCP, UDP and TLS to the NLB (Layer 4), packet inspection to the GWLB (Layer 3), and old stacks to the CLB (Previous Generation).\n3. LB Node (zone a) and LB Node (zone b) each take about half the traffic, and send it to Targets in Zone a (2) and Targets in Zone b (8): only their own zone\'s with cross-zone off, all targets with it on.\n4. For the GWLB, packets go to the Firewall Appliances over GENEVE on port 6081 and come back if allowed.\n5. Health Checks keep failing targets out, and draining lets leaving targets finish.\n6. CloudWatch Metrics feed the Auto Scaling Group, which launches or removes targets and registers them with the load balancer.',
      },
      {
        heading: 'Components',
        body: '- Client: a browser, app, game or device making the connection.\n- Load Balancer DNS Name: the name AWS gives the load balancer; use it (or an alias record to it), because node IPs can change, except an NLB\'s static ones.\n- Which Type?: the choice between the four types, made from the protocol and the features you need.\n- ALB (Layer 7): reads HTTP; routes by path, host, header and query; ends HTTPS with SNI (several certificates); sticky cookies; WebSockets, HTTP/2 and gRPC.\n- NLB (Layer 4): forwards TCP, UDP, TLS and QUIC connections; millions of requests a second; one static IP per zone, optionally an Elastic IP; keeps the client IP for instance targets.\n- GWLB (Layer 3): a transparent gateway for firewall, intrusion detection and deep packet inspection appliances; uses GENEVE on port 6081 and keeps each flow on one appliance.\n- CLB (Previous Generation): Layer 4 and 7, one certificate per listener, no path routing; migrate to an ALB or an NLB.\n- LB Node (zone a): the load balancer\'s piece in zone a, with its own IP.\n- LB Node (zone b): the same in zone b.\n- Targets in Zone a (2): the instances, IPs, containers or Lambda functions in zone a, in a target group.\n- Targets in Zone b (8): the same in zone b.\n- Firewall Appliances: third-party virtual appliances behind a GWLB.\n- Health Checks: regular checks of every target; failing ones get no new traffic.\n- Auto Scaling Group: keeps between min and max instances, launches or terminates them, and registers them with the target group.\n- CloudWatch Metrics: CPU, request count per target and other numbers that scaling policies follow.',
      },
      {
        heading: 'Key decisions',
        body: '- ALB or NLB: an ALB when you must read requests (paths, hosts, cookies, redirects, HTTPS with many certificates, a web application firewall); an NLB for non-HTTP protocols, fixed IPs, the client\'s own IP, or extreme throughput and low delay.\n- An NLB in front of an ALB: when you need both static IPs and HTTP routing, an ALB can be the NLB\'s target.\n- Cross-zone: leave it on for an ALB; turn it on for an NLB if zones are uneven, or keep equal targets per zone.\n- Stickiness: avoid it when you can, with sessions in a shared store; use an application cookie if your app has one.\n- Deregistration delay: match it to your longest normal request, not the 300-second default.\n- Scaling policy: target tracking (AWS\'s recommendation) over step and simple scaling.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Each load balancer scales its nodes by itself; for a sudden huge spike, AWS can prepare capacity.\n- A failed zone: its node drops out of DNS, and the Auto Scaling Group replaces its instances in the healthy zones.\n- All targets unhealthy: ALBs fail open and send traffic to all of them rather than none.\n- An NLB target group keeps one TCP connection on one target, so long-lived connections can stay uneven after scaling out; new connections spread.\n- Scale-in removes instances slowly and drains each one; the simple scaling cooldown (300 seconds by default) applies only to simple policies.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- What is the difference between Layer 4 and Layer 7 load balancing, and which AWS load balancer is which?\n- When would you put an NLB in front of an ALB?\n- Two servers out of ten are overloaded behind an NLB. What would you check first?\n- How do sticky sessions work on an ALB, and why might you avoid them?\n- How do you avoid dropping requests when instances are scaled in?\n- What is a Gateway Load Balancer for, and how does traffic reach it?',
      },
    ],
    related: ['Application Load Balancer', 'Load balancing', 'AWS VPC networking', 'Global load balancing', 'Consistent hashing', 'Scaling on AWS'],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Each target\'s share of traffic, with cross-zone on or off',
        language: 'javascript',
        source: `// DNS sends about half the clients to each zone's load balancer node.
// With cross-zone off, a node only uses targets in its own zone.
function shares(targetsPerZone, crossZone) {
  const zones = targetsPerZone.length
  const total = targetsPerZone.reduce((a, b) => a + b, 0)
  return targetsPerZone.map((n) => (crossZone ? 1 / total : 1 / zones / n))
}

console.log(shares([2, 8], false)) // [0.25, 0.0625]  zone a targets work 4x harder
console.log(shares([2, 8], true))  // [0.1, 0.1]      every target gets 10%`,
        versions: [
          {
            language: 'java',
            source: `import java.util.Arrays;

public class CrossZone {
  // DNS sends about half the clients to each zone's node; with cross-zone off,
  // a node only uses targets in its own zone.
  static double[] shares(int[] targetsPerZone, boolean crossZone) {
    int total = Arrays.stream(targetsPerZone).sum();
    return Arrays.stream(targetsPerZone)
        .mapToDouble(n -> crossZone ? 1.0 / total : 1.0 / targetsPerZone.length / n)
        .toArray();
  }

  public static void main(String[] args) {
    System.out.println(Arrays.toString(shares(new int[] {2, 8}, false))); // [0.25, 0.0625]
    System.out.println(Arrays.toString(shares(new int[] {2, 8}, true)));  // [0.1, 0.1]
  }
}`,
          },
        ],
      },
      {
        title: 'How a target tracking policy sizes the group',
        language: 'javascript',
        source: `// Target tracking keeps a metric near a target, like a thermostat.
// For a metric that falls as you add instances (average CPU), the new size is
// about current × actual ÷ target, rounded up and kept within min and max.
function desiredCapacity(current, actual, target, min, max) {
  const wanted = Math.ceil((current * actual) / target)
  return Math.min(max, Math.max(min, wanted))
}

console.log(desiredCapacity(10, 90, 50, 2, 30)) // 18: launch 8 more
console.log(desiredCapacity(10, 40, 50, 2, 30)) // 8 (AWS scales in more slowly than out)`,
        versions: [
          {
            language: 'java',
            source: `public class TargetTracking {
  // New size is about current × actual ÷ target, rounded up, within min and max.
  static int desiredCapacity(int current, double actual, double target, int min, int max) {
    int wanted = (int) Math.ceil(current * actual / target);
    return Math.min(max, Math.max(min, wanted));
  }

  public static void main(String[] args) {
    System.out.println(desiredCapacity(10, 90, 50, 2, 30)); // 18
    System.out.println(desiredCapacity(10, 40, 50, 2, 30)); // 8
  }
}`,
          },
        ],
      },
      {
        title: 'An NLB with fixed IPs and cross-zone on, from the AWS CLI (bash)',
        language: 'bash',
        source: `# A Network Load Balancer with one Elastic IP in each of two subnets (zones).
aws elbv2 create-load-balancer --name game-nlb --type network \\
  --subnet-mappings SubnetId=subnet-0aaa,AllocationId=eipalloc-0111 \\
                    SubnetId=subnet-0bbb,AllocationId=eipalloc-0222 \\
  --security-groups sg-0game   # attach at creation: you can't add the first one later

# Cross-zone is off by default for an NLB. Turn it on:
aws elbv2 modify-load-balancer-attributes --load-balancer-arn "$NLB_ARN" \\
  --attributes Key=load_balancing.cross_zone.enabled,Value=true

# Let connections finish for 60 s (not 300) when a target leaves:
aws elbv2 modify-target-group-attributes --target-group-arn "$TG_ARN" \\
  --attributes Key=deregistration_delay.timeout_seconds,Value=60`,
      },
    ],
  },
}
