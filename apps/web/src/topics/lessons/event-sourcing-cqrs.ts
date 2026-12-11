import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Save the change, not the result',
      text: 'Most apps keep only the latest value: the balance is 12,400. The old value is gone, and so is the reason it changed. Event sourcing keeps every change instead.',
      focus: ['Event Store (append-only)'],
      example: 'deposited 5,000\nwithdrew 3,000\nwithdrew 1,200',
    },
    {
      title: 'State is the sum of events',
      text: 'An event is a fact that already happened, such as MoneyWithdrawn ₹3,000. To get the balance, you add up the events of one account. Events are only added, never edited.',
      focus: ['Event Store (append-only)', 'Command Service'],
      remember: 'Current state = all events added up.',
    },
    {
      title: 'Commands are requests',
      text: 'A command says "please do this". The Command Service loads the account, checks the rules and either writes a new event or refuses. A refused command writes nothing.',
      focus: ['Client App', 'Command Service'],
      example: 'Withdraw ₹20,000 from ₹12,400 → refused',
    },
    {
      title: 'Two writers, one winner',
      text: 'Each append says which version it expects. Two phones both expect version 230, but only one insert to version 231 can succeed. The other reloads and decides again.',
      focus: ['Version matches?', 'Event Store (append-only)'],
      example: 'INSERT … version 231  ✓\nINSERT … version 231  ✗ duplicate key',
      remember: 'Check the version on every append.',
    },
    {
      title: 'Snapshots: skip the old events',
      text: 'An account with 230 events means 230 reads for every command. A snapshot saves the state at version 200. Now you load it plus 30 events.',
      focus: ['Snapshot Store', 'Command Service'],
      example: '230 reads → 1 snapshot + 30 events',
    },
    {
      title: 'CQRS: split writes and reads',
      text: 'CQRS means command query responsibility segregation. Writes go to one model that checks rules. Reads go to another model built to answer one screen fast, such as a table of balances.',
      focus: ['Command Service', 'Query Service', 'Read DB (balance view)'],
    },
    {
      title: 'The projector builds the read side',
      text: 'New events travel on the bus to a projector. It updates the read table, one event at a time. The bus can repeat a message, so the update checks the version.',
      focus: ['Event Bus (Kafka)', 'Projector', 'Read DB (balance view)'],
    },
    {
      title: 'Reads can be a moment late',
      text: 'The read table follows the events a little later. If the projector is 2 s behind, a read right after a write shows the old balance. This is eventual consistency.',
      focus: ['Projector', 'Query Service'],
      remember: 'Writes are exact. Reads catch up.',
    },
    {
      title: 'Replay: make the view again',
      text: 'The events are the truth, so any read table can be deleted and rebuilt. 1.2 billion events at 50k a second take 24k seconds, about 6.7 hours. Eight readers in parallel need about 50 minutes.',
      focus: ['Replay Job (rebuild)', 'Event Store (append-only)'],
      example: '1.2 billion ÷ 50k = 24k s',
    },
  ],
  quiz: [
    {
      question: 'Two phones withdraw from the same account at the same moment. What stops a lost update?',
      options: ['A bigger server', 'The append names the version it expects, and only one insert for that version can succeed', 'The Read DB locks the row', 'Kafka orders the commands'],
      answer: 1,
      why: 'The unique key on (stream_id, version) lets one writer in. The other gets a conflict, reloads and decides again.',
    },
    {
      question: 'A user withdraws money and reads the balance at once. It still shows the old amount. Why?',
      options: ['The event was lost', 'The write failed', 'The projector has not yet applied the event to the read table', 'Snapshots are off'],
      answer: 2,
      why: 'The read side follows the events a little later. The write is safe in the Event Store. Return the new balance from the command, or wait for the version.',
    },
    {
      question: 'A bug put a wrong total in the read table. What is the right fix?',
      options: ['Edit the events', 'Fix the projector code and replay the events', 'Delete the account', 'Turn off snapshots'],
      answer: 1,
      why: 'Events are never edited. The read table is derived, so you fix the code and rebuild it from the events.',
    },
  ],
}

export default lesson
