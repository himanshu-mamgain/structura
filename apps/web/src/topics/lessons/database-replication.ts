import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Why keep copies',
      text: 'One database machine can die, can be too busy with reads, and can be far from some users. Replication keeps copies of the data on more machines. Reads spread over the copies, and a copy can take over if the main one dies.',
      focus: ['Primary (accepts writes)', 'Follower 1 (same region)', 'Follower 2 (other region)'],
      remember: 'Copies give you reads and survival.',
    },
    {
      title: 'One primary, many followers',
      text: 'Only one machine, the primary, accepts writes. It decides the order of changes. The followers copy that order, so they can only be a little behind, never different.',
      focus: ['Primary (accepts writes)', 'Replication Log (WAL)'],
      example: 'UPDATE users SET display_name = \'Asha K.\'\n→ log record 0/3A4F1C8',
    },
    {
      title: 'The log travels',
      text: 'The primary writes each change in a log. The sender streams it to every follower. A follower first stores the record, then replays it on its own tables. Only after the replay does a read there show the change.',
      focus: ['Replication Log (WAL)', 'Follower 1 (same region)', 'Follower 2 (other region)'],
      example: 'save at 1 ms, send at 2 ms\nFollower 1 gets it at 3 ms (1 ms away)\nFollower 2 gets it at 37 ms (35 ms away)',
    },
    {
      title: 'When is it "saved"?',
      text: 'Asynchronous: the user is told as soon as the primary has saved it. Semi-synchronous: wait for one follower to have the log. Synchronous: wait for all of them. More waiting is safer and slower.',
      focus: ['Primary (accepts writes)', 'Follower 1 (same region)', 'Follower 2 (other region)'],
      example: 'async 1 ms\nsemi-sync 4 ms (one near follower)\nsync 72 ms (2 × 35 ms for the far one + 2 ms)',
      remember: 'Semi-synchronous is the usual choice for data that matters.',
    },
    {
      title: 'Replication lag',
      text: 'A follower is always a little behind. That gap is replication lag. Far followers, busy followers and bursts of writes make it grow. If the primary writes 20 MB a second and a follower replays 15 MB a second, the backlog grows 5 MB every second.',
      focus: ['Follower 2 (other region)'],
      example: '5 MB/s × 60 s = 300 MB behind\n300 ÷ 15 = 20 seconds old',
    },
    {
      title: 'Stale reads',
      text: 'Asha saves her name, then reloads. If the read lands on a follower that has not replayed the change, she sees her old name. This breaks read-your-writes. In the example, Follower 2 shows the old name until 339 ms.',
      focus: ['Read/Write Router', 'Follower 2 (other region)', 'Users (web and mobile)'],
      example: '151 ms → Follower 2 → "Asha" (old)\n351 ms → Follower 2 → "Asha K." (new)',
    },
    {
      title: 'Fixing stale reads',
      text: 'Remember when each user last wrote. For the next 10 seconds, send that user\'s reads to the primary. Everyone else still reads from followers, so the primary is only busy for people who just wrote.',
      focus: ['Read/Write Router', 'Last-Write Tracker', 'Primary (accepts writes)'],
      remember: 'Your own recent writes read from the primary.',
    },
    {
      title: 'Failover',
      text: 'A manager checks the primary with a heartbeat every second. After 3 missed ones it decides the primary is dead. It promotes the follower with the most log, and points the router at it. Writes are down about 5 seconds.',
      focus: ['Failover Manager', 'Primary (accepts writes)', 'Follower 1 (same region)'],
      example: '3 × 1,000 ms to notice\n+ 2,000 ms to promote\n= about 5 seconds without writes',
    },
    {
      title: 'What a crash can lose',
      text: 'With asynchronous commit, the user may be told "saved" before the log has left the primary. If it dies at that moment, no follower has the change and it is lost. With semi-synchronous commit, "saved" is only sent after a follower has the log.',
      focus: ['Primary (accepts writes)', 'Replication Log (WAL)', 'Follower 1 (same region)'],
      example: 'async: "saved" at 1 ms, log sent at 2 ms\ncrash at 1.5 ms → write lost',
      remember: 'Fast writes can mean lost writes.',
    },
  ],
  quiz: [
    {
      question: 'Asha is told "saved", reloads, and sees her old name. What is the most likely cause?',
      options: ['The primary lost the write', 'Her read went to a follower that had not replayed the change yet', 'The database is using too many indexes', 'Her browser cache is full'],
      answer: 1,
      why: 'The write went to the primary, but the read went to a follower that is behind. This is replication lag, and it breaks read-your-writes.',
    },
    {
      question: 'Which commit mode loses no acknowledged write if one machine fails, without waiting for the far region?',
      options: ['Asynchronous', 'Semi-synchronous, with one nearby follower', 'Synchronous with every follower', 'None of them'],
      answer: 1,
      why: 'Semi-synchronous waits for one follower to have the log (4 ms in the example). Every acknowledged write then exists on two machines. Synchronous also works but costs 72 ms.',
    },
    {
      question: 'Your database is slow because of too many writes. Will adding followers help?',
      options: ['Yes, each follower takes a share of the writes', 'No, every follower replays every write; split the data across primaries instead', 'Yes, but only in another region', 'Only if they are synchronous'],
      answer: 1,
      why: 'Only the primary accepts writes, and each follower replays all of them. Replicas add read capacity. For writes, shard the data.',
    },
  ],
}

export default lesson
