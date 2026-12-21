import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Photos are big, posts are small',
      text: 'A phone photo is about 3 MB. The post that points to it, with a caption and a time, is about 300 bytes. That is 10,000 times smaller. So the photo and the post must travel on different paths.',
      focus: ['Phone (App)', 'Posts DB (Postgres)'],
      remember: 'Photos go in object storage. The database keeps only a key.',
    },
    {
      title: 'Upload straight to storage',
      text: 'The app asks the Upload Service for a pre-signed URL. It is an address with a signature inside, good for one file and 10 minutes. The phone sends the photo to storage itself, so the API servers never carry it.',
      focus: ['Phone (App)', 'API Gateway', 'Upload Service', 'Photo Storage (S3)'],
      example: 'peak: 694 uploads a second × 2 MB = 1.4 GB a second\nthrough the API. With a pre-signed URL: about 0.',
    },
    {
      title: 'Make smaller copies',
      text: 'When the upload ends, storage adds a job to a queue. A Resize Worker makes three copies: 150, 640 and 1080 pixels wide. They are 6, 70 and 180 KB, so a phone downloads 70 KB instead of 3 MB.',
      focus: ['Image Jobs (Queue)', 'Resize Worker', 'Photo Storage (S3)'],
      example: '6 + 70 + 180 = 256 KB of copies for each photo',
    },
    {
      title: 'Show the post when it is ready',
      text: 'The post appears only after the three copies exist. Otherwise followers would see a broken image. If a worker crashes, the job goes back in the queue and another worker repeats it. That is safe because it writes the same files.',
      focus: ['Resize Worker', 'Post Service', 'Posts DB (Postgres)'],
    },
    {
      title: 'Prepare the feed ahead',
      text: 'Most people open the feed far more often than they post. So when you post, the Fan Out Worker puts your post id into each follower\'s feed list in Redis. A feed open is then one list read.',
      focus: ['Fan Out Worker', 'Follow Graph Service', 'Feed Cache (Redis)', 'Feed Service'],
      example: '180 followers ÷ 200k writes a second = 0.9 ms',
    },
    {
      title: 'Celebrities are different',
      text: 'A star with 30 million followers would need 30 million writes for one post. At 200k a second that is 150 seconds. So above 500k followers the post is not pushed. The Feed Service adds it when each follower opens the feed.',
      focus: ['Fan Out Worker', 'Feed Service', 'Posts DB (Postgres)'],
      remember: 'Push where it is cheap. Pull where it is not.',
    },
    {
      title: 'The CDN serves the images',
      text: 'A CDN is a set of servers near your users. It keeps popular images, so about 95 in 100 downloads never reach storage. One feed screen is 12 photos × 70 KB = 840 KB.',
      focus: ['CDN', 'Photo Storage (S3)', 'Phone (App)'],
      example: '2 billion feeds × 12 photos × 70 KB ≈ 1.7 PB a day\n5% reach storage ≈ 84 TB',
    },
    {
      title: 'Likes: a row and a counter',
      text: 'A like saves one row with a key of post and user, so a double tap counts once. It also adds 1 to a Redis counter so the number shows fast. A viral photo splits its counter into 16 keys so no single key is overloaded.',
      focus: ['Like Service', 'Posts DB (Postgres)', 'Feed Cache (Redis)'],
      example: '12,000 likes a second ÷ 16 keys = 750 on each key',
    },
  ],
  quiz: [
    {
      question: 'Why does the phone upload the photo straight to storage?',
      options: ['Storage is faster than the phone', 'So the API servers never carry the big files', 'To skip resizing', 'To avoid using a CDN'],
      answer: 1,
      why: 'A pre-signed URL lets the phone write one file to storage. The API only hands out the URL, so photo bytes never pass through it.',
    },
    {
      question: 'A star with 30 million followers posts. What does the design do?',
      options: ['Pushes the post to every feed', 'Skips the push and merges the post when followers open their feed', 'Blocks the post', 'Resizes it 30 million times'],
      answer: 1,
      why: '30 million writes at 200k a second would take 150 seconds. Pulling the few celebrity posts at read time costs only a few extra reads.',
    },
    {
      question: 'Why split a hot like counter into 16 keys?',
      options: ['To make likes private', 'So one Redis key does not take every write', 'To store likes for longer', 'To avoid saving the like row'],
      answer: 1,
      why: 'Each key takes about a sixteenth of the writes. To read the total, add the 16 values.',
    },
  ],
}

export default lesson
