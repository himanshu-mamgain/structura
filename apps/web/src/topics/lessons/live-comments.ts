import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Comments on a live video',
      text: 'People watching a live match type comments, and everyone should see them within about a second. Saving one comment is easy. The hard part is showing it to everyone.',
      focus: ['Viewer (posts a comment)', 'Other Viewers (watching)'],
    },
    {
      title: 'The problem is fan-out',
      text: 'Fan-out means one message becomes many. One comment to 1 million viewers is 1 million deliveries. So the load is viewers times comments a second, not the database writes.',
      example: '1 million viewers × 200 comments a second = 200 million pushes a second',
      remember: 'The database is not the bottleneck. Delivery is.',
    },
    {
      title: 'Check first',
      text: 'The Moderation Filter checks the rate limit, a blocklist and a spam score in about 5 ms. A comment seen by 1 million people cannot be taken back, so check before you publish.',
      focus: ['API Server', 'Moderation Filter'],
    },
    {
      title: 'Two paths',
      text: 'A good comment goes two ways. The live path goes to Pub/Sub with no disk, so it is fast. The slow path goes to a queue and is saved for replay and late joiners.',
      focus: ['Moderation Filter', 'Pub/Sub (one channel per stream)', 'Comment Queue (Kafka)'],
      remember: 'Viewers never wait for a disk.',
    },
    {
      title: 'Gateways subscribe once',
      text: 'A gateway is a server that holds many viewer connections. Each gateway subscribes to the stream once, whatever the number of viewers. Pub/Sub then talks to a few servers, not to a million phones.',
      focus: ['Pub/Sub (one channel per stream)', 'Gateway A (SSE connections)', 'Gateway B (SSE connections)'],
      example: '1 million ÷ 50k per gateway = 20 gateways\n20 × 200 comments = 4k messages a second',
    },
    {
      title: 'Batch every second',
      text: 'One gateway with 50k viewers cannot write every comment to every viewer: 50k × 200 is 10 million writes a second, and one server does about 200k. So it collects comments for 1 second and sends one message.',
      focus: ['Batch & Sample (1 s tick)'],
      example: 'Writes per gateway: 10 million → 50k a second',
    },
    {
      title: 'Show 10, save all',
      text: 'A person can read about 10 comments a second. The gateway keeps 10 (pinned first, then random) and encodes the message once for all its viewers. The Comment Store still has every comment.',
      focus: ['Batch & Sample (1 s tick)', 'Comment Store (Cassandra)'],
      example: '10 × 120 B + 60 B = 1,260 B per viewer a second\nper gateway: 50k × 1,260 B = 63 MB a second',
    },
    {
      title: 'Joining late and reconnecting',
      text: 'A viewer opens one SSE connection, a one-way stream over plain HTTP. The gateway first sends the last 50 comments from the store, then the live ones. After a drop, the browser sends the last id it saw so nothing is missed.',
      focus: ['Other Viewers (watching)', 'Gateway A (SSE connections)', 'Comment Store (Cassandra)'],
      remember: 'Use ids to catch up, and de-duplicate by id.',
    },
  ],
  quiz: [
    {
      question: 'A stream has 100k viewers and 200 comments a second. What is the naive load?',
      options: ['200 writes a second', '20 million pushes a second', '100k pushes a second', '2 million pushes a second'],
      answer: 1,
      why: 'Fan-out means viewers × comments: 100,000 × 200 = 20 million pushes a second. That is why we batch and sample.',
    },
    {
      question: 'Why does each gateway subscribe to Pub/Sub only once?',
      options: ['So Pub/Sub sends gateways × comments, not viewers × comments', 'Pub/Sub only allows one subscriber', 'To save the comments to disk', 'To check spam'],
      answer: 0,
      why: 'With 20 gateways Pub/Sub sends 20 × 200 = 4k messages a second. If each viewer subscribed it would send 200 million.',
    },
    {
      question: 'The live view shows 10 of 200 comments a second. What happens to the other 190?',
      options: ['They are lost for ever', 'They are still saved in the Comment Store', 'They are shown a second later', 'They are sent to moderation again'],
      answer: 1,
      why: 'Sampling only limits the live screen, which a person can read at about 10 a second. The slow path saves every comment for replay.',
    },
  ],
}

export default lesson
