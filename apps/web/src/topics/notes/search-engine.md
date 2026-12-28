# Search Engine: Inverted Index and Sharded Search

> 💡 **TL;DR**: **Full-text search** finds the documents that contain the words you typed and puts the best ones first. A normal database would read every row; a search engine instead keeps an **inverted index**, a map from each word to the list of documents that contain it, so a query reads a few short lists. A scoring formula called **BM25** (Best Matching 25) decides which matches come first. When one machine is too small, the index is cut into **shards** (slices, each holding some of the documents), and a **coordinator** asks every shard for its best results and merges them. Search is always a *copy* of your data, kept up to date from a change stream, usually about 1 second behind.

## At a glance

| Question | Answer |
|---|---|
| What it does | Finds documents by the words inside them and ranks them by relevance |
| Core data structure | Inverted index: word → list of (document, how many times) |
| Ranking | BM25 (Best Matching 25): rare words count more, repeats help less and less, long documents are penalised a little |
| Growing | Split into shards by document; add replicas (extra copies) for read traffic |
| One query | Scatter: ask every shard. Gather: merge each shard's top K |
| Freshness | Changes show up in about 1 second through small new segments |
| Source of truth | Your database. The search index is rebuildable |
| Example size | 200 million products → about 460 GB → 16 shards × 3 copies = 48 shard copies |

## What a search engine is, and why a database is not enough

A shop has 200 million products. A shopper types "red running shoes". In SQL (structured query language, the language of relational databases) you could write `WHERE title LIKE '%running%'`. That has three problems:

- **It is slow.** A pattern that starts with `%` cannot use a normal B-tree index, so the database reads every row. 200 million rows per search is impossible.
- **It cannot rank.** A row either matches or it does not. Search needs "best first".
- **It does not understand words.** `shoe` and `shoes` are different strings; "Running" and "running" differ in case.

A **search engine** (for example Elasticsearch, OpenSearch or Solr, all built on the Lucene library) is a database built for exactly this job. It turns text into words ahead of time, stores them in an inverted index, and scores matches. You use it next to your main database, not instead of it.

## What an inverted index is

A normal index in a book's back pages is already inverted: it lists a word and the pages where it appears. A search engine does the same for documents.

Take three tiny documents:

| Doc | Text |
|---|---|
| 1 | red running shoes for men |
| 2 | blue running shoes |
| 3 | red leather shoes |

The inverted index is:

| Term | Posting list (document × times it appears) |
|---|---|
| red | 1×1, 3×1 |
| running | 1×1, 2×1 |
| shoe | 1×1, 2×1, 3×1 |
| leather | 3×1 |
| blue | 2×1 |
| men | 1×1 |

Each row is a **term**, and its list is called a **posting list**; one entry in it is a **posting**. The query "red shoes" reads only two lists (`red` and `shoe`) and combines them: documents 1 and 3 appear in both. The cost depends on the length of those two lists, not on how many documents exist.

Lists are kept **sorted by document id**. That lets the engine do an **AND** (the document needs every word) by walking two lists side by side, and an **OR** (any word will do) by merging them.

## Analysis: turning text into terms

The index does not store raw words. An **analyzer** runs the same steps on every document when it is indexed and on every query when it is searched:

1. **Lowercase**: "Running" → "running".
2. **Split** on spaces and punctuation: "men's" → "men", "s".
3. **Drop stop words**: very common words such as "for" and "and" that add noise.
4. **Stem**: cut word endings, so "shoes" → "shoe". (The simulator only strips a plural "s"; real stemmers such as Porter know many more rules.)

In the example above, "red running shoes for men" becomes `red, running, shoe, men`: four terms. If the query side forgot step 4, "shoes" would look for a term `shoes` that the index never stored, and find nothing. **Both sides must use the same analyzer.**

## Follow one search all the way through

Asha searches "red running shoes" on a catalogue of 12 products (the simulator's data), using OR and BM25.

| Step | What happens | Box in the diagram |
|---|---|---|
| 1 | The Search API receives `GET /search?q=red running shoes` and checks Redis for the same query: a miss | Search API, Result Cache (Redis) |
| 2 | The analyzer turns the text into `red`, `running`, `shoe` | Query Analyzer |
| 3 | The Coordinator sends the three terms to one copy of every shard, in parallel | Coordinator (scatter-gather) |
| 4 | Each shard looks up the three posting lists. `red` is in docs 1, 3, 6, 7, 12; `running` in 1, 2, 5, 6, 8, 9, 12; `shoe` in 1, 2, 3, 5, 8, 9, 10, 11 | Index Shards (inverted index) |
| 5 | The Ranker scores every match. Doc 1 says "running" and "shoes" twice each and has all three terms: score 1.96 | Ranker (BM25 and signals) |
| 6 | Each shard keeps its top 3 and the Coordinator merges them: docs 1 (1.96), 6 (1.42), 12 (1.42) | Coordinator |
| 7 | The stored titles are fetched, returned to Asha and saved in Redis for 60 seconds | Search API → Client |

Sorting out why doc 1 wins takes the next section.

## How ranking works: TF-IDF and BM25

**Term frequency (tf)** is how many times a term appears in one document. **Document frequency (df)** is how many documents contain the term. **Inverse document frequency (idf)** turns that into "how rare is this word", so rare words matter more. "Shoe" is in 8 of 12 documents, so it says little. "Waterproof" is in only 3 of 12, so it says more.

**TF-IDF** (term frequency–inverse document frequency) multiplies the two: `tf × ln(1 + N ÷ n)`, where N is the number of documents and n is the number that contain the term. Its weakness: the score grows without limit as a word repeats, so a keyword-stuffed document such as "shoes shoes shoes sale" climbs. In the simulator, for "red running shoes" with OR, that document comes third with 2.75 under TF-IDF.

**BM25** fixes this with two knobs:

- `k1 = 1.2`: how fast repeats stop helping. The gain from the second "shoes" is far less than the first, and the tenth adds almost nothing.
- `b = 0.75`: how much a document longer than average is penalised. A long document naturally repeats words more.

The formula for one term is `idf × tf × (k1 + 1) ÷ (tf + k1 × (1 − b + b × len ÷ avgLen))`, with `idf = ln(1 + (N − n + 0.5) ÷ (n + 0.5))`. Here `len` is the document's length in terms and `avgLen` is the average. A document's score is the sum over the query terms.

A worked example: N = 1 million documents and n = 1,000 contain the term. `idf = ln(1 + 999,000.5 ÷ 1,000.5) = ln(999.5) = 6.91`. A word in 1 million of 1 million documents would give an idf near 0.

```javascript
// n = documents containing the term, N = all documents, len = this document's length in terms.
function bm25(tf, n, N, len, avgLen, k1 = 1.2, b = 0.75) {
  const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)) // rare word -> bigger
  return (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * len) / avgLen))
}
```

This function returns the score one term adds to one document. `k1 = 1.2` and `b = 0.75` are the common defaults in Lucene. Real engines add extra **signals** on top, such as how popular a product is, how new it is or whether the title matched (not just the description).

## Sharding and scatter-gather

One machine cannot hold 460 GB of index and answer 1,736 searches a second at peak. So the index is split into **shards**. In search, shards are normally split **by document**: each shard indexes whole documents and is a small, complete search engine. (Splitting by term would force long posting lists across the network on every query.)

A search then works in two phases:

1. **Scatter**: the Coordinator sends the query to one copy of every shard, in parallel.
2. **Gather**: each shard returns its own top K (document id and score). The Coordinator merges these lists and keeps the global top K.

A shard never sends its full match list, only K entries, so the network stays small. The cost is that **every search touches every shard**: with 16 shards, 1,736 searches a second becomes 27.8k shard queries a second at peak. Each shard has copies (a primary and 2 replicas), so those 27.8k queries are spread over 48 copies, about 579 a second each.

**The slowest shard sets the latency.** If each shard answers in 20 ms but one hiccups for 200 ms, the whole search takes 200 ms. Common fixes: send the request to two copies and keep the first answer, or set a time limit and return partial results with a flag.

### Why shard scores can disagree

BM25 needs idf and average length, which depend on statistics. If each shard computes them from its own documents only, the same word gets different idf in different shards. The simulator shows it. Searching "waterproof shoes" on a single index, document 5 ("lightweight trail running shoes waterproof") scores 1.75 and ranks first. With 3 shards each using local statistics, its score is 1.25, and document 12 (1.27) overtakes it. Either:

- **Gather global statistics first** (an extra round trip, which Elasticsearch calls `dfs_query_then_fetch`), or
- **Accept small differences**. With millions of documents per shard and documents spread evenly, local statistics are close to the global ones.

## Keeping the index in sync

The index is a copy. The real data stays in the database (the **source of truth**). Three ways to update it:

| Way | How it works | Good for | Watch out |
|---|---|---|---|
| Dual write | The app writes to the database and to search | Simplest | One of the two writes can fail: they drift apart |
| Change stream | The database change goes to Kafka (a log of events), and an indexer reads it | Most systems | Needs a pipeline (see [Kafka Basics](/?topic=kafka-basics&read)) |
| Periodic re-index | A job reads rows where `updated_at` changed | Small data | Delay is as long as the job interval |

A change stream is safest, because a failed indexing run can **replay** the log. The Indexer analyzes each changed document and writes it into a new **segment**: a small immutable file holding its own inverted index. A search reads all segments of a shard and combines them. Segments are never edited: a deleted document is only marked, and background **merges** combine small segments into big ones and drop deleted documents for good. New data becomes visible after a **refresh**, about 1 second by default in Elasticsearch.

## How to choose

| If you need | Use | Why |
|---|---|---|
| Search over a few thousand rows | Database full-text search (for example Postgres `tsvector`) | No new system to run |
| Ranking, filters, typo tolerance on millions of documents | Elasticsearch, OpenSearch or Solr | Built for it, with analyzers and BM25 |
| Search as a service | A hosted search product | Less to run, less control |
| Suggestions while typing | A trie ([Search Autocomplete](/?topic=search-autocomplete&read)) | Prefix lookups, not full-text |
| "Find similar by meaning" | A vector index ([Vector Database](/?topic=vector-database&read)) | Matches ideas, not words |

Start with the database's own full-text search. Move to a search engine when you need better ranking, many filters or more data than one database serves comfortably.

## What it costs and where it stops

- **Storage**: the index plus the stored fields is often as big as the data itself. In our example 400 GB of text becomes about 460 GB.
- **Fixed shard count**: the number of primary shards is chosen when the index is created. Too few and you cannot grow; too many and every search fans out to many small shards. The usual fix is to make a new index with more shards and move traffic with an alias.
- **Deep paging**: page 1,000 at 10 results a page needs the top 10,000 from every shard. Use cursors (`search_after`) instead.
- **Not a database**: no transactions and no joins across documents. Do not make it the only copy of anything.
- **Freshness**: about 1 second behind, more under heavy load.

## ⚠️ Critical Mistakes

- **Using different analyzers for indexing and for queries.** Words stop matching and you find nothing. Test with a query for a plural and an upper-case word.
- **Treating search as the source of truth.** If the index is lost, you must be able to rebuild it from the database or from the change stream.
- **Dual writes with no replay.** One failed write leaves search and database different forever. Use a change stream you can replay.
- **Too many tiny shards.** Each shard has a fixed cost and every search touches all of them. Aim for tens of GB per shard, not hundreds of MB.
- **Deep pagination with `from` and `size`.** Memory and time grow with the page number. Use `search_after`.
- **Ranking by raw counts.** Keyword stuffing wins. Use BM25 plus signals.
- **Ignoring tail latency.** One slow shard slows every search. Use replicas, hedged requests (send to two copies) and time limits.

## Interview Q&As

**Q: Design a web search engine pipeline** ([Reuters, PracHub](https://prachub.com/interview-questions/design-a-web-search-engine-pipeline))

A: Draw two pipelines. The offline one: a crawler fetches pages, a parser extracts text and links, an indexer analyzes the text and writes inverted-index segments, and a job computes link-based signals such as PageRank. The online one: a query analyzer, a coordinator that scatters to index shards, a ranker (BM25 plus signals) and a cache. Say that search is split into shards by document and that each query returns each shard's top K. Link to the crawler design ([Web Crawler & Search](/?topic=web-crawler&read)). Say this in the interview: "indexing is offline and can be slow, querying is online and must be fast, and the index is the bridge between them."

**Q: Design an AI-Powered Search System, Focusing on the Search Index** ([ClickUp, PracHub](https://prachub.com/interview-questions/design-an-ai-powered-search-system-focusing-on-the-search-index))

A: The report lists the index unit (a whole document, or chunks of it), mixing keyword and vector retrieval, partitioning, permission-aware search, freshness and changing the embedding model. Answer in layers. Index in chunks of a few hundred words. Keep two indexes: an inverted index with BM25 for exact words, and a vector index for meaning, then merge both ranked lists (reciprocal rank fusion works well). Partition by workspace or tenant so one customer's query touches fewer shards, and store an access list on each chunk so results are filtered by permission *inside* the search, not after, or top K can be empty. Keep the index fresh with a change stream. When the embedding model changes, build a second index with the new model and switch an alias, because vectors from two models cannot be compared. (I could not open these two pages from this session's network; the question titles and companies come from the PracHub search listing, so read the reports before quoting details.)

**Q: Why not use `LIKE '%word%'` or a normal B-tree index?**

A: A pattern that starts with `%` cannot use a B-tree, so the database reads all rows: 200 million rows per search. It also cannot rank or stem. An inverted index finds the few rows for each word directly and BM25 ranks them.

**Q: How does an AND query use sorted posting lists?**

A: Keep one pointer per list. If both pointers see the same document id, it matches: keep it and move both. Otherwise move the pointer with the smaller id. Each list is read once, so the cost is the sum of the list lengths, and skip lists let a pointer jump over runs of ids. Start with the rarest term so the intersection stays small.

**Q: Why does BM25 beat TF-IDF?**

A: TF-IDF grows without limit as a word repeats. BM25 saturates (`k1`) and penalises long documents (`b`). In the simulator, "shoes shoes shoes sale" reaches third place with TF-IDF for "red running shoes" (score 2.75) but is outside BM25's top 3.

**Q: How do you pick the number of shards?**

A: Estimate the index size and divide by about 30 GB per shard: 460 GB ÷ 30 GB = 15.3, so 16. Add headroom for growth, since primary shards cannot be changed later without re-indexing. Replicas are separate: they add read capacity and survive failures.

**Q: What breaks when shards score with different statistics?**

A: Scores from different shards are not comparable, so the merged top K can differ from the single-index answer. In the simulator, the best match for "waterproof shoes" falls from 1.75 to 1.25 and loses its first place. Fix with global statistics (an extra round trip) or make shards big and evenly filled.

**Q: How do you keep search in sync with the database, and what if it falls behind?**

A: Publish each change to a log such as Kafka and let an indexer apply it. Store a version number on each document so older changes never overwrite newer ones. If the index falls behind, replay the log; if it is badly broken, build a new index from the database and switch an alias.

## Related topics

- [Search Autocomplete (Typeahead)](/?topic=search-autocomplete&read): prefix suggestions before the search is sent.
- [Web Crawler & Search](/?topic=web-crawler&read): how pages are fetched before they are indexed.
- [Database Sharding](/?topic=database-sharding&read): how data is split across machines.
- [Kafka Basics](/?topic=kafka-basics&read): the change stream that feeds the indexer.
- [Vector Database](/?topic=vector-database&read): search by meaning instead of words.

## Sources

- Elastic: [Lucene's practical scoring function and BM25](https://www.elastic.co/blog/practical-bm25-part-2-the-bm25-algorithm-and-its-variables)
- Elastic docs: [Size your shards](https://www.elastic.co/docs/deploy-manage/production-guidance/optimize-performance/size-shards)
- Manning, Raghavan and Schütze: [Introduction to Information Retrieval](https://nlp.stanford.edu/IR-book/)
- Apache Lucene: [Index file formats](https://lucene.apache.org/core/)

## Why This Matters

Search is a favourite interview topic because one small data structure, the inverted index, leads to many bigger ideas: precomputing for fast reads, splitting data across machines, merging partial answers, and keeping a copy in step with a source of truth. The same shape appears in log search, e-commerce, code search and the retrieval step of AI assistants.
