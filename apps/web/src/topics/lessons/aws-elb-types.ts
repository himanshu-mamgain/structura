import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Four load balancers in AWS',
      text: 'Elastic Load Balancing (ELB) is AWS\'s load balancing service. It has four types. You pick one by the traffic it must carry and what it must understand.',
      focus: ['ALB (Layer 7)', 'NLB (Layer 4)', 'GWLB (Layer 3)', 'CLB (Previous Generation)'],
      example: 'ALB  → HTTP and HTTPS (Layer 7)\nNLB  → TCP, UDP, TLS (Layer 4)\nGWLB → every IP packet, for firewalls (Layer 3)\nCLB  → the older type (Layers 4 and 7)',
    },
    {
      title: 'ALB reads the request',
      text: 'An Application Load Balancer understands HTTP. It can send /api to one group of servers and /admin to another, end HTTPS, and set a cookie to keep a user on one server.',
      focus: ['Which Type?', 'ALB (Layer 7)'],
      remember: 'Need paths, hosts, cookies or HTTPS? Choose an ALB.',
    },
    {
      title: 'NLB passes connections through',
      text: 'A Network Load Balancer works with TCP and UDP connections and never reads HTTP. It is very fast, keeps the client\'s IP address, and has one fixed IP per zone, which firewalls can allow-list.',
      focus: ['Which Type?', 'NLB (Layer 4)'],
      example: 'game.example.com → 13.200.10.11 (zone a), 13.200.10.12 (zone b)\nThese IPs never change.',
    },
    {
      title: 'GWLB for firewalls, CLB for old stacks',
      text: 'A Gateway Load Balancer sends every packet through firewall or inspection appliances, using the GENEVE protocol on port 6081. A Classic Load Balancer is the previous generation; AWS recommends moving to an ALB or NLB.',
      focus: ['GWLB (Layer 3)', 'Firewall Appliances', 'CLB (Previous Generation)'],
    },
    {
      title: 'One node in each zone',
      text: 'A load balancer runs a node in every Availability Zone you enable. DNS sends about half the clients to each node. Always connect by the DNS name.',
      focus: ['Client', 'Load Balancer DNS Name', 'LB Node (zone a)', 'LB Node (zone b)'],
    },
    {
      title: 'Cross-zone load balancing',
      text: 'With cross-zone off, each node only uses targets in its own zone. With 2 targets in zone a and 8 in zone b, zone a\'s targets get 25% each and zone b\'s only 6.25%. With it on, all 10 get 10%.',
      focus: ['LB Node (zone a)', 'LB Node (zone b)', 'Targets in Zone a (2)', 'Targets in Zone b (8)'],
      example: 'off: 50% ÷ 2 = 25%   and   50% ÷ 8 = 6.25%\non:  100% ÷ 10 = 10%',
      remember: 'Always on for an ALB. Off by default for an NLB and a GWLB.',
    },
    {
      title: 'Sticky sessions',
      text: 'An ALB can keep a user on one target with a cookie called AWSALB. It is simple, but load gets uneven, and a user\'s session is lost if that server goes. Keeping sessions in a shared store, like Redis, is usually better.',
      focus: ['ALB (Layer 7)', 'Targets in Zone a (2)'],
    },
    {
      title: 'Health checks and draining',
      text: 'Health checks keep failing targets out. When a target leaves, the load balancer stops sending it new requests and lets the current ones finish: the deregistration delay, 300 seconds by default.',
      focus: ['Health Checks', 'Targets in Zone b (8)'],
    },
    {
      title: 'Auto Scaling follows the traffic',
      text: 'An Auto Scaling Group with a target tracking policy keeps a metric near a target, like a thermostat. With 10 instances at 90% CPU and a 50% target, it asks for about 10 × 90 ÷ 50 = 18.',
      focus: ['CloudWatch Metrics', 'Auto Scaling Group'],
      example: '10 × 90 ÷ 50 = 18 → launch 8 more',
    },
  ],
  quiz: [
    {
      question: 'A game server speaks its own protocol over TCP and players need fixed IP addresses. Which load balancer?',
      options: ['Application Load Balancer', 'Gateway Load Balancer', 'Network Load Balancer', 'Classic Load Balancer'],
      answer: 2,
      why: 'It is not HTTP, and an NLB gives one static IP per zone. An ALB only carries HTTP and its IPs can change.',
    },
    {
      question: 'Behind an NLB, zone a has 2 targets and zone b has 8. Cross-zone is off. What share of all traffic does each zone a target get?',
      options: ['25%', '10%', '6.25%', '50%'],
      answer: 0,
      why: 'Zone a\'s node gets about half the traffic and splits it over its own 2 targets: 50% ÷ 2 = 25%.',
    },
    {
      question: 'Why would you avoid sticky sessions?',
      options: ['They only work on NLBs', 'They make load uneven and tie a user to one server', 'They turn off HTTPS', 'They stop health checks'],
      answer: 1,
      why: 'A busy user stays on one target, and their session goes if that target does. A shared session store avoids both.',
    },
  ],
}

export default lesson
