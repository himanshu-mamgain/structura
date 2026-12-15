import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'A like is just plus one',
      text: 'A like button looks easy: add 1 to a number. For most posts, one database row is fine. The trouble starts when one post gets thousands of likes every second. Everyone wants the same row at the same moment.',
      focus: ['Client (taps like, opens post)', 'Like and Count API', 'Counter Shards (N rows per post)'],
      example: 'UPDATE posts\nSET like_count = like_count + 1\nWHERE id = \'p_9001\'',
    },
    {
      title: 'One row, one at a time',
      text: 'A database lets one update change a row at a time. Each update holds the row\'s lock for about 2 ms. So one row can take 500 updates a second, and a bigger server does not help. The rest of the likes wait in a queue until the app gives up.',
      focus: ['Counter Shards (N rows per post)'],
      example: '1 ÷ 0.002 s = 500 updates a second\n5,000 likes a second = 10× too many',
      remember: 'The limit is the row, not the machine.',
    },
    {
      title: 'Split the count into shards',
      text: 'A sharded counter keeps one count in many rows. Each like adds 1 to a random row. To read the count, add all the rows. With 100 shards, 5,000 likes a second is only about 50 a second per row.',
      focus: ['Like and Count API', 'Counter Shards (N rows per post)'],
      example: '5,000 ÷ 100 = 50 a second a row\nread = SUM of 100 rows',
    },
    {
      title: 'Random is not even',
      text: 'At 50,000 likes a second, 100 shards should get 500 each, which is exactly the limit. Random luck makes some shards busier. In the test the busiest got 576, so 41 shards were over. With 1,000 shards, the busiest got only 76.',
      focus: ['Counter Shards (N rows per post)'],
      remember: 'Plan for 2× the peak, not exactly the peak.',
    },
    {
      title: 'Buffer in Redis',
      text: 'Another way is to count in Redis first. INCR adds 1 in memory, and one Redis node does about 100k of them a second. Every few seconds the flusher writes the total to the database in one update. That is 1 write every 5 seconds instead of 50,000 a second.',
      focus: ['Counter Buffer (Redis INCR)', 'Flusher (every few seconds)', 'Counter Shards (N rows per post)'],
      example: '50,000 × 5 s = 250,000 added at once',
    },
    {
      title: 'What if Redis dies?',
      text: 'Likes in Redis that were not flushed are gone. If Redis dies at 47.5 s and the last flush was at 45 s, you lose 2.5 s of likes. At 50,000 a second, that is 125,000. A flush every 30 s would lose 875,000.',
      focus: ['Counter Buffer (Redis INCR)', 'Flusher (every few seconds)'],
      example: '(47.5 − 45) × 50,000 = 125,000',
    },
    {
      title: 'Keep the truth in a table',
      text: 'Each like is also a row in a table with the key (post, user). A second tap from the same user adds nothing, so retries are safe. Every night a job counts the table and fixes the counter. The counter is fast. The table is right.',
      focus: ['Likes Table (one row per user and post)', 'Reconciler (nightly recount)'],
      example: 'INSERT ... ON CONFLICT DO NOTHING\n0 rows inserted → do not count',
    },
    {
      title: 'Counting different viewers',
      text: 'Views count each person once. Remembering every viewer costs a lot: 1 million viewers × 8 bytes is 8 MB for one post. A HyperLogLog does it in 12 KB with about 1% error. It remembers only the longest run of leading zeros in each hashed viewer.',
      focus: ['View Counter (HyperLogLog)'],
      example: 'PFADD views:p_9001 u_48213\nPFCOUNT views:p_9001 → 989,240\n(true: 1,000,000)',
      remember: 'Exact for likes in the end. Approximate for views.',
    },
  ],
  quiz: [
    {
      question: 'Why can one database row not take 5,000 likes a second?',
      options: ['The disk is too small', 'Each update holds the row lock about 2 ms, so a row does about 500 a second', 'Likes must be sorted first', 'Databases ignore repeated updates'],
      answer: 1,
      why: 'One update at a time per row, 2 ms each: 1 ÷ 0.002 = 500 a second. More hardware does not remove the lock.',
    },
    {
      question: 'A post has 100 counter shards. How is its like count read?',
      options: ['Read the first shard', 'Add all 100 rows', 'Read a random shard', 'Count the likes table every time'],
      answer: 1,
      why: 'The count is split over the rows, so the total is their sum. A 1-second cache stops this from running on every view.',
    },
    {
      question: 'Redis buffers likes and is flushed every 30 s. It dies. What is lost?',
      options: ['Nothing, Redis always saves', 'Only the likes since the last flush', 'All likes ever', 'Only the views'],
      answer: 1,
      why: 'Flushed likes are in the database. The ones since the last flush were only in memory. The likes table still has them, so the nightly recount repairs the counter.',
    },
  ],
}

export default lesson
