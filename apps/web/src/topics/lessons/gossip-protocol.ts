import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Who is alive right now?',
      text: 'A cluster has many machines. Each one must know which others are alive, so it sends work only to healthy ones. Doing this with one central server is risky: if that server dies, nobody knows.',
      focus: ['Client (App Request)', 'Node 1'],
    },
    {
      title: 'Everyone pings everyone',
      text: 'The simple way is for every node to ping every other node. It works, but the cost grows with the square of the cluster size.',
      example: '100 nodes: 100 × 99 = 9,900 messages\n1,000 nodes: 999,000 messages',
    },
    {
      title: 'Gossip: tell a few random friends',
      text: 'Each round, a node that knows some news tells a few random peers. They tell a few more. Like an office rumour, the news spreads fast without any boss.',
      focus: ['Rumor Buffer (piggyback)', 'Node 2', 'Node 3'],
      example: 'Round 0: 1 node knows. Round 1: 4. Round 2: 14. Round 3: 45.',
      remember: 'Ten times more nodes costs about one more round.',
    },
    {
      title: 'Joining the cluster',
      text: 'A new node only needs one address: the seed. The seed gives it the member list and starts the news about the newcomer. Within about 7 rounds all 100 nodes know it.',
      focus: ['Node 4 (the one that changes)', 'Seed Node (join point)', 'Member List (per node)'],
    },
    {
      title: 'Ping one node a second',
      text: 'To find dead nodes, SWIM has each node ping one member every second. That is only one ping and one reply per node, so the cost per node stays the same in a big cluster.',
      focus: ['Failure Detector (ping)', 'Node 1'],
      example: '100 nodes: about 200 messages a second\nEveryone pings everyone: 9,900',
    },
    {
      title: 'Ask helpers before you decide',
      text: 'If a ping gets no reply, the problem may be only the path. So the node asks 3 helpers to ping the target. If any helper gets a reply, the target is fine.',
      focus: ['Failure Detector (ping)', 'Node 2', 'Node 3', 'Node 4 (the one that changes)'],
      remember: 'One missed ping is not a death.',
    },
    {
      title: 'Suspect, then dead',
      text: 'If nobody gets a reply, the node is marked suspect, not dead. A timer starts. A live node can still say "I am here". If the timer ends in silence, the node is declared dead.',
      focus: ['Suspicion Timer', 'Member List (per node)'],
      example: 'Timer = 4 × max(1, log10(100 + 1)) × 1 s = about 8 s',
    },
    {
      title: 'The incarnation number',
      text: 'A suspect node fights back by raising its own incarnation number from 1 to 2 and spreading "alive, incarnation 2". The higher number beats the old rumour, so a slow node is not mistaken for a dead one.',
      focus: ['Node 4 (the one that changes)', 'Rumor Buffer (piggyback)'],
    },
    {
      title: 'What gossip is not for',
      text: 'For a moment, two nodes can disagree about who is alive. That is fine for health and membership. It is not fine for money or locks. For those, use consensus such as Raft.',
    },
  ],
  quiz: [
    {
      question: 'A cluster grows from 100 to 1,000 nodes. About how many more gossip rounds does a fact need to reach everyone?',
      options: ['About 10 times more', 'About 1 more round', 'The same number of rounds exactly', '100 times more'],
      answer: 1,
      why: 'The number of nodes that know grows by a factor each round, so the rounds grow with log n. In the simulator it went from 7 to 8 rounds.',
    },
    {
      question: 'Node 1 pings Node 4 and gets no reply. What does SWIM do next?',
      options: ['Declare Node 4 dead at once', 'Ignore it', 'Ask helper nodes to ping Node 4, then suspect it if they fail too', 'Restart the cluster'],
      answer: 2,
      why: 'One missed ping may be a bad path. Helpers use other paths, and only if they fail too is Node 4 marked suspect.',
    },
    {
      question: 'What lets a slow but alive node clear a suspect rumour about itself?',
      options: ['A higher incarnation number', 'A bigger timeout on the seed', 'Restarting every node', 'A new leader election'],
      answer: 0,
      why: 'Only the node itself can raise its incarnation. "Alive, incarnation 2" beats "suspect, incarnation 1" on every node that hears both.',
    },
  ],
}

export default lesson
