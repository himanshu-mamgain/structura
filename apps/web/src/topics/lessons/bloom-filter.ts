import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'The question that costs too much',
      text: 'A sign-up form asks "is this username taken?" on every key press. Most names are free, so most answers are "no". Each "no" still reads the database. A bot sending random names can overload it.',
      focus: ['Client (GET /users/:name)', 'API Server', 'Users Table (Postgres)'],
      example: '20k unknown names = 20k database reads',
    },
    {
      title: 'A bit array and k hashes',
      text: 'A Bloom filter is an array of bits, all 0 at first. To add a name, hash it k times. Each hash gives a position. Set those k bits to 1. It stores no names, only bits.',
      focus: ['Hash Functions (k of them)', 'Bloom Filter (bit array)'],
      example: 'add vikram48213 (m = 32, k = 3)\npositions: 17, 6, 27 → set to 1',
    },
    {
      title: 'Definitely not, or maybe',
      text: 'To check a name, hash it and read the k bits. If any bit is 0, the name was never added: definitely not. If all are 1, it is maybe, because other names may have set those bits.',
      focus: ['All k bits set?', 'Not Found (no DB read)'],
      example: 'ghost7731 → bits 30, 25, 20\nbit 30 is 0 → definitely not',
      remember: 'A 0 is proof. A 1 is only a hint.',
    },
    {
      title: 'Maybe goes to the database',
      text: 'On "maybe", the API asks the database, which knows for sure. If the name exists, you get "found". If not, that was a false positive: one wasted read, but the answer is still right.',
      focus: ['All k bits set?', 'Users Table (Postgres)', 'Found (row exists)'],
      example: 'guest114 → bits 27, 6, 17, all 1\ndatabase: 0 rows → not found',
    },
    {
      title: 'How wrong, and how big',
      text: 'The false positive rate is (1 − e^(−kn/m))^k. With 10 bits a name and 7 hashes it is about 0.82%. We measured 168 wrong out of 20k, which is 0.84%. For 10 million names that is about 12 MB.',
      focus: ['Bloom Filter (bit array)'],
      example: '100k names × 10 bits = 1 million bits\n= 125,000 bytes, k = 7 → 0.82%',
      remember: 'More bits a key means fewer false positives.',
    },
    {
      title: 'Picking k',
      text: 'Too few hashes waste bits. Too many fill the array with 1s. The best k is about 0.69 × (bits per name). At 10 bits, k = 7 gave 0.84% but k = 11 gave 1.2%.',
      focus: ['Hash Functions (k of them)'],
      example: 'k = (m ÷ n) × ln 2\n= 10 × 0.693 ≈ 7',
    },
    {
      title: 'You can\'t delete',
      text: 'Many names share the same bits, so you can\'t clear a name\'s bits. A deleted user still says "maybe" until the nightly rebuild. The Filter Builder rereads the table and makes a fresh filter.',
      focus: ['Filter Builder (nightly job)', 'Filter Snapshot (file in object storage)'],
    },
    {
      title: 'Always add new names',
      text: 'If a sign-up skips the filter, the new user has no bits set. The filter says "definitely not", and the API wrongly returns 404 for a real user. It is the one way to get a wrong "not found". Set the bits on every sign-up.',
      focus: ['Bloom Filter (bit array)', 'Not Found (no DB read)'],
      remember: 'Every insert must also add to the filter.',
    },
  ],
  quiz: [
    {
      question: 'The filter says "definitely not" for a username. What does that tell you?',
      options: ['It may exist; check the database', 'It was never added: it does not exist', 'The filter is full', 'The hashes collided'],
      answer: 1,
      why: 'Adding a name sets all its bits to 1, and bits are never cleared. A 0 means the name was never added.',
    },
    {
      question: 'You need 1% false positives for 10 million names. About how much memory?',
      options: ['120 KB', '1.2 MB', '12 MB', '1.2 GB'],
      answer: 2,
      why: 'About 9.6 bits a name × 10 million = 96 million bits, which is 12 million bytes.',
    },
    {
      question: 'A user is deleted. What does the filter say for their name?',
      options: ['Definitely not, at once', 'Maybe, until the filter is rebuilt', 'An error', 'Found'],
      answer: 1,
      why: 'You can\'t clear bits, because other names share them. The database then finds no row, so the final answer is still correct.',
    },
  ],
}

export default lesson
