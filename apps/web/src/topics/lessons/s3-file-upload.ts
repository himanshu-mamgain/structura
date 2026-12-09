import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Where should the bytes go?',
      text: 'A user uploads a 300 MB video. If it goes through your API server, your server carries every byte twice and stays busy for minutes. It is better to send the bytes straight to S3.',
      focus: ['User (browser or app)', 'S3 Bucket (private)'],
      example: '300 MB at 20 Mbit/s (2.5 MB a second) = 120 s',
    },
    {
      title: 'Ask for permission first',
      text: 'The app tells the Upload API the file name, type and size. The API checks the user and the limits, and saves a "pending" row. The key is chosen by the server, never taken from the file name.',
      focus: ['Upload API (presign)', 'Allowed? (auth, type, size)', 'Files DB (uploads table)'],
      example: 'key: uploads/u_481/7f3c9e2a.mp4   status: pending',
    },
    {
      title: 'A presigned URL',
      text: 'The API signs a URL that allows one upload, to one key, for 15 minutes. The app needs no AWS keys. S3 checks the signature and the time, then accepts the file.',
      focus: ['Upload API (presign)'],
      example: '…/uploads/u_481/7f3c9e2a.png?X-Amz-Expires=900&X-Amz-Signature=9c2e…',
      remember: 'A presigned URL is a permission slip for one action on one key.',
    },
    {
      title: 'PUT or POST',
      text: 'A presigned PUT is the simplest, but it can\'t cap the size. A presigned POST carries a policy, and S3 itself refuses a file over its size limit. One request can never carry more than 5 GB.',
      focus: ['S3 Bucket (private)'],
      example: '["content-length-range", 1, 10485760]   → at most 10 MB',
    },
    {
      title: 'Multipart for big files',
      text: 'Above about 100 MB, split the file into parts and sign one URL per part. Parts go in parallel, 4 at a time. S3 joins them when the app completes the upload.',
      focus: ['User (browser or app)', 'S3 Bucket (private)', 'Upload API (presign)'],
      example: '300 MB ÷ 8 MB = 38 parts (the last one is 4 MB)',
    },
    {
      title: 'Resume after a drop',
      text: 'If the phone loses signal at 70%, the finished parts are safe in S3. The app asks which parts S3 has, and sends only the rest. Without multipart, it starts again from 0.',
      focus: ['S3 Bucket (private)'],
      example: '26 parts safe → send 92 MB, not 300 MB',
      remember: 'Multipart turns a failed upload into a few missing parts.',
    },
    {
      title: 'Clean up unfinished parts',
      text: 'Parts of an upload that never finishes are billed but hidden. A lifecycle rule deletes unfinished uploads after 7 days.',
      focus: ['Lifecycle Rule (abort old parts)'],
    },
    {
      title: 'Don\'t trust the app',
      text: 'S3 sends an event when a file lands, so you know without the app saying "done". A worker reads the first bytes to see what the file really is, scans it, and only then marks it ready.',
      focus: ['Upload Events Queue (SQS)', 'Scan & Process Worker', 'Files DB (uploads table)'],
      example: 'photo.png starting with 4D 5A ("MZ") is a Windows program → rejected',
    },
    {
      title: 'Serve it privately',
      text: 'The bucket stays private. Viewers get files through a CDN that may read the bucket, or through a short presigned GET link.',
      focus: ['CDN (CloudFront)', 'S3 Bucket (private)'],
    },
  ],
  quiz: [
    {
      question: 'You must make sure profile photos are at most 10 MB, and S3 itself must enforce it. What do you give the app?',
      options: [
        'A presigned PUT URL valid for 7 days',
        'A presigned POST with a content-length-range condition',
        'Your AWS access key, so it can upload directly',
        'A public bucket with a note about the limit',
      ],
      answer: 1,
      why: 'A POST policy can say "1 to 10,485,760 bytes", and S3 refuses anything else. A presigned PUT has no size range.',
    },
    {
      question: 'A 300 MB upload in 8 MB parts drops at 70%. With multipart, how much must the app still send?',
      options: ['300 MB', '210 MB', 'Nothing: S3 finishes it', 'About 92 MB'],
      answer: 3,
      why: '26 of the 38 parts (208 MB) are safe in S3, so only 300 − 208 = 92 MB is left.',
    },
    {
      question: 'How should your system learn that an upload really finished?',
      options: [
        'From an S3 ObjectCreated event (or a HeadObject check)',
        'When the app sends "done"',
        'When the presigned URL expires',
        'When the file name ends with .png',
      ],
      answer: 0,
      why: 'The app can crash or lie. S3 knows the object exists and its real size, so trust S3, then check the bytes.',
    },
  ],
}

export default lesson
