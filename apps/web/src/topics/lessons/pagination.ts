import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'One list, a page at a time',
      text: 'A shop has 1 million orders. You can\'t send them all at once, so the API sends 20 at a time. That is 50k pages. How you ask for "the next 20" decides whether page 6,000 is fast or slow.',
      focus: ['Client (infinite scroll)', 'API Server (GET /orders)'],
      example: '1 million orders ÷ 20 a page = 50k pages',
    },
    {
      title: 'OFFSET: skip, then take',
      text: 'Page numbers become OFFSET. Page 6,000 means: skip (6,000 − 1) × 20 = 119,980 rows, then return 20. It is easy to write and lets you jump to any page.',
      focus: ['OFFSET or Cursor?', 'Postgres Planner'],
      example: 'SELECT id, created_at, total FROM orders\nORDER BY created_at DESC, id DESC\nLIMIT 20 OFFSET 119980;',
    },
    {
      title: 'Why skipping is slow',
      text: 'An index knows the order of rows, not their position. So Postgres walks 120k entries, reads each row, and throws 119,980 away. The deeper the page, the more work.',
      focus: ['Index (created_at, id)', 'Orders Table', 'Skipped Rows (thrown away)'],
      example: 'page 1: 0.56 ms\npage 1k: 3.7 ms\npage 6k: 19.6 ms\npage 50k: 173 ms',
      remember: 'OFFSET still reads every row it skips.',
    },
    {
      title: 'Keyset: start after the last row',
      text: 'Instead of a position, remember where you stopped: the last row\'s created_at and id. Ask for the 20 rows after it. The index jumps straight there, so nothing is skipped.',
      focus: ['Cursor Codec (base64 key)', 'Index (created_at, id)'],
      example: 'WHERE (created_at, id) < (\'2026-10-13 04:36:28+05:30\', 880021)\nORDER BY created_at DESC, id DESC\nLIMIT 20;   -- 0.44 ms at page 6,000',
      remember: 'Every page costs the same with a cursor.',
    },
    {
      title: 'Why id is in the key',
      text: 'Two orders can have the same created_at. If a page ends among them, the next page skips or repeats some. Adding the unique id gives every row an exact place. Index the same two columns, in the same order.',
      focus: ['Index (created_at, id)'],
      example: 'CREATE INDEX ON orders (created_at DESC, id DESC);',
    },
    {
      title: 'The cursor is opaque',
      text: 'The API turns the key into a base64 string and returns it as next_cursor. The client sends it back without reading it. On the last page, next_cursor is null.',
      focus: ['Cursor Codec (base64 key)', 'JSON Response (items + next_cursor)'],
      example: '{ "items": [ … 20 orders … ],\n  "next_cursor": "eyJ0IjoiMjAyNi0xMC0xMy…" }',
    },
    {
      title: 'New rows break OFFSET pages',
      text: 'Five new orders arrive while you read page 5,999. Every row moves down 5 places, so OFFSET page 6,000 starts with 5 orders you already saw. A cursor is a position by value, so nothing repeats.',
      focus: ['Orders Table', 'Cursor Codec (base64 key)'],
      remember: 'Offset pages drift; cursor pages don\'t.',
    },
    {
      title: 'The price, and totals',
      text: 'Cursors can\'t jump to page 4,000. Offer search, filters or "jump to a date" instead. Skip COUNT(*) on big tables: it read 1 million rows in 77 ms. Show an estimate instead.',
      focus: ['Total Count (estimate)'],
      example: 'SELECT reltuples::bigint FROM pg_class\nWHERE relname = \'orders\';   -- about 0.1 ms',
    },
  ],
  quiz: [
    {
      question: 'Page 6,000 with LIMIT 20 OFFSET 119980. How many rows does Postgres read?',
      options: ['20', 'About 120k', 'All 1 million', 'Only the index, no rows'],
      answer: 1,
      why: 'OFFSET walks and reads every skipped row, then returns the last 20: 119,980 + 20 = 120k.',
    },
    {
      question: 'Why sort by (created_at, id) instead of created_at alone?',
      options: ['It makes the index smaller', 'id is faster to compare', 'created_at can tie, so rows at a page edge could be skipped or repeated', 'Postgres requires two columns'],
      answer: 2,
      why: 'The unique id gives every row an exact position, so "after this row" has one answer.',
    },
    {
      question: 'Five new orders arrive while a user reads page 1. What happens on page 2?',
      options: ['With a cursor, 5 orders repeat', 'With OFFSET, 5 orders repeat', 'Both skip 5 orders', 'Nothing changes either way'],
      answer: 1,
      why: 'New rows push every row down, so OFFSET 20 now starts 5 rows early. A cursor starts after the last row seen.',
    },
  ],
}

export default lesson
