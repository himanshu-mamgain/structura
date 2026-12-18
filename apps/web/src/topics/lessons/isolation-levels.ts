import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Two transactions at once',
      text: 'A database runs many transactions at the same time. The isolation level decides how much one sees of the others\' work. Stricter levels are safer but wait or retry more.',
      focus: ['Transaction T1', 'Transaction T2', 'Isolation Level?'],
    },
    {
      title: 'Versions, not overwrites',
      text: 'With MVCC, an UPDATE writes a new version of the row and keeps the old one. Each reader uses a snapshot to pick the newest version it is allowed to see. Readers never wait for writers.',
      focus: ['MVCC Snapshot', 'Row Versions (old and new)'],
    },
    {
      title: 'Dirty read',
      text: 'T1 sets a balance from ₹500 to ₹0 but hasn\'t committed. T2 reads ₹0. Then T1 rolls back: T2 acted on a value that never existed. Read Committed stops this.',
      focus: ['Transaction T2', 'Row Versions (old and new)'],
      example: 'T2 reads ₹0 → T1 ROLLBACK → the real balance was ₹500',
    },
    {
      title: 'Non-repeatable read',
      text: 'T2 reads ₹500, T1 changes it to ₹200 and commits, T2 reads again and gets ₹200. Read Committed takes a new snapshot per statement. Repeatable Read keeps one for the whole transaction.',
      focus: ['MVCC Snapshot', 'Transaction T2'],
      remember: 'Repeatable Read = one snapshot for the whole transaction.',
    },
    {
      title: 'Phantom read',
      text: 'T2 counts 2 orders, T1 inserts a third and commits, T2 counts 3. A phantom is new rows matching a query, not one row changing. MySQL blocks the insert with next-key locks on locking reads.',
      focus: ['Next-Key / Predicate Locks', 'Tables (accounts, orders, stock, doctors)'],
    },
    {
      title: 'Lost update',
      text: 'Both read stock 10, both write 9: one sale vanishes. PostgreSQL Repeatable Read fails the second writer; MySQL Repeatable Read lets it through. At any level, UPDATE stock = stock − 1 fixes it.',
      focus: ['Row Locks', 'Transaction T1', 'Transaction T2'],
      example: '10 − 1 − 1 should be 8, not 9',
      remember: 'Read, compute, write back is the bug.',
    },
    {
      title: 'Write skew',
      text: 'Alice and Bob each see 2 doctors on call and each leaves. They wrote different rows, so nothing clashed, but nobody is on call. Only Serializable, or locking what you read, stops it.',
      focus: ['Serialization Check', 'Tables (accounts, orders, stock, doctors)'],
    },
    {
      title: 'Serializable means retry',
      text: 'PostgreSQL cancels one transaction of a dangerous pattern; MySQL deadlocks and rolls one back. Both give SQLSTATE 40001. Your code must run the whole transaction again.',
      focus: ['Serialization Check', 'App Retry Loop'],
    },
    {
      title: 'Know your defaults',
      text: 'PostgreSQL, Oracle and SQL Server default to Read Committed. MySQL defaults to Repeatable Read. Keep the default and fix the races that matter with targeted tools.',
      focus: ['Isolation Level?', 'Database Engine'],
    },
  ],
  quiz: [
    {
      question: 'T2 counts 2 orders, another transaction inserts one and commits, T2 counts 3. What is this?',
      options: ['A dirty read', 'A lost update', 'A phantom read', 'Write skew'],
      answer: 2,
      why: 'New rows matched the same query. A non-repeatable read is one row changing; a phantom is the set of rows changing.',
    },
    {
      question: 'Which fixes a lost update at any isolation level?',
      options: [
        'UPDATE stock SET stock = stock - 1 WHERE stock > 0',
        'Reading the stock twice',
        'Using Read Uncommitted',
        'Adding an index on stock',
      ],
      answer: 0,
      why: 'One atomic statement works on the latest row, so the read and the write can\'t be split by another transaction.',
    },
    {
      question: 'Two doctors each see the other on call and both leave. Which level prevents it?',
      options: ['Read Committed', 'Repeatable Read', 'Read Uncommitted', 'Serializable'],
      answer: 3,
      why: 'This is write skew: different rows were written, so snapshots and row locks don\'t catch it. Serializable does, by cancelling one transaction.',
    },
  ],
}

export default lesson
