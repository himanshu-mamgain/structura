import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Why not LIKE?',
      text: 'A SQL pattern like LIKE \'%running%\' reads every row. With 200 million products that is far too slow, and it cannot say which match is best.',
      example: "WHERE title LIKE '%running%'  → scans 200 million rows",
    },
    {
      title: 'The inverted index',
      text: 'A search engine keeps a map from each word to the documents that contain it. This list is called a posting list. A query reads only the lists for its words.',
      focus: ['Index Shards (inverted index)'],
      example: 'running → doc 1, doc 2, doc 5, doc 6, doc 8',
      remember: 'Word → documents, not document → words.',
    },
    {
      title: 'Analyze the same way twice',
      text: 'Before indexing and before searching, text is lowercased, split into words, stripped of stop words and stemmed. "Shoes" becomes "shoe". If the two sides differ, words stop matching.',
      focus: ['Query Analyzer'],
      example: '"Red Running Shoes" → red, running, shoe',
    },
    {
      title: 'AND and OR',
      text: 'AND keeps documents that are in every list. OR keeps documents in any list. Lists are sorted by document id, so two lists can be walked side by side in one pass.',
      focus: ['Index Shards (inverted index)'],
    },
    {
      title: 'Ranking with BM25',
      text: 'BM25 gives more weight to rare words. A word repeated again and again helps less and less, and a long document is penalised a little. This stops keyword stuffing.',
      focus: ['Ranker (BM25 and signals)'],
      example: 'BM25 for "red running shoes": doc 1 scores 1.96, docs 6 and 12 score 1.42',
      remember: 'Rare words count more. Repeats saturate.',
    },
    {
      title: 'Shards and scatter-gather',
      text: 'One machine cannot hold a huge index, so it is split into shards by document. The Coordinator asks every shard in parallel. Each shard returns only its top K, and the Coordinator merges them.',
      focus: ['Coordinator (scatter-gather)', 'Index Shards (inverted index)'],
      example: '460 GB ÷ 30 GB per shard = 15.3, so 16 shards',
    },
    {
      title: 'Replicas and slow shards',
      text: 'Each shard has copies, called replicas. They share the read load and take over if one dies. The slowest shard decides how long a search takes, so send to two copies and use the first answer.',
      focus: ['Shard Replicas'],
    },
    {
      title: 'A copy, kept fresh',
      text: 'The database stays the source of truth. Each change goes to a stream, and the Indexer writes it into a new small segment. It shows up in search after about 1 second.',
      focus: ['Source of Truth (SQL)', 'Change Stream (Kafka)', 'Indexer (analyze and segment)'],
    },
  ],
  quiz: [
    {
      question: 'What does an inverted index map?',
      options: ['Document to its words', 'Word to the documents that contain it', 'User to their searches', 'Shard to machine'],
      answer: 1,
      why: 'A search reads the posting lists of its words instead of scanning every document.',
    },
    {
      question: 'Why can shard scores disagree on the same query?',
      options: ['Shards use different clocks', 'Each shard uses its own statistics, so idf differs', 'Replicas are out of date', 'The coordinator adds noise'],
      answer: 1,
      why: 'BM25 depends on how rare a word is. A shard sees only its own documents, so the same word can look rarer or more common.',
    },
    {
      question: 'Why does each shard return only its top K?',
      options: ['To save network and merge work', 'Because shards cannot sort', 'To hide private documents', 'To make caches useless'],
      answer: 0,
      why: 'The global top K can only come from the shards\' top K, so sending more would waste bandwidth.',
    },
  ],
}

export default lesson
