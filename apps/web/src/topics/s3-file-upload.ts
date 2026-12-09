import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// One real upload, worked out from the input: a photo or a video, sent through your server or
// straight to S3, in one request or in parts, on a line that may drop at 70%. Sizes are in MB of
// 1,024 × 1,024 bytes (MiB), as S3's limits are. The upload speed is 20 Mbit/s = 2.5 MB a second.
// S3 limits (AWS docs, checked Dec 2026): one PUT or POST ≤ 5 GB; multipart parts 5 MB to 5 GB,
// at most 10,000 of them; presigned URLs live at most 7 days (604,800 s).

const SPEED = 2.5 // MB a second
const PART = 8 // MB, the AWS SDKs' and CLI's usual part size
const SINGLE_MAX = 5 * 1024 // MB: the most one PUT or POST may carry

const SIZES = ['2 MB profile photo', '300 MB video', '8 GB video']
const MB = [2, 300, 8192]
const METHODS = ['Through your API server', 'Presigned PUT URL', 'Presigned POST (size rule)', 'Multipart, presigned parts']
const NETWORK = ['Stable', 'Drops at 70%']
const CONTENT = ['Real file', 'An .exe renamed to .png or .mp4']

const size = (mb: number) => (mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`)
const time = (s: number) => (s < 60 ? `${+s.toFixed(1)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${+(s / 3600).toFixed(1)} h`)

const simulator: Simulator = {
  fields: [
    { id: 'file', label: 'File', options: SIZES },
    { id: 'method', label: 'How it is sent', options: METHODS },
    { id: 'network', label: 'Network', options: NETWORK },
    { id: 'content', label: 'What is really inside', options: CONTENT },
  ],
  defaults: { file: SIZES[1], method: METHODS[3], network: NETWORK[1], content: CONTENT[0] },
  run(values) {
    const i = Math.max(0, SIZES.indexOf(values.file))
    const mb = MB[i]
    const photo = i === 0
    const method = METHODS.includes(values.method) ? values.method : METHODS[1]
    const drops = values.network === NETWORK[1]
    const fake = values.content === CONTENT[1]
    const key = `uploads/u_481/${photo ? '7f3c9e2a.png' : '7f3c9e2a.mp4'}`
    const type = photo ? 'image/png' : 'video/mp4'
    const limit = photo ? 10 : 10 * 1024 // MB: the app's own rule for this kind of file
    const steps: Trace['steps'] = []

    steps.push({
      text: `The user picks a ${size(mb)} file. The app asks the Upload API for permission first, with the file's name, type and size. Allowed? checks that the user is signed in, the type is one the app accepts, and the size is under the app's limit for ${photo ? 'photos (10 MB)' : 'videos (10 GB)'}.`,
      nodes: ['User (browser or app)', 'Upload API (presign)', 'Allowed? (auth, type, size)'],
      data: `POST /uploads\n{ "name": "${photo ? 'me.png' : 'demo.mp4'}", "type": "${type}", "size": ${mb * 1024 * 1024} }`,
    })

    if (mb > limit) {
      steps.push({
        text: `${size(mb)} is over the app's ${size(limit)} limit for this kind of file, so the API says no before a single byte moves. Checking the declared size first is cheap, but it is only a claim: the presigned POST rule or the worker must still check the real size.`,
        nodes: ['Allowed? (auth, type, size)'],
        data: `← 413 Payload Too Large\n{ "error": "Videos can be at most 10 GB", "size": "${size(mb)}" }`,
      })
      return { input: `${size(mb)} · over the app's ${size(limit)} limit → refused before upload`, steps }
    }

    steps.push({
      text: 'The API saves a row with status "pending" and a key it chose itself (never the user\'s file name), so it can later tell finished uploads from abandoned ones.',
      nodes: ['Upload API (presign)', 'Files DB (uploads table)'],
      data: `INSERT INTO uploads (id, user_id, s3_key, declared_type, declared_size, status)\nVALUES ('7f3c9e2a', 'u_481', '${key}', '${type}', ${mb * 1024 * 1024}, 'pending');`,
    })

    const secs = mb / SPEED
    if (method === METHODS[0]) {
      steps.push({
        text: `The app sends the whole file to your API server, which sends it on to S3. Every byte crosses your server twice (in and out), and one request is busy for ${time(secs)} at 20 Mbit/s. 1k users doing this at once is ${size(mb * 1000)} flowing through your servers.`,
        nodes: ['User (browser or app)', 'Upload API (presign)', 'S3 Bucket (private)'],
        data: `POST /uploads/7f3c9e2a/file   (${size(mb)} body)\n→ server streams it to S3 with its own IAM role\nbusy: ${time(secs)} · server bandwidth: ${size(mb)} in + ${size(mb)} out`,
      })
      if (drops && mb <= 10) {
        steps.push({
          text: `At 70% the connection drops. Your server has received ${size(Math.round(mb * 0.7 * 10) / 10)} and must throw it away; the app sends the whole file again, through your server again.`,
          nodes: ['User (browser or app)', 'Upload API (presign)'],
          data: `POST /uploads/7f3c9e2a/file ✕ connection reset at 70%\nretry: ${size(mb)} again, through your server`,
        })
      }
      if (mb > 10) {
        steps.push({
          text: 'Many front doors cap the size of a request body: AWS API Gateway allows 10 MB, and many load balancers and proxies have their own limit. A 300 MB body is cut off before it reaches your code. This is the main reason to upload straight to S3.',
          nodes: ['Upload API (presign)'],
          data: '← 413 Request Entity Too Large (API Gateway: payload over 10 MB)',
        })
        return { input: `${size(mb)} through the API server → refused by the 10 MB body limit`, steps }
      }
    } else if (method !== METHODS[3] && mb > SINGLE_MAX) {
      steps.push({
        text: `One PUT or POST can carry at most 5 GB. S3 refuses ${size(mb)} in a single request, whatever the URL says. Files this big must use a multipart upload.`,
        nodes: ['User (browser or app)', 'S3 Bucket (private)'],
        data: `PUT /${key}  (${size(mb)})\n← 400 Bad Request\n<Code>EntityTooLarge</Code><MaxSizeAllowed>5368709120</MaxSizeAllowed>`,
      })
      return { input: `${size(mb)} in one request → EntityTooLarge (5 GB is the most)`, steps }
    } else if (method === METHODS[1] || method === METHODS[2]) {
      const post = method === METHODS[2]
      steps.push({
        text: post
          ? `The API signs a POST policy for exactly this key, with a size rule (content-length-range 0 to ${size(limit)}) and the content type. It is valid for 15 minutes. S3 itself will refuse a bigger file, so the declared size can't lie.`
          : 'The API signs a URL that allows one PUT to exactly this key for 15 minutes (900 s). The URL carries the signature, so the app needs no AWS keys. A presigned PUT can\'t limit the size to a range: only S3\'s own 5 GB limit applies.',
        nodes: ['Upload API (presign)', 'User (browser or app)'],
        data: post
          ? `{ "url": "https://media-bucket.s3.ap-south-1.amazonaws.com/",\n  "fields": { "key": "${key}", "Content-Type": "${type}", "Policy": "eyJleHBpcmF0aW9u…", "X-Amz-Signature": "4f1c…" } }\nPolicy: ["content-length-range", 0, ${limit * 1024 * 1024}]`
          : `https://media-bucket.s3.ap-south-1.amazonaws.com/${key}\n  ?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=…%2Fap-south-1%2Fs3%2Faws4_request\n  &X-Amz-Date=20261209T123000Z&X-Amz-Expires=900&X-Amz-SignedHeaders=content-type%3Bhost&X-Amz-Signature=9c2e…`,
      })
      if (drops) {
        steps.push({
          text: `At 70% (${size(Math.round(mb * 0.7))} sent, ${time(secs * 0.7)} in) the connection drops. One request means one try: S3 keeps nothing, so the app starts again from 0 and sends all ${size(mb)} again. On a phone that switches networks, this can happen again and again.`,
          nodes: ['User (browser or app)', 'S3 Bucket (private)'],
          data: `${post ? 'POST' : 'PUT'} … ✕ connection reset at ${size(Math.round(mb * 0.7))} of ${size(mb)}\nretry: send ${size(mb)} again (wasted: ${size(Math.round(mb * 0.7))})`,
        })
      }
      steps.push({
        text: `The bytes go from the app straight to the S3 Bucket (private): ${time(secs)} at 20 Mbit/s, with none of it through your servers. S3 answers 200 (PUT) or 204 (POST) with the object's ETag (a fingerprint of its content).`,
        nodes: ['User (browser or app)', 'S3 Bucket (private)'],
        data: `${post ? 'POST /  (multipart/form-data with the fields, then the file)' : `PUT /${key}?X-Amz-…\nContent-Type: ${type}`}\n← ${post ? '204 No Content' : '200 OK'}\nETag: "d41d8cd98f00b204e9800998ecf8427e"`,
      })
    } else {
      const parts = Math.ceil(mb / PART)
      const last = mb - (parts - 1) * PART
      steps.push({
        text: `The API starts a multipart upload and gets an UploadId. The file is split into ${parts} ${parts === 1 ? 'part' : 'parts'} of ${PART} MB${parts > 1 && last !== PART ? ` (the last is ${size(last)})` : ''}, and the API signs one URL per part. S3 allows 5 MB to 5 GB a part, and at most 10,000 parts.`,
        nodes: ['Upload API (presign)', 'S3 Bucket (private)', 'Files DB (uploads table)'],
        data: `CreateMultipartUpload ${key}\n→ UploadId: "VXBsb2FkSWQ…"\nsigned URLs: PUT …?partNumber=1&uploadId=VXBsb2FkSWQ… … partNumber=${parts}`,
      })
      if (drops && parts > 1) {
        const done = Math.floor(parts * 0.7)
        const left = mb - done * PART
        steps.push({
          text: `At 70% the connection drops. Parts 1 to ${done} are already safe in S3, so the app asks which parts S3 has (ListParts) and sends only parts ${done + 1} to ${parts}: ${size(left)} instead of the whole ${size(mb)}.`,
          nodes: ['User (browser or app)', 'S3 Bucket (private)', 'Upload API (presign)'],
          data: `✕ dropped during part ${done + 1}\nListParts → parts 1…${done} present (${size(done * PART)})\nresume: parts ${done + 1}…${parts} (${size(left)}) · saved ${size(done * PART)} of re-sending`,
        })
      }
      steps.push({
        text: `The app sends the parts straight to S3, 4 at a time, and keeps each part's ETag. Then it asks the API to complete the upload with the list of part numbers and ETags. S3 joins the parts into one object. Total: about ${time(secs)} at 20 Mbit/s.`,
        nodes: ['User (browser or app)', 'S3 Bucket (private)', 'Upload API (presign)'],
        data: `CompleteMultipartUpload ${key}\n{ "Parts": [ { "PartNumber": 1, "ETag": "\\"a54357aff0632cce46d942af68356b38\\"" }, … ${parts} parts ] }\n← 200 OK  ETag: "c1b5…-${parts}"   (a multipart ETag ends with -<number of parts>)`,
      })
      steps.push({
        text: 'If the user gives up, the finished parts stay in S3 and are billed, but they are invisible in the bucket. A Lifecycle Rule (abort old parts) deletes unfinished uploads after 7 days.',
        nodes: ['Lifecycle Rule (abort old parts)', 'S3 Bucket (private)'],
        data: '{ "Rules": [ { "ID": "abort-unfinished", "Status": "Enabled", "Filter": {},\n    "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 } } ] }',
      })
    }

    steps.push({
      text: 'S3 sends an ObjectCreated event to the Upload Events Queue (SQS). This is how your system learns the upload really finished: never trust the app saying "done". Events can arrive twice, so the worker must be safe to run twice.',
      nodes: ['S3 Bucket (private)', 'Upload Events Queue (SQS)'],
      data: `{ "eventName": "ObjectCreated:${method === METHODS[3] ? 'CompleteMultipartUpload' : method === METHODS[2] ? 'Post' : 'Put'}", "s3": { "bucket": { "name": "media-bucket" },\n  "object": { "key": "${key}", "size": ${mb * 1024 * 1024}, "sequencer": "0065F1A2B3C4D5E6F7" } } }`,
    })

    if (fake) {
      steps.push({
        text: `The Scan & Process Worker reads only the first bytes of the object (a ranged GET). A real ${photo ? 'PNG starts with 89 50 4E 47' : 'MP4 has "ftyp" at byte 4'}, but these bytes are 4D 5A ("MZ"), the start of a Windows program. The name and the Content-Type lied. The worker deletes the object and marks the row rejected.`,
        nodes: ['Upload Events Queue (SQS)', 'Scan & Process Worker', 'S3 Bucket (private)', 'Files DB (uploads table)'],
        data: `GET /${key}  Range: bytes=0-15\n→ 4D 5A 90 00 03 00 00 00 …  ("MZ": a Windows .exe)\nDELETE /${key}\nUPDATE uploads SET status = 'rejected', reason = 'content is not ${type}' WHERE id = '7f3c9e2a';`,
      })
      return { input: `${size(mb)} · ${method} · fake ${photo ? 'PNG' : 'MP4'} → caught by its first bytes, deleted`, steps }
    }

    steps.push({
      text: `The worker checks the first bytes match ${type}, runs a virus scan, ${photo ? 'makes 3 thumbnails' : 'starts transcoding'}, and marks the row "ready" with the real size and ETag. Only now does the app show the file.`,
      nodes: ['Scan & Process Worker', 'Files DB (uploads table)'],
      data: `UPDATE uploads SET status = 'ready', size = ${mb * 1024 * 1024}, etag = '…', completed_at = now()\nWHERE id = '7f3c9e2a' AND status = 'pending';   -- a second event changes nothing`,
    })
    steps.push({
      text: 'People view the file through the CDN (CloudFront), which reads the private bucket for them and caches it near the viewer. The bucket itself is never public.',
      nodes: ['CDN (CloudFront)', 'S3 Bucket (private)', 'User (browser or app)'],
      data: `GET https://media.example.com/${key}\n→ CloudFront (cache miss) → S3 with origin access control → cached for the next viewer`,
    })
    const note = method === METHODS[3] && drops && mb > PART ? ' · resumed after the drop' : drops && method !== METHODS[3] ? ' · restarted from 0 after the drop' : ''
    return { input: `${size(mb)} · ${method}${note} → ready`, steps }
  },
}

export const s3FileUpload: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 's3-file-upload',
  title: 'File Uploads to S3 (Presigned URLs)',
  blurb: 'Upload files straight from the app to S3: presigned URLs, multipart uploads, and checking files after they land',
  guides: ['how-to-upload-a-large-file-to-s3', 'what-happens-when-you-upload-a-file-to-amazon-s3'],
  takeaways: [
    'Don\'t send file bytes through your API servers: give the app a short-lived presigned URL and let it upload straight to S3.',
    'A presigned URL is a permission slip for one action on one key, signed by your server; it needs no AWS keys in the app.',
    'Use a presigned POST when you must cap the size; a presigned PUT can\'t, and one request can never carry more than 5 GB.',
    'Above about 100 MB, use a multipart upload: parts upload in parallel, and a dropped connection re-sends only the missing parts.',
    'Never trust the app\'s "done", its file name or its content type: learn about finished uploads from S3 events and check the real bytes.',
    'Keep the bucket private, choose the key yourself, and add a lifecycle rule that deletes unfinished multipart uploads.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'app', label: 'Your servers' },
      { id: 'aws', label: 'Amazon S3' },
    ],
    nodes: [
      { id: 'user', label: 'User (browser or app)', shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: 'Upload API (presign)', shape: 'rectangle', color: 'violet', group: 'app' },
      { id: 'check', label: 'Allowed? (auth, type, size)', shape: 'diamond', color: 'violet', group: 'app' },
      { id: 'db', label: 'Files DB (uploads table)', shape: 'rectangle', color: 'green', group: 'app' },
      { id: 's3', label: 'S3 Bucket (private)', shape: 'rectangle', color: 'green', group: 'aws' },
      { id: 'lifecycle', label: 'Lifecycle Rule (abort old parts)', shape: 'rectangle', color: 'orange', group: 'aws' },
      { id: 'queue', label: 'Upload Events Queue (SQS)', shape: 'rectangle', color: 'yellow', group: 'app' },
      { id: 'worker', label: 'Scan & Process Worker', shape: 'rectangle', color: 'orange', group: 'app' },
      { id: 'cdn', label: 'CDN (CloudFront)', shape: 'rectangle', color: 'red', group: null },
    ],
    edges: [
      { from: 'user', to: 'api', label: 'POST /uploads (name, type, size)', dashed: false },
      { from: 'api', to: 'check', label: 'check', dashed: false },
      { from: 'api', to: 'db', label: 'row: pending', dashed: false },
      { from: 'api', to: 'user', label: 'presigned URL(s)', dashed: true },
      { from: 'user', to: 's3', label: 'PUT / POST / parts (the bytes)', dashed: false },
      { from: 'lifecycle', to: 's3', label: 'delete unfinished uploads', dashed: true },
      { from: 's3', to: 'queue', label: 'ObjectCreated event', dashed: false },
      { from: 'queue', to: 'worker', label: 'one message per file', dashed: false },
      { from: 'worker', to: 's3', label: 'read first bytes, scan', dashed: false },
      { from: 'worker', to: 'db', label: 'ready / rejected', dashed: false },
      { from: 'cdn', to: 's3', label: 'read (origin access)', dashed: true },
      { from: 'user', to: 'cdn', label: 'view the file', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'uploads',
        name: 'uploads',
        columns: [
          { name: 'id', type: 'uuid', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'uuid', pk: false, fk: null, nullable: false, unique: false },
          { name: 's3_key', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'original_name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'declared_type', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'declared_size', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'size', type: 'bigint', pk: false, fk: null, nullable: true, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'multipart_upload_id', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'etag', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'completed_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(user_id, created_at): a user\'s files, newest first', '(status, created_at) WHERE status = \'pending\': find abandoned uploads'],
      },
      {
        id: 'upload_parts',
        name: 'upload_parts',
        columns: [
          { name: 'upload_id', type: 'uuid', pk: true, fk: 'uploads.id', nullable: false, unique: false },
          { name: 'part_number', type: 'int', pk: true, fk: null, nullable: false, unique: false },
          { name: 'etag', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'size', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [{ from: 'uploads', to: 'upload_parts', kind: 'one-to-many', label: 'has parts (multipart)' }],
  },
  explanation: {
    title: 'File Uploads to S3 (Presigned URLs)',
    summary:
      'An app should upload files straight to S3, not through your servers. Your Upload API checks the request, saves a "pending" row and signs a presigned URL: a link that allows one upload to one key for a few minutes. The app sends the bytes to S3 with it. Big files use a multipart upload, so parts go in parallel and a dropped connection resumes. S3 then sends an event, and a worker checks the real bytes, scans them and marks the file ready.',
    sections: [
      {
        heading: 'Overview',
        body: 'Users upload profile photos, receipts, PDFs and videos. The simple way, sending the file to your API server, makes your servers carry every byte twice and hold a connection open for minutes. API gateways also cap request bodies (AWS API Gateway: 10 MB).\n\nThe better way: your server only gives permission, and the bytes go straight to S3. Try the simulator: send an 8 GB video in one request, drop the connection at 70% with and without multipart, or upload a program renamed to .png.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Let signed-in users upload photos (up to 10 MB) and videos (up to 10 GB).\n- Survive a dropped connection on a phone.\n- Show a file only after it has been checked.\n\nHow well:\n- App servers never carry the file bytes.\n- No AWS keys in the app, and no public bucket.\n- Files that are too big, the wrong type or harmful never reach other users.',
      },
      {
        heading: 'Capacity estimates',
        body: '- 200k photo uploads a day × 2 MB ≈ 391 GB a day.\n- Averaged over 86,400 seconds, that is about 4.6 MB a second; at a 10× peak, about 370 Mbit/s. Through your servers, that is bandwidth you pay for twice (in and out).\n- Straight to S3, your servers handle only 200k small JSON requests a day (about 2.3 a second).\n- Storage grows about 11.7k GB a month. In Mumbai (ap-south-1), S3 Standard is about $0.025 per GB-month, so each month of uploads adds about $293 a month to the bill. Data sent into S3 is free.\n- A 300 MB video at 20 Mbit/s (2.5 MB a second) takes 120 s. In 8 MB parts it is 38 parts.',
      },
      {
        heading: 'Step by step',
        body: '1. The User (browser or app) asks the Upload API (presign) to upload, with the name, type and size.\n2. Allowed? (auth, type, size) checks the user and the declared type and size.\n3. The API saves a pending row in the Files DB (uploads table), with a key it chose.\n4. It returns a presigned URL (or one per part for a multipart upload) valid for 15 minutes.\n5. The app sends the bytes straight to the S3 Bucket (private).\n6. S3 sends an ObjectCreated event to the Upload Events Queue (SQS).\n7. The Scan & Process Worker reads the first bytes, scans the file, makes thumbnails and marks the row ready or rejected.\n8. Viewers get the file through the CDN (CloudFront). The Lifecycle Rule (abort old parts) deletes unfinished multipart uploads.',
      },
      {
        heading: 'Components',
        body: '- User (browser or app): picks the file, asks for permission, uploads the bytes to S3.\n- Upload API (presign): signs presigned URLs and starts and completes multipart uploads. It never touches the bytes.\n- Allowed? (auth, type, size): the checks before signing: who the user is, which types and sizes are allowed, and quotas.\n- Files DB (uploads table): one row per upload: key, declared and real size, status (pending, ready, rejected).\n- S3 Bucket (private): stores the files. Blocks public access; only signed requests and the CDN can read it.\n- Lifecycle Rule (abort old parts): deletes multipart uploads that were never completed, after 7 days.\n- Upload Events Queue (SQS): receives S3\'s ObjectCreated events, so finished uploads are noticed even if the app never says so.\n- Scan & Process Worker: checks the real bytes, scans for viruses, makes thumbnails, and updates the row.\n- CDN (CloudFront): serves files to viewers from a cache near them, reading the private bucket with origin access control.',
      },
      {
        heading: 'Key decisions',
        body: '- Presigned PUT for simple uploads; presigned POST when you must cap the size (a POST policy can say "at most 10 MB"; a PUT can\'t).\n- Multipart above about 100 MB (AWS\'s advice), and always above 5 GB.\n- Short expiry: 5 to 15 minutes for a single upload. A URL lives at most 7 days, and less if signed with temporary credentials.\n- The server chooses the key (`uploads/<user>/<uuid>`), never the user\'s file name.\n- Trust S3 events and the real bytes, not the app\'s "done" or its content type.',
      },
      {
        heading: 'Scaling and failure',
        body: '- The app dies mid-upload: the row stays pending; a nightly job removes pending rows older than a day, and the lifecycle rule removes their parts.\n- The same event arrives twice: the worker updates only rows still pending, so the second time changes nothing.\n- The URL expires mid-upload: the app asks for a new one; a multipart upload keeps its finished parts.\n- Very many uploads: the API only signs URLs (fast, no network call to S3), so it scales easily. S3 handles at least 3,500 writes a second per key prefix; spread keys across prefixes for more.\n- A harmful file: it stays private and unseen until the worker marks it ready.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why not upload through your own server?\n- What stops a user from uploading a 50 GB file with your URL?\n- How do you resume a 2 GB upload after the phone loses signal?\n- How do you know the upload really finished?\n- How do you stop someone uploading malware named photo.png?\n- What happens to multipart uploads that never finish?\n- How would you let users download private files?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Signing a presigned PUT URL (server)',
        language: 'javascript',
        source: `// npm i @aws-sdk/client-s3 @aws-sdk/s3-request-presigner
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { randomUUID } from 'node:crypto'

const s3 = new S3Client({ region: 'ap-south-1' })
const ALLOWED = { 'image/png': 10, 'image/jpeg': 10, 'video/mp4': 10240 } // max MB per type

export async function startUpload(user, { name, type, size }) {
  const maxMb = ALLOWED[type]
  if (!maxMb || size > maxMb * 1024 * 1024) throw new Error('Type or size not allowed')
  // We choose the key: a user's file name can contain "../" or overwrite someone else's file.
  const key = \`uploads/\${user.id}/\${randomUUID()}\`
  await db.insert('uploads', { user_id: user.id, s3_key: key, original_name: name, declared_type: type, declared_size: size, status: 'pending' })
  const url = await getSignedUrl(s3, new PutObjectCommand({ Bucket: 'media-bucket', Key: key, ContentType: type }), {
    expiresIn: 900, // seconds: 15 minutes is enough to start a single upload
  })
  return { key, url } // the app sends: PUT url, with the same Content-Type header
}`,
        versions: [
          {
            language: 'java',
            source: `// AWS SDK for Java v2: software.amazon.awssdk:s3
S3Presigner presigner = S3Presigner.builder().region(Region.AP_SOUTH_1).build();

String key = "uploads/" + user.id() + "/" + UUID.randomUUID();
PutObjectRequest put = PutObjectRequest.builder()
    .bucket("media-bucket").key(key).contentType(type).build();

PresignedPutObjectRequest signed = presigner.presignPutObject(
    PutObjectPresignRequest.builder()
        .signatureDuration(Duration.ofMinutes(15))
        .putObjectRequest(put)
        .build());

return new UploadPermission(key, signed.url().toString());`,
          },
          {
            language: 'python',
            source: `import uuid, boto3

s3 = boto3.client("s3", region_name="ap-south-1")

def start_upload(user_id: str, content_type: str) -> dict:
    key = f"uploads/{user_id}/{uuid.uuid4()}"
    url = s3.generate_presigned_url(
        "put_object",
        Params={"Bucket": "media-bucket", "Key": key, "ContentType": content_type},
        ExpiresIn=900,  # seconds
    )
    return {"key": key, "url": url}`,
          },
        ],
      },
      {
        title: 'A presigned POST that caps the size',
        language: 'javascript',
        source: `// npm i @aws-sdk/s3-presigned-post
import { createPresignedPost } from '@aws-sdk/s3-presigned-post'

const { url, fields } = await createPresignedPost(s3, {
  Bucket: 'media-bucket',
  Key: key,
  Conditions: [
    ['content-length-range', 1, 10 * 1024 * 1024], // S3 itself refuses anything over 10 MB
    ['eq', '$Content-Type', 'image/png'],
  ],
  Fields: { 'Content-Type': 'image/png' },
  Expires: 600, // seconds
})

// In the browser: every field first, the file last.
const form = new FormData()
for (const [k, v] of Object.entries(fields)) form.append(k, v)
form.append('file', file)
const res = await fetch(url, { method: 'POST', body: form }) // 204 No Content when it worked`,
        versions: [
          {
            language: 'python',
            source: `post = s3.generate_presigned_post(
    Bucket="media-bucket",
    Key=key,
    Fields={"Content-Type": "image/png"},
    Conditions=[
        ["content-length-range", 1, 10 * 1024 * 1024],  # bytes
        ["eq", "$Content-Type", "image/png"],
    ],
    ExpiresIn=600,
)
# post["url"] and post["fields"] go to the app, which sends a multipart/form-data POST.`,
          },
        ],
      },
      {
        title: 'Multipart upload with presigned parts',
        language: 'javascript',
        source: `// Server: start it, and sign one URL per part.
import { CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand } from '@aws-sdk/client-s3'

const PART = 8 * 1024 * 1024 // 8 MB; S3 allows 5 MB to 5 GB a part, at most 10,000 parts

export async function startMultipart(key, size, type) {
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket: 'media-bucket', Key: key, ContentType: type }))
  const count = Math.ceil(size / PART)
  const urls = await Promise.all(Array.from({ length: count }, (_, i) =>
    getSignedUrl(s3, new UploadPartCommand({ Bucket: 'media-bucket', Key: key, UploadId, PartNumber: i + 1 }), { expiresIn: 3600 })))
  return { uploadId: UploadId, urls }
}

export const complete = (key, uploadId, parts) => s3.send(new CompleteMultipartUploadCommand({
  Bucket: 'media-bucket', Key: key, UploadId: uploadId,
  MultipartUpload: { Parts: parts.sort((a, b) => a.PartNumber - b.PartNumber) },
}))

// Browser: 4 parts at a time; each part retries on its own.
async function uploadParts(file, urls) {
  const parts = []
  let next = 0
  const worker = async () => {
    while (next < urls.length) {
      const i = next++
      const body = file.slice(i * PART, (i + 1) * PART)
      for (let attempt = 1; ; attempt++) {
        try {
          const res = await fetch(urls[i], { method: 'PUT', body })
          if (!res.ok) throw new Error(String(res.status))
          // The bucket's CORS rule must list ETag under ExposeHeaders, or this is null.
          parts.push({ PartNumber: i + 1, ETag: res.headers.get('ETag') })
          break
        } catch (e) {
          if (attempt === 3) throw e
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
        }
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  return parts // send these to the server's complete()
}`,
      },
      {
        title: 'The worker: check the real bytes',
        language: 'javascript',
        source: `import { GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'

// The first bytes of a file say what it really is; the name and Content-Type can lie.
const MAGIC = {
  'image/png': (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'video/mp4': (b) => String.fromCharCode(...b.slice(4, 8)) === 'ftyp',
}

export async function onObjectCreated(event) {
  for (const record of event.Records) {
    const key = decodeURIComponent(record.s3.object.key.replace(/\\+/g, ' '))
    const row = await db.one('SELECT * FROM uploads WHERE s3_key = $1', [key])
    if (!row || row.status !== 'pending') continue // a repeated event: already handled

    const head = await s3.send(new GetObjectCommand({ Bucket: 'media-bucket', Key: key, Range: 'bytes=0-15' }))
    const bytes = await head.Body.transformToByteArray()
    if (!MAGIC[row.declared_type]?.(bytes)) {
      await s3.send(new DeleteObjectCommand({ Bucket: 'media-bucket', Key: key }))
      await db.query("UPDATE uploads SET status = 'rejected' WHERE id = $1 AND status = 'pending'", [row.id])
      continue
    }
    // Then: virus scan, thumbnails or transcoding, and finally:
    await db.query("UPDATE uploads SET status = 'ready', size = $2, etag = $3, completed_at = now() WHERE id = $1 AND status = 'pending'",
      [row.id, record.s3.object.size, record.s3.object.eTag])
  }
}`,
        versions: [
          {
            language: 'python',
            source: `import urllib.parse

MAGIC = {
    "image/png": lambda b: b[:4] == b"\\x89PNG",
    "image/jpeg": lambda b: b[:3] == b"\\xff\\xd8\\xff",
    "video/mp4": lambda b: b[4:8] == b"ftyp",
}

def on_object_created(event):
    for record in event["Records"]:
        key = urllib.parse.unquote_plus(record["s3"]["object"]["key"])
        row = db.one("SELECT * FROM uploads WHERE s3_key = %s", (key,))
        if not row or row["status"] != "pending":
            continue  # a repeated event
        first = s3.get_object(Bucket="media-bucket", Key=key, Range="bytes=0-15")["Body"].read()
        check = MAGIC.get(row["declared_type"])
        if not check or not check(first):
            s3.delete_object(Bucket="media-bucket", Key=key)
            db.execute("UPDATE uploads SET status = 'rejected' WHERE id = %s AND status = 'pending'", (row["id"],))
            continue
        db.execute(
            "UPDATE uploads SET status = 'ready', size = %s, completed_at = now() WHERE id = %s AND status = 'pending'",
            (record["s3"]["object"]["size"], row["id"]),
        )`,
          },
        ],
      },
    ],
    related: ['Object storage', 'CDN', 'Message queue', 'AWS IAM'],
  },
  simulator,
}
