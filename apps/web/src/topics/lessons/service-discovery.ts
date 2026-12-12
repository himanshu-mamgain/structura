import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Addresses keep changing',
      text: 'In the cloud, a service runs as many copies, called instances. Instances start, stop and move all day, so their addresses change. A caller can\'t keep one fixed address in a config file.',
      focus: ['Checkout Service', 'Payments 1', 'Payments 2', 'Payments 3'],
      example: 'Payments: 3 instances today, 30 at sale time',
    },
    {
      title: 'A phone book for services',
      text: 'Service discovery fixes this. Each instance writes its address in a service registry when it starts. A caller asks for "payments" by name and gets the addresses of the live instances.',
      focus: ['Payments 1', 'Payments 2', 'Payments 3', 'Service Registry'],
    },
    {
      title: 'Leases and heartbeats',
      text: 'An entry in the registry is a lease: a promise to renew. Each instance sends a small heartbeat to renew it. If the heartbeats stop, the lease runs out and the registry deletes the entry.',
      focus: ['Payments 2', 'Service Registry'],
      example: 'Lease 30 s ÷ 3 = a heartbeat every 10 s\n3 instances ÷ 10 s = 0.3 heartbeats a second',
      remember: 'Three heartbeats per lease: one lost packet removes nobody.',
    },
    {
      title: 'Client-side lookup',
      text: 'In client-side discovery, the caller keeps a copy of the list in memory and picks an instance itself. A watch from the registry updates the copy in about 1 second. Lookups never leave the process.',
      focus: ['Checkout Service', 'Resolver Cache', 'Service Registry'],
    },
    {
      title: 'Server-side lookup and DNS',
      text: 'In server-side discovery, the caller talks to one fixed address, like a load balancer or a Kubernetes Service, and that picks the instance. DNS works the same way, but callers keep each answer for its TTL, so news travels slowly.',
      focus: ['Checkout Service', 'DNS Record', 'Service Registry'],
      example: 'DNS TTL 30 s: a caller may use an old answer for 30 s',
    },
    {
      title: 'Alive is not working',
      text: 'A heartbeat only shows that the process is running. A hung instance can keep sending heartbeats while every request fails. So a Health Checker also calls /health, and removes an instance after a few failures.',
      focus: ['Health Checker', 'Payments 2'],
      example: 'Probe every 5 s, 2 fails in a row = 10 s',
      remember: 'Heartbeat: "I\'m running." Probe: "I work."',
    },
    {
      title: 'The bad window',
      text: 'When an instance dies, it stays in the list for a while. The bad window is the time to notice, plus the time for callers to hear. During it, calls to that instance fail.',
      focus: ['Service Registry', 'Resolver Cache', 'Checkout Service'],
      example: 'Crash, 30 s lease, 1 s push = 31 s\n1k calls/s × 31 s ÷ 3 instances ≈ 10.3k failed calls',
    },
    {
      title: 'Stop politely',
      text: 'When you deploy, don\'t wait for a lease to expire. The instance deregisters first, then keeps serving for a few seconds to finish calls on the way. With a watch, nobody loses a call.',
      focus: ['Payments 2', 'Service Registry'],
    },
    {
      title: 'Cache and retry',
      text: 'The registry must not be a single point of failure. Callers keep their cached list when it is down, put a failing instance aside for a few seconds, and retry on another one.',
      focus: ['Resolver Cache', 'Registry Store'],
    },
  ],
  quiz: [
    {
      question: 'Why do instances send heartbeats to the registry?',
      options: ['To save disk space', 'To renew their lease, so a dead instance is deleted when the heartbeats stop', 'To pick the load balancer', 'To encrypt traffic'],
      answer: 1,
      why: 'No heartbeat means the lease runs out, and the registry removes the entry.',
    },
    {
      question: 'An instance hangs but its heartbeat thread keeps running. What finds it?',
      options: ['The lease alone', 'Nothing can', 'A health probe that calls /health', 'More instances'],
      answer: 2,
      why: 'The heartbeat shows the process is alive. Only a probe shows that requests really work.',
    },
    {
      question: 'Why can DNS-based discovery be slow to remove a dead instance?',
      options: ['DNS cannot hold more than one address', 'Callers cache each answer until its TTL ends', 'DNS needs a lease', 'DNS only works on phones'],
      answer: 1,
      why: 'A caller can keep using an old answer for the whole TTL, 30 s in the example.',
    },
  ],
}

export default lesson
