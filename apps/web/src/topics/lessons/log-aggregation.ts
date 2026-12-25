import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Why gather logs',
      text: 'Every program writes log lines. With 2,000 servers, and containers that live for minutes, the file you need may be gone or on a machine you can\'t find. Log aggregation copies every line to one place you can search.',
      focus: ['Services (write log lines)', 'Engineer (search and dashboards)'],
      example: '2,000 hosts × 50 lines a second\n= 100k lines a second',
    },
    {
      title: 'An agent on every host',
      text: 'A small program on each host reads new lines, adds the host name, groups 500 lines into a batch and sends it. It must never slow the app. If its buffer is full, it drops old low-value lines instead of waiting.',
      focus: ['Services (write log lines)', 'Log Agent (on every host)'],
      example: 'batch of 500 lines ≈ 73 KB\n+ host=web-12',
      remember: 'Logging must never block the app.',
    },
    {
      title: 'A buffer for bursts',
      text: 'Indexers have a limit. In the test, two of them took 2,756 lines a second. A storm sent 6,000 a second for 10 seconds. Kafka stored the extra on disk. The backlog peaked at 32,440 lines, and then it drained. Nothing was lost.',
      focus: ['Log Agent (on every host)', 'Kafka Buffer (logs topic)', 'Indexers (parse and index)'],
      example: '6,000 − 2,756 = 3,244 extra a second\n× 10 s ≈ 32,440 lines waiting',
    },
    {
      title: 'No buffer, lost lines',
      text: 'The same storm, sent straight to the indexers, filled the agents\' small buffers. 27,440 of 110k lines were dropped, 24.9%. They were mostly the error lines you needed.',
      focus: ['Log Agent (on every host)', 'Indexers (parse and index)'],
      remember: 'A queue turns a lost line into a late line.',
    },
    {
      title: 'JSON beats plain text',
      text: 'A JSON line names its fields, so an indexer parses it in about 0.4 ms. Plain text needs a regular expression, about 1.0 ms, and breaks when a message changes. Add a trace id so one search follows a request across services.',
      focus: ['Indexers (parse and index)'],
      example: '{"level":"ERROR","service":"payments",\n "msg":"card declined","trace_id":"t-91"}',
    },
    {
      title: 'Index every word?',
      text: 'A full-text index lists, for each word, the lines that have it. Search is fast, but 110k lines gave an index of 5.4 MB for 2.7 MB of data, 1.99 times as big. Order numbers are almost all different, so they fill the index.',
      focus: ['Indexers (parse and index)', 'Hot Search Index (7 days)'],
      example: 'declined → [line 18, line 204, …]\n291 lines read',
    },
    {
      title: 'Or only the labels',
      text: 'A labels-only index records just service and level. The index was 3 KB, about 1,000 times smaller. A search picks the stream, then reads its lines: 42,227 lines to find 291. Slower to search, much cheaper to run.',
      focus: ['Hot Search Index (7 days)', 'Object Storage (compressed chunks)', 'Query API'],
      example: 'payments + ERROR → 42,227 lines read\n→ 291 say "card declined"',
      remember: 'Keep labels to a few values. Never use an order id.',
    },
    {
      title: 'Hot, cold, deleted',
      text: 'New logs are searched often, old logs rarely. Keep 7 days in the fast index, 30 days as compressed chunks in object storage, then delete. At 2.16 TB a day raw, compressed 6 times is 360 GB a day, so 30 days is 10.8 TB.',
      focus: ['Hot Search Index (7 days)', 'Object Storage (compressed chunks)', 'Retention Job (tiering)'],
      example: '2.16 TB ÷ 6 = 360 GB a day\n× 30 days = 10.8 TB',
      remember: 'Set retention on day one.',
    },
  ],
  quiz: [
    {
      question: 'A storm sends more lines than the indexers can take. What does a Kafka buffer do?',
      options: ['Drops the extra lines', 'Stores them on disk so the indexers catch up later', 'Slows the app', 'Deletes old logs'],
      answer: 1,
      why: 'Kafka keeps lines in order on disk. The backlog grows during the storm and drains after it, so nothing is lost. Search is only late.',
    },
    {
      question: 'Why is a labels-only index so much smaller than a full-text index?',
      options: ['It compresses better', 'It records a few labels, not every word and id', 'It deletes the lines', 'It uses fewer servers for storage only'],
      answer: 1,
      why: 'Full-text adds an entry for every word, and ids are almost all different. Labels-only keeps one stream per service and level, so the index stays tiny.',
    },
    {
      question: 'What happens when a service\'s log agent buffer is full?',
      options: ['The service waits until it is free', 'The service crashes', 'The agent drops the least important lines and the service carries on', 'The agent deletes the file'],
      answer: 2,
      why: 'Logging must never take the app down. The agent drops old low-value lines, such as INFO, and counts them.',
    },
  ],
}

export default lesson
