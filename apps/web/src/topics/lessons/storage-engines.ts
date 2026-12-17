import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Where does a row go?',
      text: 'A storage engine is the part of a database that puts rows on disk and reads them back. A disk is fast in a straight line and slow when it must jump around. Two designs use that fact in opposite ways: the B-tree and the LSM-tree.',
      focus: ['Storage Engine API'],
      remember: 'Same data, two ways to lay it out.',
    },
    {
      title: 'Log first',
      text: 'Both engines first append the write to a write-ahead log, a file you only add to at the end. If the power fails, the engine reads the log and rebuilds the change. This costs one extra copy of the data, and it is a cheap sequential write.',
      focus: ['Write-Ahead Log (sequential append)'],
      example: 'put(key=7391, row)\nWAL append +128 B at the end of the file',
    },
    {
      title: 'B-tree: change the page',
      text: 'A B-tree keeps rows in sorted 8 KB pages. A write finds the page, changes the row inside it in memory, and marks the page dirty. A checkpoint writes dirty pages back, whole, even if only one 128-byte row changed.',
      focus: ['Buffer Pool (cached 8 KB pages)', 'Checkpointer (writes dirty pages)', 'B-Tree Pages (update in place)'],
      example: '1 row = 128 B\n1 page = 8 KB = 64 rows\n8,192 ÷ 128 = 64× if one row changes per page',
      remember: 'Random keys touch pages all over the tree.',
    },
    {
      title: 'LSM-tree: never change a file',
      text: 'An LSM-tree puts new rows into a sorted table in memory, the memtable. When it is full, the engine writes it as one new sorted file, an SSTable. Files are never edited. A write is a memory insert plus one sequential flush later.',
      focus: ['Memtable (sorted, in memory)', 'Flusher (memtable to SSTable)', 'Level 0 SSTables (may overlap)'],
      example: '200 rows in memory → 1 file of 25.6 KB',
    },
    {
      title: 'Compaction pays the bill',
      text: 'Many small files make reads slow, so a background job, the compactor, merges them and drops old copies. Each merge rewrites rows. In the simulator, 40,000 random writes with leveled compaction rewrote 41.8 MB for 5.1 MB of data.',
      focus: ['Compactor (merge sorted files)', 'Levels 1 to N SSTables (no overlap)'],
      example: 'write amplification = (5.1 log + 5.1 flush + 41.8 merge) ÷ 5.1 = 10.2×',
      remember: 'Write amplification = bytes on disk ÷ bytes you wrote.',
    },
    {
      title: 'Reads: one place or many',
      text: 'A B-tree lookup walks root, inner page, leaf. The top pages stay in memory, so it costs 1 disk read. An LSM-tree may need to look in several files. In the simulator a key is covered by 3.8 files, so a read costs 3.6 disk reads.',
      focus: ['Storage Engine API', 'Buffer Pool (cached 8 KB pages)'],
      example: 'B-tree: 1 read\nLSM-tree, no filters: 3.60 reads',
    },
    {
      title: 'Bloom filters skip files',
      text: 'A Bloom filter is a tiny in-memory summary of a file. It answers "definitely not here" or "maybe here". With 10 bits a key it is wrong 1% of the time. Reads drop from 3.6 to 1.02. A key that does not exist drops from 3.75 reads to 0.04.',
      focus: ['Bloom Filters and Block Cache', 'Levels 1 to N SSTables (no overlap)'],
      example: '1 billion keys × 10 bits = 1.25 GB of memory',
    },
    {
      title: 'Increasing keys are easy',
      text: 'A timestamp key only grows, so every new row lands at the right edge. The B-tree changes one page until it is full. A leveled LSM-tree finds no overlap and just moves files down without rewriting them. Both measure 2.0× write amplification.',
      focus: ['B-Tree Pages (update in place)', 'Levels 1 to N SSTables (no overlap)'],
      example: 'random keys: B-tree 6.8×, LSM 10.2×\nincreasing keys: B-tree 2.0×, LSM 2.0×',
    },
    {
      title: 'How to choose',
      text: 'Choose a B-tree when reads and updates are mixed and you want one predictable read, as in most business databases. Choose an LSM-tree when writes are heavy and mostly new data, as in logs and events. Watch compaction: if it falls behind, writes stall.',
      focus: ['Storage Engine API'],
      remember: 'No engine is best at read, write and space together.',
    },
  ],
  quiz: [
    {
      question: 'Why does every storage engine write to a log before it changes anything else?',
      options: ['The log makes reads faster', 'Memory and unflushed pages are lost in a power cut, and the log can rebuild them', 'The log compresses the data', 'Files must be written twice to be valid'],
      answer: 1,
      why: 'Changes in memory are lost when the power fails. The log is a cheap sequential write that survives, so the engine replays it on restart.',
    },
    {
      question: 'A B-tree page is 8 KB and a row is 128 bytes. One random update changes one row in a page that was clean. How much is written for that page at the checkpoint?',
      options: ['128 bytes', '1 KB', '8 KB', '64 KB'],
      answer: 2,
      why: 'The engine writes whole pages. If only one row changed, that is 8,192 ÷ 128 = 64 times more than the change itself, unless other writes share the page.',
    },
    {
      question: 'Which workload gives an LSM-tree its worst read cost, and what helps?',
      options: ['Keys that exist; a bigger memtable', 'Keys that do not exist; Bloom filters', 'Range scans only; more logs', 'Deletes only; larger pages'],
      answer: 1,
      why: 'A missing key makes the engine check every file that covers it, only to say "not found". A Bloom filter says "definitely not here" for most of them, cutting 3.75 reads to 0.04.',
    },
  ],
}

export default lesson
