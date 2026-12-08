import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'What "trending" means',
      text: 'An app wants a box with the 10 hashtags used most in the last hour. Posts arrive at about 3,472 a second. You can\'t keep one exact count for every different tag on every machine. There can be 5 million tags, which is about 320 MB.',
      focus: ['Client (posts and reads)', 'Post and Trending API', 'Event Stream (Kafka)'],
      example: '300 million posts ÷ 86,400 s\n≈ 3,472 a second',
    },
    {
      title: 'A grid of counters',
      text: 'A count-min sketch is a grid with d rows and w columns, all 0. To add a tag, hash it once per row and add 1 to that counter. The grid has a fixed size, however many tags you see.',
      focus: ['Counter Workers', 'Count-Min Sketch (d × w counters)'],
      example: 'd = 4, w = 1,000\n4 × 1,000 counters = 16 KB',
    },
    {
      title: 'Read the smallest',
      text: 'To ask how many times a tag was used, read its d counters and take the smallest. Other tags share counters, so each one is at least the true count. The smallest has the least company.',
      focus: ['Count-Min Sketch (d × w counters)'],
      example: '#worldcup: 19,281, 19,302, 19,286, 19,297\nestimate = 19,281 (true: 19,273)',
      remember: 'It can guess too high. It never guesses too low.',
    },
    {
      title: 'A list of K candidates',
      text: 'A sketch answers for a tag you name, but it can\'t list tags. So each worker keeps a small heap of the K best tags. After each post, it reads the tag\'s estimate and keeps the tag only if it is among the best K.',
      focus: ['Counter Workers', 'Top-K Heap (K candidates)'],
      example: 'K = 10\nmemory = the sketch + 10 tags',
    },
    {
      title: 'Split by hashtag',
      text: 'Kafka sends every post with the same tag to the same worker. Then no tag\'s count is split over workers. The merger just joins the workers\' lists and keeps the 10 biggest. In the test, this found all 10 true tags and was at most 10 too high.',
      focus: ['Event Stream (Kafka)', 'Counter Workers', 'Merger (every 10 s)'],
      example: 'hash("#worldcup") mod 4 = 3\nall its posts go to worker 3',
    },
    {
      title: 'Random split loses counts',
      text: 'If posts are split at random, each worker sees part of every tag. A worker may drop a tag from its list, so its share is lost when lists are merged. With flat tags, one tag came out 242 too low. Adding the sketches cell by cell never lost a count.',
      focus: ['Merger (every 10 s)', 'Count-Min Sketch (d × w counters)'],
      remember: 'Add the sketches. Don\'t only merge the lists.',
    },
    {
      title: 'How wide?',
      text: 'The error is at most (e ÷ w) × N, with a probability that grows with d. At w = 50, only 1 of the true top 10 was found. At w = 200 all 10 were found, and the largest overcount fell from 563 to 106 at w = 1,000.',
      focus: ['Count-Min Sketch (d × w counters)'],
      example: 'w = e ÷ ε = 2.718 ÷ 0.0001\n= 27,183 columns',
    },
    {
      title: 'Serve it, then check it',
      text: 'The merger writes the top 10 to Redis every 10 seconds, so a read is one lookup. Each hour, a batch job recounts the same posts exactly and fixes the list. For "the last hour", keep one sketch per minute and delete the oldest.',
      focus: ['Merger (every 10 s)', 'Top-K Cache (Redis)', 'Batch Recount (hourly)', 'Exact Counts (columnar store)'],
      example: '60 sketches × 544 KB\n≈ 33 MB a worker',
      remember: 'Fast and approximate now, exact later.',
    },
  ],
  quiz: [
    {
      question: 'A count-min sketch gives an estimate for a tag. How does it compare with the true count?',
      options: ['Always equal', 'Never lower, sometimes higher', 'Never higher, sometimes lower', 'Random either way'],
      answer: 1,
      why: 'Each counter holds the tag\'s own count plus other tags that share it. So every counter is at least the true count, and the smallest is the closest.',
    },
    {
      question: 'Why does each worker also keep a list of K candidate tags?',
      options: ['To make the sketch exact', 'Because a sketch can\'t list its tags, only answer for one you name', 'To delete old posts', 'To split the stream'],
      answer: 1,
      why: 'The sketch stores counters, not tag names. The heap remembers which K tags had the highest estimates.',
    },
    {
      question: 'Posts are split at random across 4 workers. What is the safe way to merge?',
      options: ['Add the top-K lists', 'Take the longest list', 'Add the sketches cell by cell', 'Use the first worker only'],
      answer: 2,
      why: 'A worker that dropped a tag from its list adds nothing for it, so list merging loses counts. Sketches are just counters, and adding them gives the sketch of the whole stream.',
    },
  ],
}

export default lesson
