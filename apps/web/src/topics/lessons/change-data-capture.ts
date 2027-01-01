import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'One change, many copies',
      text: 'The shop keeps orders in Postgres. Search, the cache and the reports each keep a copy. When order 5001 is shipped, all of them must hear about it.',
      focus: ['Source Database (Postgres)', 'Search Index (Elasticsearch)', 'Cache (Redis)', 'Data Warehouse'],
      example: 'PENDING → SHIPPED',
    },
    {
      title: 'Why not update all of them?',
      text: 'If the app writes to four systems, one write can fail. Then they disagree for ever. No transaction covers four systems.',
      focus: ['Order App', 'Source Database (Postgres)'],
      remember: 'The app should write one place.',
    },
    {
      title: 'The database already keeps a log',
      text: 'Before Postgres changes a table, it writes the change to the write-ahead log. It does this to recover from a crash. Each record has a position, called the LSN.',
      focus: ['Write-Ahead Log (WAL)'],
      example: 'LSN 0/16B3A48 · UPDATE orders id=5001',
    },
    {
      title: 'Read the log: CDC',
      text: 'Change data capture reads that log. A connector turns each record into an event with the row before and after, and publishes it to Kafka. The app is not involved.',
      focus: ['CDC Connector (Debezium)', 'Message Broker (Kafka)'],
      example: '{ "op": "u", "before": { "status": "PENDING" }, "after": { "status": "SHIPPED" } }',
    },
    {
      title: 'Polling misses things',
      text: 'You can ask the table every 5 seconds for rows with a newer updated_at. But a deleted row is gone, so you never see it. And two updates inside one window look like one.',
      focus: ['CDC Connector (Debezium)', 'Source Database (Postgres)'],
      remember: 'Polling cannot see deletes.',
    },
    {
      title: 'The slot remembers your place',
      text: 'A replication slot is a bookmark. Postgres keeps all log after it. So if the connector is down for 2 hours, nothing is lost. But the log piles up: 1.5 MB a second × 7,200 s = 10.8 GB.',
      focus: ['Write-Ahead Log (WAL)', 'CDC Connector (Debezium)'],
      remember: 'A slot nobody reads can fill the disk.',
    },
    {
      title: 'Confirm after the acknowledgement',
      text: 'The connector tells Postgres "done up to this LSN" only after Kafka confirms the write. A crash in between repeats one event. It never loses one.',
      focus: ['CDC Connector (Debezium)', 'Message Broker (Kafka)', 'Write-Ahead Log (WAL)'],
    },
    {
      title: 'Consumers must handle repeats',
      text: 'Delivery is at least once, so an event can come twice. Search writes with the LSN as version. The cache just deletes the key. The warehouse merges by id and LSN. A plain append would count ₹2,998 twice.',
      focus: ['Search Indexer', 'Cache Invalidator', 'Warehouse Loader'],
      example: 'MERGE … ON order_id AND lsn',
      remember: 'Make every consumer idempotent.',
    },
    {
      title: 'Starting on an existing table',
      text: 'The log is short, so a new connector first takes a snapshot: it copies every row, then streams from the position where it began. 12 million rows at 50k a second take 240 s.',
      focus: ['CDC Connector (Debezium)', 'Source Database (Postgres)'],
    },
  ],
  quiz: [
    {
      question: 'Why can a polling connector (WHERE updated_at > last) leave a deleted order in the search index?',
      options: ['Deletes are slower', 'The deleted row is gone, so the query cannot return it', 'Kafka drops deletes', 'Search ignores deletes'],
      answer: 1,
      why: 'A query only returns rows that exist. The log, and a trigger table, record the delete as an event.',
    },
    {
      question: 'The connector crashes after publishing an event but before saving its position. What happens on restart?',
      options: ['The event is lost', 'The event is published again, so consumers must handle repeats', 'The database rolls back', 'Kafka deletes the topic'],
      answer: 1,
      why: 'It restarts from the old position. CDC chooses a repeat over a loss, so delivery is at least once.',
    },
    {
      question: 'What is the danger of a replication slot that nobody reads?',
      options: ['It slows reads', 'It encrypts the log', 'Postgres keeps all log after it, which can fill the disk', 'It deletes old rows'],
      answer: 2,
      why: 'The slot promises to keep the log it has not confirmed. With no reader, that log grows until the disk is full.',
    },
  ],
}

export default lesson
