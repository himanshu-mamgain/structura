import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Deploy is not release',
      text: 'Normally, new code goes live for everyone the moment you deploy it. If it is broken, you must deploy again to undo it. A feature flag separates the two: the code is deployed, but a setting decides who sees it.',
      focus: ['Client (User Request)', 'App Server'],
    },
    {
      title: 'A flag is an if-statement',
      text: 'The app asks "is new-checkout on for this user?" If yes, it shows the new page. If no, the old one. The answer comes from rules that a person can change from a dashboard, with no deploy.',
      focus: ['App Server', 'Flag SDK (rules in memory)'],
      example: "if (flags.isOn('new-checkout', user)) showNew()\nelse showOld()",
    },
    {
      title: 'Check inside the app',
      text: 'The SDK keeps all the rules in memory, so a check is a function call, not a network call. A network call takes about 2 ms. Twenty flags would add 40 ms to every page. Local checks take microseconds and still work if the flag service is down.',
      focus: ['Flag SDK (rules in memory)', 'Evaluator (rules + hash bucket)'],
      remember: 'Rules live in memory. Checks never leave the process.',
    },
    {
      title: 'Rules run in order',
      text: 'The first rule that matches decides: kill switch, then allow list, then a targeting rule such as country, then the percentage rollout, then the default. The kill switch is first so nothing can override an emergency off.',
      focus: ['Evaluator (rules + hash bucket)'],
    },
    {
      title: 'Give each user a bucket',
      text: 'To show a feature to 10% of users, hash the flag name and user id, and take the remainder after dividing by 10,000. That is the user\'s bucket, from 0 to 9,999. Buckets below 1,000 are in the 10%.',
      focus: ['Evaluator (rules + hash bucket)'],
      example: 'hash("new-checkout:u_2077") mod 10000 = 462 → on at 10%\nhash("new-checkout:u_1042") mod 10000 = 6245 → off',
    },
    {
      title: 'Same user, same answer',
      text: 'A hash always gives the same number for the same text. So every server agrees on each user, with no shared list. Raising 10% to 25% never switches anyone off, because buckets below 1,000 are also below 2,500.',
      example: '100k users: 10,045 on at 10%, 25,018 at 25%.\nAll 10,045 stay on.',
      remember: 'Include the flag name in the hash, so each flag has its own group.',
    },
    {
      title: 'Changing a flag',
      text: 'The owner changes the flag in the dashboard. The flag service checks it, saves a new version, and writes who changed what in the audit log. Then it tells the servers.',
      focus: ['Admin Dashboard (flag owner)', 'Flag Service (control plane)', 'Flag Store (database)', 'Audit Log'],
    },
    {
      title: 'Push beats polling',
      text: 'With polling, servers ask for changes every 30 s, so a change can be 30 s late. With push, the service sends each change down an open connection in about 0.5 s. For a kill switch, that gap is a lot of failed requests.',
      focus: ['Update Stream (SSE push)', 'Flag SDK (rules in memory)'],
      example: '5,000 req/s × 10% on × 0.5 s = 250 bad requests\n5,000 req/s × 10% on × 30 s = 15,000',
    },
    {
      title: 'Clean up old flags',
      text: 'Every flag is another code path to test. When a feature is at 100%, delete the flag and the old code. Give each flag an owner and an expiry date.',
      remember: 'A flag is a loan, not a gift.',
    },
  ],
  quiz: [
    {
      question: 'Why does the SDK keep the rules in memory instead of asking the flag service on each check?',
      options: ['To save disk space', 'A check takes microseconds and still works if the service is down', 'Flags never change', 'So users cannot see the rules'],
      answer: 1,
      why: 'A network call costs about 2 ms, so 20 flags add 40 ms. Local checks are fast and survive an outage.',
    },
    {
      question: 'You raise a rollout from 10% to 25%. What happens to users who already had the feature?',
      options: ['Half of them lose it', 'They all keep it', 'They are chosen again at random', 'It depends on the server'],
      answer: 1,
      why: 'Buckets below 1,000 are also below 2,500, so the 10% group is inside the 25% group.',
    },
    {
      question: 'A bad release is on for 10% of 5,000 requests a second. Compared with push, how much longer is the damage with a 30 s poll?',
      options: ['About the same', 'Twice as long', 'Up to 60 times longer (30 s vs 0.5 s)', '3 times longer'],
      answer: 2,
      why: '30 s ÷ 0.5 s = 60. That is 15,000 bad requests instead of 250.',
    },
  ],
}

export default lesson
