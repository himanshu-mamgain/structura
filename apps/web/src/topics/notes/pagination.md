# Pagination at Scale: Offset vs Cursor

> 💡 **TL;DR**: **Pagination** means returning a long list a few rows at a time, such as 20 orders a page. The easy way, `LIMIT 20 OFFSET 119980`, makes the database read every row it skips, so page 6,000 reads 120k rows to return 20, and each deeper page is slower. **Keyset pagination** (also called **cursor pagination**) remembers the sort key of the last row you saw and asks for the rows after it. An index jumps straight there, so page 6,000 costs the same as page 2: 0.44 ms instead of 19.6 ms in our test. It also stops rows repeating when new data arrives. The cost: no jumping straight to page 4,000.

## At a glance

| | `OFFSET` (page numbers) | Keyset cursor |
|---|---|---|
| The request | `?page=6000` | `?cursor=eyJ0Ijoi…` (the last row's key) |
| The query | `LIMIT 20 OFFSET 119980` | `WHERE (created_at, id) < (…, …) LIMIT 20` |
| Rows read for page 6,000 | 120k | 20 |
| Time for page 6,000 (1 million rows, measured) | 19.6 ms | 0.44 ms |
| Gets slower on deeper pages | Yes, in step with the page number | No |
| New rows while reading | Pages repeat rows; deletes skip rows | No repeats, no gaps |
| Jump to any page | Yes | No: next and previous only |
| Good for | Small lists, admin screens | Feeds, infinite scroll, APIs, exports |

## What pagination is, and why it exists

A shop has 1 million orders. Sending them all in one response would mean many megabytes of data, seconds of database work, and a phone that can't draw them. So the API returns a **page**: a small slice, such as 20 orders, plus a way to ask for the next slice.

There are two common ways to say "the next slice":

- **By position**: "skip the first 119,980 rows, give me 20". This is `OFFSET`, and it is what page numbers turn into.
- **By value**: "give me 20 rows that come after this one". This is a **keyset** (the set of sort columns) used as a **cursor** (a bookmark that says where you stopped).

Without any pagination, the list either can't load or takes the database down. With the wrong one, the list works on page 1 and gets slower the further people scroll, which is exactly the "page 4,000 is slow" problem.

## How `OFFSET` works underneath, and why it slows down

Here is page 6,000, at 20 rows a page, newest orders first:

```sql
SELECT id, created_at, total FROM orders
ORDER BY created_at DESC, id DESC
LIMIT 20 OFFSET 119980;          -- (6,000 − 1) × 20 = 119,980 rows to skip
```

With an index on `(created_at DESC, id DESC)`, Postgres can read the orders in the right order. An **index** here is a **B-tree**: a sorted tree of keys, each pointing at its row, so finding one key takes 3 or 4 steps even among 1 million.

But a B-tree only knows the order of keys, not their position. No node stores "this is row number 119,980". So to skip 119,980 rows, Postgres walks the index from the newest entry, one by one, fetches each row from the table, counts it, and drops it. After 119,980 drops, it returns the next 20.

We measured it: 1 million orders in Postgres (PGlite, Postgres compiled to WebAssembly, running in Node), with that index, the median of 5 runs:

| Page | Rows skipped | Rows read | Time |
|---|---|---|---|
| 1 | 0 | 20 | 0.56 ms |
| 100 | 1,980 | 2k | 0.84 ms |
| 1k | 19,980 | 20k | 3.7 ms |
| 4k | 79,980 | 80k | 13.7 ms |
| 6k | 119,980 | 120k | 19.6 ms |
| 50k (the last) | 999,980 | 1 million | 173 ms |

The time grows in step with the page number. From these numbers, each walked row costs about (19.6 ms − 0.5 ms) ÷ 120k ≈ 0.16 µs (microseconds: millionths of a second). A server with its own fast disks will be quicker per row, but the shape is the same, and when the table doesn't fit in memory each row can mean a disk read.

`EXPLAIN (ANALYZE, BUFFERS)` (a command that runs the query and reports what it did) shows the waste for page 6,000:

```text
Limit  (actual rows=20)
  ->  Index Scan using orders_created_id on orders  (actual rows=120000)
        Buffers: shared hit=1463
```

`rows=120000` is everything walked; the top line returns only 20. A **buffer** is one 8 KB page of the table or index, so 1,463 buffers is about 11.4 MB read to return 20 rows.

## How keyset pagination works

Instead of a position, remember where you stopped. The last row of page 5,999 was order 880021, placed at 2026-10-13 04:36:28 (India time, +05:30). The next page is "20 orders that sort after that one":

```sql
SELECT id, created_at, total FROM orders
WHERE (created_at, id) < ('2026-10-13 04:36:28+05:30', 880021)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

`(created_at, id) < (…, …)` is a **row comparison**: it compares `created_at` first, and only looks at `id` when the times are equal. It means "comes after this row" in a newest-first list. The index is sorted by exactly those two columns, so Postgres goes down the B-tree to that key and reads the next 20 entries. Nothing is skipped.

```text
Limit  (actual rows=20)
  ->  Index Scan using orders_created_id on orders  (actual rows=20)
        Index Cond: (ROW(created_at, id) < ROW('2026-10-13 04:36:28+05:30', 880021))
        Buffers: shared hit=4
```

20 rows walked, 4 buffers (32 KB), 0.44 ms. The last page, page 50k, took 0.43 ms. Every page costs the same.

### Why `id` is in the sort key

Two orders can have the same `created_at`, down to the second. If you sort by `created_at` alone and page 1 ends in the middle of three orders placed at 18:42:07, the next query `WHERE created_at < '18:42:07'` skips the other two for ever. With `<=`, it repeats the first one.

Adding `id` makes every sort key unique, so "after this row" always has exactly one answer. Any unique column works as the tie-breaker; the primary key is the usual choice. The index must list the same columns in the same order and direction: `(created_at DESC, id DESC)`.

### The cursor the client sees

The API doesn't ask clients to send `created_at` and `id`. It sends an **opaque cursor**: a string the client stores and sends back, without reading it. Usually it is the key as JSON, then **base64url** (an encoding that turns any bytes into letters, digits, `-` and `_`, safe inside a web address):

```json
{ "items": [ … 20 orders … ], "next_cursor": "eyJ0IjoiMjAyNi0xMC0xMyAwNDozNjoyOCswNTozMCIsImlkIjo4ODAwMjF9" }
```

That string decodes to `{"t":"2026-10-13 04:36:28+05:30","id":880021}`. Keeping it opaque means you can change what's inside later (add a column, sign it) without breaking clients. On the last page, `next_cursor` is `null`, so the client knows to stop. Stripe, Slack and GitHub page their APIs this way.

## Follow one user through it

Asha scrolls her shop's order list, 20 a page, newest first. She has reached page 5,999, and 5 new orders arrive while she reads it.

| Step | With `OFFSET` | With a cursor |
|---|---|---|
| She asks for the next page | `?page=6000` | `?cursor=…` holding (04:36:28, 880021) |
| The query | `OFFSET 119980` | `WHERE (created_at, id) < ('…04:36:28…', 880021)` |
| What Postgres reads | 120k index entries and rows | 20 |
| Time | about 19.6 ms | about 0.44 ms |
| The 5 new orders | Pushed every row down 5 places, so this page starts with orders 880025 to 880021, the last 5 she already saw | Sort before the cursor, so they don't affect this page; she sees them when she scrolls back to the top |
| What she sees | 5 repeated orders, then 15 new ones | 20 new orders, none repeated |

Deletes do the opposite to `OFFSET`: if 5 orders on earlier pages are deleted, every row moves up 5 places, and 5 orders are never shown at all.

## Going back a page

A cursor can go backwards too. Take the **first** row of the current page, flip the comparison and the order, then reverse the result in code:

```sql
-- Page 6,000 starts with order 880020 (04:36:00). Page 5,999 is the 20 rows just before it.
SELECT id, created_at, total FROM orders
WHERE (created_at, id) > ('2026-10-13 04:36:00+05:30', 880020)
ORDER BY created_at ASC, id ASC
LIMIT 20;                       -- returns 880021…880040; reverse them to show newest first
```

APIs usually return both a `next_cursor` (from the last row) and a `prev_cursor` (from the first).

## Filters and other sort orders

A filter goes before the key in both the query and the index. "Asha's orders, newest first" becomes:

```sql
CREATE INDEX orders_customer_created_id ON orders (customer_id, created_at DESC, id DESC);

SELECT id, created_at, total FROM orders
WHERE customer_id = 42 AND (created_at, id) < ($1, $2)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

If the list can be sorted by other columns ("most expensive first"), each sort order needs its own key (`total DESC, id DESC`), its own index, and a cursor that records which sort it belongs to. A cursor from one sort is meaningless in another, so reject it.

Sort only by columns that don't change. If you page by `updated_at` and an order is edited while someone is scrolling, it jumps to a place before their cursor and they never see it.

## The total: "page 6,000 of 50,000"

Page numbers usually come with a total, and the total is its own slow query. Postgres doesn't keep a row count: `COUNT(*)` reads every row (or every index entry). On our 1 million orders it took **77 ms**, about four times the deep page itself, on every request.

Cheaper choices:

- **No total.** Infinite scroll doesn't need one.
- **An estimate.** `SELECT reltuples::bigint FROM pg_class WHERE relname = 'orders'` returns the planner's own estimate in about 0.1 ms. `ANALYZE` and autovacuum (Postgres's background clean-up) keep it close. Show it as "about 1 million orders".
- **A capped count.** `SELECT count(*) FROM (SELECT 1 FROM orders WHERE … LIMIT 10001) t` stops at 10,001, so you can show "more than 10k".
- **A counter you keep yourself**, updated in the same transaction as each insert. It is exact, but every insert now writes one hot row, which itself needs care.

## When people really need page numbers

Sometimes the product insists on "jump to page 4,000". Options, best first:

- **Ask why.** Nobody reads page 4,000. People jump there to find something: give them search and filters (a date picker, "orders over ₹5k") so the answer is on page 1.
- **Cap the depth.** Allow `OFFSET` up to, say, page 100, and ask the user to narrow the search after that. Google's results stop after a few hundred.
- **A deferred join.** Run the `OFFSET` over a narrow index that holds only ids, then fetch the 20 full rows. It still walks every skipped entry, so it is still linear. It helps when rows are wide and must come from disk. In our test the rows were narrow and already in memory, and it was no faster (24 ms against 19.6 ms). Measure before relying on it.
- **Seek to a date.** "Jump to March 2026" is a keyset query: `WHERE created_at < '2026-04-01'`. Many "jump to page" needs are really this.

## Across shards and in search engines

When orders are split across many databases (**sharding**, see [Database Sharding](/?topic=database-sharding&read)), `OFFSET` gets far worse. To build page 6,000 overall, every shard must return its first 120k rows, because any of them could belong on that page. Then the API merges them and throws almost all away. With a cursor, each shard returns its next 20 after the key, and the API merges 20 × the number of shards rows.

Search engines have the same problem. Elasticsearch, a popular search engine, refuses `from + size` above 10k results by default (the `index.max_result_window` setting) and offers `search_after`: a cursor made of the last result's sort values.

## What it costs and where it stops

- **`OFFSET`**: simple, and allows any page, but the cost grows with depth, pages drift as data changes, and every deep request does work that is thrown away.
- **Keyset**: every page costs the same, and pages never drift. But there's no jumping to page N, you need an index that matches each sort order, and the sort key must be unique and must not change.
- **Without either**: fine for lists that are small by nature (a user's 12 addresses). Return them all.

## How to choose

- **A feed, infinite scroll or "load more"?** Keyset cursor.
- **An API others will page through, or a job that exports everything?** Keyset cursor, with `next_cursor` set to `null` at the end.
- **An admin table with page numbers, a few thousand rows?** `OFFSET` is fine; cap the depth.
- **Users need to "jump far"?** Give them search, filters or a date jump, which are keyset queries in disguise.
- **Need a total?** An estimate or "more than 10k", not `COUNT(*)` per request.
- **Sorting by something that can tie?** Add the primary key to the sort and the index.

## ⚠️ Critical Mistakes

- **Sorting by a column that can tie, without a tie-breaker.** Rows with the same `created_at` are skipped or repeated at page edges. Add `id`.
- **An index that doesn't match the sort.** Without `(created_at DESC, id DESC)`, the keyset query sorts the whole table and is no faster than `OFFSET`.
- **Comparing columns one by one: `created_at < $1 AND id < $2`.** That's not "after this row"; it drops rows with a later time but a smaller id. Use the row comparison `(created_at, id) < ($1, $2)`.
- **Paging by a column that changes,** such as `updated_at`. Edited rows jump behind the cursor and are missed.
- **Letting clients build cursors.** Then you can never change them. Make them opaque, and validate them like any other input.
- **Running `COUNT(*)` on every page request** of a big table, often costing more than the page.
- **Using `OFFSET` for a full export or a sync job.** The job gets slower with every batch and can miss or repeat rows that change meanwhile.

## Interview Q&As

### Asked in real interviews

**Q: Design cursor pagination for a large dataset.** ([Wells Fargo, PracHub](https://prachub.com/interview-questions/design-cursor-pagination-for-a-large-dataset))

A: Sort by a unique key, `(created_at, id)`, and index it in the same order. The client sends the last row's key back as an opaque base64 cursor, and the query asks for `WHERE (created_at, id) < ($1, $2) ORDER BY created_at DESC, id DESC LIMIT 21`. The 21st row only says "there is a next page". Return `next_cursor` from the 20th row, or `null` at the end. Every page reads about 20 rows, so page 6,000 costs what page 2 costs (0.44 ms against 19.6 ms with `OFFSET` in our test), and new rows don't shift the pages. Say: "a position by value, not by count."

**Q: Design an API to fetch a user's transaction history in a paginated manner.** ([District by Zomato, SDE-1 round 2, LeetCode Discuss](https://leetcode.com/discuss/post/8559623/district-by-zomato-sde-1-r-2-by-gauravme-njtj/))

A: `GET /users/{id}/transactions?limit=20&cursor=…`, newest first. The index is `(user_id, created_at DESC, id DESC)`, so one user's history is one short range of the index. The response is `{ items, next_cursor }`. Cap `limit` (say 100) so nobody asks for a million rows at once. Take the user id from the session, never from the request, so nobody pages through someone else's money. Transactions only get added, so cursors never repeat or skip a row; `OFFSET` would repeat rows whenever a payment lands mid-scroll.

**Q: Cursor-based pagination.** ([Hex, Hello Interview](https://www.hellointerview.com/community/questions/cursor-based-pagination/cmrdpf4074dk208adbfhsytg3))

A: Explain why `OFFSET` is slow first (it walks and drops every skipped row), then the cursor: what goes in it (the sort key, plus which sort it belongs to), why it is opaque (you can change it later; sign it if it holds anything sensitive), how "previous" works (flip the comparison and the order, then reverse), and the trade-off (no jumping to page N).

**Q: Design a paginated list UI and its pagination API.** ([DocuSign, PracHub](https://prachub.com/interview-questions/design-paginated-list-ui-and-pagination-api), a close variant)

A: The front end keeps the cursor and loads more when a sentinel at the bottom scrolls into view (`IntersectionObserver`), stops when `next_cursor` is `null`, and shows a spinner and a retry button on errors. Asking for the same cursor twice is safe, so retries are harmless. If the design needs page numbers, offer "about 1 million results" from an estimate and cap the depth, rather than a `COUNT(*)` and an unbounded `OFFSET`.

### Follow-ups interviewers push with

**Q: Why is page 6,000 slow with `OFFSET`, even with an index?**

A: An index knows the order of keys but not their position, so to skip 119,980 rows Postgres walks and fetches each one, then throws it away. The work grows with the page number: page 6,000 reads 120k rows to return 20. In our test that was 19.6 ms against 0.56 ms for page 1.

**Q: How does keyset pagination fix it?**

A: The client sends the last row's sort key, and the query asks for rows after it: `WHERE (created_at, id) < ($1, $2) ORDER BY created_at DESC, id DESC LIMIT 20`. With an index on those columns, Postgres goes straight to that key and reads 20 entries, so every page costs the same: 0.44 ms at page 6,000 in our test.

**Q: Why add `id` to the sort key?**

A: `created_at` can tie. If a page ends among orders with the same time, `<` skips the rest of them and `<=` repeats one. Adding the unique `id` makes every position exact.

**Q: The product needs "jump to page 4,000". What do you offer?**

A: First, ask what users are looking for, and give them search, filters or "jump to a date", which are fast keyset queries. If page numbers must stay, cap the depth (for example, 100 pages) and keep cursors for scrolling. A deferred join can help with wide rows on disk, but it still walks every skipped entry.

**Q: Why do offset pages show repeated rows?**

A: An offset is a position. When 5 new rows are added at the top, every row moves down 5 places, so the next page starts 5 rows early and repeats them. Deleted rows do the opposite and are skipped. A cursor is a position by value, so new rows don't move it.

**Q: How do you show a total for 100 million rows?**

A: Not with `COUNT(*)` per request, which reads every row. Use the planner's estimate (`pg_class.reltuples`), a capped count ("more than 10k"), or a counter maintained on insert, or show no total.

## Related topics

- [Database Sharding](/?topic=database-sharding&read): why `OFFSET` across shards is even worse, and cursors merge cleanly.
- [Twitter Timeline](/?topic=twitter-timeline&read): a feed read newest first, page after page.
- [Search Autocomplete](/?topic=search-autocomplete&read): when search is the better answer than deep pages.
- [Query Cache](/?topic=query-cache&read): caching the first pages, which most people read.

## Sources

- PostgreSQL: [LIMIT and OFFSET](https://www.postgresql.org/docs/current/queries-limit.html) ("the rows skipped by an OFFSET clause still have to be computed inside the server") and [Row constructor comparison](https://www.postgresql.org/docs/current/functions-comparisons.html#ROW-WISE-COMPARISON)
- PostgreSQL: [Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html) and [pg_class](https://www.postgresql.org/docs/current/catalog-pg-class.html) (`reltuples`)
- Markus Winand, Use The Index, Luke: [Paging through results](https://use-the-index-luke.com/sql/partial-results/fetch-next-page)
- Elasticsearch: [Paginate search results](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/paginate-search-results) (`from`/`size`, `search_after`)
- Stripe: [Pagination](https://docs.stripe.com/api/pagination) (`starting_after` cursors)
- Measurements: 1 million rows in PGlite 0.5 (Postgres compiled to WebAssembly) on Node, median of 5 runs.

## Why This Matters

Almost every app has a list that grows: orders, messages, posts, logs. Offset pagination works in the demo and fails quietly in production, as pages get slower, the database gets busier, and users see repeated rows. "Why is page 4,000 slow and how do you fix it?" tests whether you know how an index really works. Answering with keyset cursors, a unique tie-breaker, the matching index and a cheap total shows you can design an API that stays fast at any size.
