import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Names for people, numbers for computers',
      text: 'Computers find each other by IP address, like 203.0.113.10. People remember names, like www.shop-example.com. DNS, the Domain Name System, turns the name into the number. It is the phone book of the internet.',
      focus: ['Browser', 'Origin Server'],
    },
    {
      title: 'First, ask close to home',
      text: 'The Browser checks its own cache first. If it has no answer, the OS Stub Resolver asks a Recursive Resolver. That is a server run by your internet provider or a public service like 8.8.8.8.',
      focus: ['Browser', 'OS Stub Resolver', 'Recursive Resolver'],
      example: 'browser cache → OS cache → resolver cache',
    },
    {
      title: 'The resolver does the walking',
      text: 'If the Recursive Resolver has no answer, it walks a tree of servers. It asks the Root Server first. The root does not know the IP, but it knows who runs .com, so it points the resolver there.',
      focus: ['Recursive Resolver', 'Root Server'],
    },
    {
      title: 'TLD, then authoritative',
      text: 'The TLD Server (top-level domain, like .com) knows which servers belong to each domain under it. The Authoritative Server is the last stop. It holds the real records in its Zone Database and gives the final answer.',
      focus: ['TLD Server', 'Authoritative Server', 'Zone Database'],
      example: '.com server → "ask ns1.shop-dns.net"\nns1 → "www is 203.0.113.10"',
    },
    {
      title: 'What a cold lookup costs',
      text: 'Each hop is a round trip. Say the device to resolver takes 8 ms, then root 20 ms, TLD 30 ms and authoritative 40 ms. A full lookup adds them all up before the page can even start.',
      example: '8 + 20 + 30 + 40 = 98 ms',
      remember: 'A cold DNS lookup is about 100 ms.',
    },
    {
      title: 'Caching makes it fast',
      text: 'The Recursive Resolver saves each answer in its Resolver Cache. Millions of users share it. A cached answer takes only the 8 ms to reach the resolver. A browser cache takes 0 ms.',
      focus: ['Recursive Resolver', 'Resolver Cache'],
      example: 'cold: 98 ms\nresolver has answer: 8 ms\nbrowser has answer: 0 ms',
    },
    {
      title: 'TTL: how long to keep it',
      text: 'Every answer has a TTL, time to live, in seconds. Caches must throw the answer away after that time. With a TTL of 300 s, one resolver asks the authoritative server at most 12 times an hour.',
      focus: ['Resolver Cache', 'Authoritative Server'],
      example: '3600 s ÷ 300 s = 12 queries an hour\n3600 s ÷ 60 s = 60 queries an hour',
    },
    {
      title: 'The price of caching',
      text: 'If the owner moves the site to a new IP, caches keep the old one until the TTL ends. With a TTL of 1 day, some users can reach the old server for a full day. So lower the TTL before a planned move.',
      remember: 'Short TTL: fast changes, more queries. Long TTL: the opposite.',
    },
    {
      title: 'Failover with DNS',
      text: 'A Health Checker tests each server. When one dies, it changes the record in the Zone Database so the answers point to a healthy server. Users follow after at most one TTL.',
      focus: ['Health Checker', 'Zone Database'],
      example: 'check every 10 s, 3 failures = 30 s\n+ TTL 60 s ≈ 90 s to fail over',
    },
  ],
  quiz: [
    {
      question: 'Who actually walks from the root to the authoritative server?',
      options: ['The browser', 'The Recursive Resolver', 'The Root Server', 'The Origin Server'],
      answer: 1,
      why: 'The resolver asks each server in turn and follows the referrals. Root and TLD servers only point to the next server.',
    },
    {
      question: 'A record has a TTL of 3600 s. You change its IP now. How long can some users still see the old IP?',
      options: ['0 seconds', 'Up to 1 hour', 'Up to 1 minute', 'Forever'],
      answer: 1,
      why: 'A cache may keep the old answer until its TTL runs out, so the worst case is the full 3600 s, which is 1 hour.',
    },
    {
      question: 'A resolver asks a name once a second. The TTL is 60 s. How often does it reach the authoritative server?',
      options: ['About once a second', 'About 60 times an hour', 'About once an hour', 'Never'],
      answer: 1,
      why: 'Each answer is reused for 60 s, so the resolver refreshes it once a minute: 3600 ÷ 60 = 60 times an hour.',
    },
  ],
}

export default lesson
