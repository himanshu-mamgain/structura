import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Numbers with a time',
      text: 'A server reports its CPU use every 10 seconds. One reading is a sample: a time and a number. All the samples of one metric with the same labels make a series. Change one label, such as the host, and it is a new series.',
      focus: ['Metrics Agent (scrapes each host)'],
      example: 'cpu_usage{host="web-17", service="checkout"}\n1765000000 → 37',
    },
    {
      title: 'Why not a normal table?',
      text: '2,000 hosts send 100 metrics each every 10 seconds. That is 200k series and 20k samples a second, or 1.728 billion a day. A normal table would grow by tens of billions of rows a month, and every insert changes an index in the middle.',
      focus: ['Ingest Gateway (route by series hash)'],
      example: '200,000 ÷ 10 s = 20,000 a second\n× 86,400 = 1.728 billion a day',
      remember: 'Metrics only grow at the end. Use that.',
    },
    {
      title: 'Log first, memory second',
      text: 'Each sample is added to the end of a write-ahead log, a file that survives a crash. Then it goes into the head block, the last 2 hours held in memory. Both are appends, so both are fast. After a crash, the node replays the log.',
      focus: ['Write-Ahead Log (append only)', 'Head Block (last 2 hours, in memory)'],
      remember: 'One series always goes to the same node.',
    },
    {
      title: 'Store only the surprise',
      text: 'A raw sample is 16 bytes. But the gap between times is nearly always 10 seconds, and values change little. Gorilla compression stores a repeated gap in 1 bit and a repeated value in 1 bit. The simulator measures 4.5 bits a sample for whole numbers.',
      focus: ['Head Block (last 2 hours, in memory)'],
      example: '128 bits raw → 4.5 bits\n28× smaller\n27.6 GB a day → 0.98 GB',
    },
    {
      title: 'Finding series with labels',
      text: 'A query names labels, not ids. The label index keeps, for each label, a sorted list of the series that have it. To match two labels, the database walks two sorted lists once and keeps the ids in both.',
      focus: ['Label Index (label to series ids)', 'Query Engine (range queries)'],
      example: 'service="checkout" → 100 ids\nregion="ap-south-1" → 40k ids\nboth → the overlap',
    },
    {
      title: 'Blocks that never change',
      text: 'Every 2 hours the head block is written to disk as a block. A block is never edited again, so it is easy to copy, cache and delete. A compactor merges small blocks into bigger ones. Deleting old data means deleting a file.',
      focus: ['Head Block (last 2 hours, in memory)', 'Block Store (immutable 2-hour blocks)', 'Compactor, Downsampler and Retention'],
      example: '144 million samples × 0.57 B ≈ 81.5 MB a block',
    },
    {
      title: 'Roll up old data',
      text: 'Nobody needs 10-second detail from last spring. The downsampler turns each hour into one point with min, max, sum and count. A year of rollups for 200k series is 56 GB. A year of raw data is 357 GB.',
      focus: ['Compactor, Downsampler and Retention', 'Block Store (immutable 2-hour blocks)'],
      example: '200,000 × 8,760 h × 32 B = 56.1 GB',
      remember: 'Keep sum and count, never the average.',
    },
    {
      title: 'The cardinality trap',
      text: 'Cardinality is the number of different series. Add a user_id label with 50k users on 20 API hosts and you add 1 million series. At about 3 KB each, memory grows from 600 MB to 3.6 GB. Labels must have few, known values.',
      focus: ['Label Index (label to series ids)', 'Head Block (last 2 hours, in memory)'],
      example: '200k + 1 million = 1.2 million series\n× 3 KB = 3.6 GB',
      remember: 'User ids belong in logs, not labels.',
    },
    {
      title: 'When a node dies',
      text: 'With one copy, the node replays its log, but it is down for 5 minutes. At 40k samples a second that is 12 million samples lost. With a second copy on a Replica Node, writes and queries move over and nothing is lost. The price is double the disk.',
      focus: ['Replica Node (second copy)', 'Ingest Gateway (route by series hash)'],
      example: '40,000 × 300 s = 12,000,000 lost (1 copy)',
    },
  ],
  quiz: [
    {
      question: 'Why does a time series database write a sample to a log before memory?',
      options: ['Memory is slow', 'The log survives a crash, so memory can be rebuilt', 'The log makes queries faster', 'Memory cannot hold samples'],
      answer: 1,
      why: 'Memory is lost when a node crashes. The append-only log is cheap to write and is replayed on restart to rebuild the head block.',
    },
    {
      question: 'A team adds a request_id label to a metric. What goes wrong?',
      options: ['Samples get larger', 'Every request makes a new series, so memory and the index explode', 'Queries stop using time', 'Compression gets better'],
      answer: 1,
      why: 'Each different label value is a new series, and each costs memory and an index entry. Request ids are unbounded, so the series count grows without limit.',
    },
    {
      question: 'Hour A has 10 samples averaging 20. Hour B has 2 samples averaging 80. What should a rollup store to get the right 12-sample average?',
      options: ['Only the average', 'Min and max', 'Sum and count', 'The last value'],
      answer: 2,
      why: 'Sum (360) ÷ count (12) = 30. The average of the two averages would be 50, which is wrong.',
    },
  ],
}

export default lesson
