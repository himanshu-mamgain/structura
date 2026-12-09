# File Uploads to S3 (Presigned URLs)

> 💡 **TL;DR**: When users upload files, don't send the bytes through your own servers. Your server checks the request and gives the app a **presigned URL**: a link that allows one upload, to one place in your S3 (Amazon's Simple Storage Service) bucket, for a few minutes. The app sends the file straight to S3 with it. Files over about 100 MB use a **multipart upload**, so parts go in parallel and a dropped connection only re-sends the missing parts. You learn that an upload really finished from an S3 event, and a worker checks the real bytes before anyone else sees the file.

## What S3 and a presigned URL are

**S3** (Simple Storage Service) is Amazon's file storage. You put a file (an "object") into a **bucket** (a named container) under a **key** (its full name, like `uploads/u_481/7f3c9e2a.png`). S3 keeps it safe and serves it over HTTPS. It has no folders: a key with slashes only looks like a path.

A bucket should be **private**: nobody can read or write it without permission. Permission normally comes from AWS credentials, through IAM (Identity and Access Management: AWS's system of users, roles and what each may do). But you must never put AWS credentials in a phone app or a web page: anyone could take them.

A **presigned URL** solves this. Your server, which has credentials, signs a URL that allows exactly one action (for example "PUT this one key") until a set time. The app uses the URL without knowing any secret. S3 checks the signature and the time, and allows that one action only.

Without presigned URLs you have two bad choices: make the bucket public (anyone can fill it), or send every file through your own server (slow and expensive, as the next section shows).

## Why not upload through your own server

Follow one example: a food-delivery app where 200k users a day upload a 2 MB photo of their receipt.

| | Through your API server | Straight to S3 with a presigned URL |
|---|---|---|
| Bytes your servers carry | 391 GB a day in, and the same out to S3 | none |
| Peak traffic on your servers (10× the average) | about 370 Mbit/s | 200k small JSON requests a day |
| A 300 MB video at 20 Mbit/s | one server connection busy for 120 s | the app talks to S3 for 120 s |
| Request size limit | AWS API Gateway refuses bodies over 10 MB | 5 GB for one request, much more with multipart |

Where the numbers come from: 200k × 2 MB = 400k MB ≈ 391 GB (dividing by 1,024). Over 86,400 seconds that is about 4.6 MB a second, so a 10× peak is about 46 MB a second, which is about 370 Mbit/s. A 300 MB video at 20 Mbit/s: 20 ÷ 8 = 2.5 MB a second, and 300 ÷ 2.5 = 120 s.

So your server's job shrinks to **giving permission**, and S3, which is built for exactly this, carries the bytes.

## How it works underneath

The whole flow for one 300 MB video:

| Step | Who | What happens |
|---|---|---|
| 1 | App → Upload API | `POST /uploads` with name `demo.mp4`, type `video/mp4`, size 314,572,800 bytes |
| 2 | Upload API | Checks the user is signed in, `video/mp4` is allowed, and 300 MB is under the app's 10 GB limit for videos |
| 3 | Upload API → Files DB | Saves a row: key `uploads/u_481/7f3c9e2a.mp4`, status `pending` |
| 4 | Upload API → S3 | Starts a multipart upload and gets an `UploadId` |
| 5 | Upload API → App | Returns 38 signed URLs, one per 8 MB part |
| 6 | App → S3 | Sends the parts, 4 at a time, and keeps each part's ETag |
| 7 | App → Upload API → S3 | Completes the upload with the list of part numbers and ETags |
| 8 | S3 → queue | Sends an `ObjectCreated:CompleteMultipartUpload` event |
| 9 | Worker | Reads the first bytes, scans, starts transcoding, sets status `ready` |

An **ETag** (entity tag) is a fingerprint S3 returns for each object or part. For a simple upload it is usually the MD5 (Message Digest 5, an older hash function) hash of the content. For a multipart object it ends with a dash and the number of parts, like `"c1b5…-38"`.

### What a presigned URL contains

A presigned PUT URL looks like this. The parameters are the permission:

```text
https://media-bucket.s3.ap-south-1.amazonaws.com/uploads/u_481/7f3c9e2a.png
  ?X-Amz-Algorithm=AWS4-HMAC-SHA256
  &X-Amz-Credential=AKIA…/20261209/ap-south-1/s3/aws4_request
  &X-Amz-Date=20261209T123000Z
  &X-Amz-Expires=900
  &X-Amz-SignedHeaders=content-type;host
  &X-Amz-Signature=9c2e…
```

- `X-Amz-Algorithm`: the signing method, Signature Version 4 with an HMAC (hash-based message authentication code: a fingerprint that only someone with the secret key can make) using SHA-256 (secure hash algorithm, 256 bits).
- `X-Amz-Credential`: which access key signed it (not the secret), the day, the region and the service.
- `X-Amz-Date` and `X-Amz-Expires`: signed at 12:30 UTC, valid for 900 seconds (15 minutes), so until 12:45.
- `X-Amz-SignedHeaders`: headers that were signed too. Here `content-type`: the app must send exactly that `Content-Type`, or S3 refuses.
- `X-Amz-Signature`: the HMAC of the whole request (method, key, these parameters, the signed headers).

S3 knows the secret key too, so it rebuilds the same request, computes the signature and compares. Change the key, the method or the expiry, and the signature no longer matches: `403 SignatureDoesNotMatch`. Signing happens on your server with no network call to S3, so it takes well under a millisecond.

**How long a URL can live.** At most 7 days (604,800 seconds) when signed with an IAM user's keys. When signed with temporary credentials, such as the role of a Lambda function or an EC2 (Elastic Compute Cloud: AWS's virtual servers) instance, the URL stops working when those credentials expire, even if you asked for longer. For uploads, 5 to 15 minutes is plenty: S3 checks the time when the request starts, so a long upload that started in time still finishes.

### PUT, POST or multipart

| Method | How the app sends | Size it can carry | Can you cap the size? | Use it for |
|---|---|---|---|---|
| Presigned PUT | One `PUT` with the file as the body | Up to 5 GB | No range: only S3's 5 GB limit | Simple uploads where the size limit is checked later |
| Presigned POST | One `POST` form with policy fields, then the file | Up to 5 GB | Yes: `content-length-range` in the policy | Small files where the limit must hold (avatars, receipts) |
| Multipart | Many `PUT`s, one per part, then "complete" | 5 MB to 5 GB a part, at most 10,000 parts, up to 48.8 TiB in all | Yes, by how many part URLs you sign | Anything over about 100 MB, and anything over 5 GB |

A **presigned POST** carries a **policy**: a small JSON document, signed by your server, listing conditions. S3 checks every condition. With `["content-length-range", 1, 10485760]` S3 itself refuses a file over 10 MB (10 × 1,024 × 1,024 = 10,485,760 bytes), whatever the app claimed. A presigned PUT has no such rule.

### Multipart upload, step by step

A **multipart upload** splits one file into numbered parts that upload separately, then S3 joins them. It has three calls:

1. `CreateMultipartUpload`: returns an `UploadId`.
2. `UploadPart`, once per part, with a part number from 1 to 10,000. Each returns an ETag.
3. `CompleteMultipartUpload`: the list of part numbers and ETags. S3 joins the parts in order.

The numbers for the 300 MB video, with 8 MB parts (the usual SDK (software development kit) size):

| Item | Value | Where it comes from |
|---|---|---|
| Parts | 38 | 300 ÷ 8 = 37.5, rounded up |
| Last part | 4 MB | 300 − 37 × 8 = 4 (the last part may be under 5 MB) |
| Time at 20 Mbit/s | about 120 s | 300 MB ÷ 2.5 MB a second |
| Connection drops at 70% | 26 parts are safe | 38 × 0.7 = 26.6, so 26 whole parts |
| Left to send after the drop | 92 MB | 300 − 26 × 8 = 92 |
| Without multipart | 300 MB again | one request can't resume |

**Choosing the part size.** The largest file a part size can carry is part size × 10,000. With 8 MB parts: 80,000 MB ≈ 78 GB. For bigger files, raise the part size (S3's limit for a whole object is 48.8 TiB, which AWS also calls 50 TB). For small files, don't use multipart: a 2 MB photo would be one part, and the three calls cost more than they save. AWS suggests multipart from about 100 MB.

**Resuming.** The app (or your server) can call `ListParts` with the `UploadId` to see which parts S3 already has, then send only the rest. Save the `UploadId` and the done parts in your database (`upload_parts`) so a user can resume even after closing the app.

**Unfinished uploads cost money.** Parts of an upload that was never completed are stored and billed, but they don't show up as objects in the bucket. A lifecycle rule deletes them:

```json
{
  "Rules": [
    {
      "ID": "abort-unfinished-uploads",
      "Status": "Enabled",
      "Filter": {},
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 }
    }
  ]
}
```

`"Filter": {}` means every key in the bucket. `DaysAfterInitiation: 7` means an upload started 7 days ago and still not completed is removed with its parts.

### Letting the browser talk to S3 (CORS)

A web page on `app.example.com` that sends a `PUT` to `media-bucket.s3.ap-south-1.amazonaws.com` is talking to another site. Browsers allow that only if the other site says so, with CORS (Cross-Origin Resource Sharing: headers in which a server lists which other sites may call it). Set it on the bucket:

```json
[
  {
    "AllowedOrigins": ["https://app.example.com"],
    "AllowedMethods": ["PUT", "POST"],
    "AllowedHeaders": ["content-type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

`ExposeHeaders: ["ETag"]` matters for multipart: without it, the browser hides the `ETag` header from your code, and you can't complete the upload. `MaxAgeSeconds: 3000` lets the browser remember the answer for 50 minutes (3,000 ÷ 60), so it doesn't ask again before every part. Phone apps don't need CORS: it is a browser rule.

### After the upload: never trust the app

The app can lie, crash or be tampered with. So:

- **Learn about finished uploads from S3.** S3 Event Notifications send an `ObjectCreated` event to a queue such as SQS (Simple Queue Service: AWS's message queue). If the app crashes after uploading, you still find out. Events can arrive more than once, so the worker updates only rows that are still `pending`, and a second event changes nothing.
- **Check the real bytes.** The name `photo.png` and the header `Content-Type: image/png` are only claims. The first bytes of a file (its "magic bytes") say what it really is: a PNG (Portable Network Graphics) image starts with `89 50 4E 47`, a JPEG (a common photo format) with `FF D8 FF`, an MP4 (a common video format) has `ftyp` at byte 4, and a Windows program starts with `4D 5A` (the letters `MZ`). A ranged GET (`Range: bytes=0-15`) reads just those 16 bytes, not the whole file.
- **Scan it.** Run a virus scanner (for example ClamAV, or a managed scanning service) before the file is shown to anyone else.
- **Show it only when ready.** Until the worker sets `ready`, the file stays private and unlisted.

### Serving files back

Keep the bucket private for reading too. Two common ways:

- **A presigned GET URL** for private files (an invoice, a medical report): signed for one user, valid for a few minutes.
- **A CDN** (content delivery network) such as CloudFront for files many people view (product photos). CloudFront reads the private bucket with origin access control (a setting that lets only your CloudFront distribution read it) and caches copies near viewers. Use CloudFront signed URLs if those files are private too.

Set `Content-Disposition: attachment; filename="report.pdf"` on downloads of user files, so a browser saves an uploaded HTML file instead of opening it as a page on your domain.

## What it costs and where it stops

Prices below are for S3 Standard in Asia Pacific (Mumbai, `ap-south-1`); check the pricing page for today's numbers.

| Item | Cost or limit | What it means for the receipt app |
|---|---|---|
| Storage | about $0.025 per GB-month (first 50 TB) | 11.7k GB more each month ≈ $293 more each month |
| Data into S3 | free | uploading costs nothing in transfer |
| Upload requests | charged per 1,000 PUT, POST and part requests | a 38-part video is 40 requests (create, 38 parts, complete) |
| One PUT or POST | at most 5 GB | bigger files must use multipart |
| Multipart | parts of 5 MB to 5 GB, at most 10,000, object up to 48.8 TiB | 8 MB parts carry up to about 78 GB |
| Presigned URL | at most 7 days; less with temporary credentials | use minutes, not days |
| Write rate | at least 3,500 writes a second per key prefix | spread very busy uploads over several prefixes |

Where it stops: a presigned URL gives permission but checks nothing about the content. It can't stop a wrong file type, a virus or (for PUT) a huge file. Those checks are yours, before signing and after the upload.

## How to choose

| Your situation | Use | Why |
|---|---|---|
| Photos and documents under 10 MB, size must be capped | Presigned POST with `content-length-range` | S3 enforces the limit |
| Files up to about 100 MB, size checked after | Presigned PUT | Simplest code |
| Videos and anything over 100 MB, or users on phones | Multipart with presigned parts | Parallel parts, resume after a drop |
| Files over 5 GB | Multipart | One request can't carry more |
| Tiny files from your own backend (a generated PDF) | Upload from the server with its IAM role | The bytes are already on your server |
| You need resumable uploads across many clouds | A protocol such as tus, or a managed service | Works the same everywhere |

## ⚠️ Critical Mistakes

1. **Using the user's file name as the key.** `../../avatars/admin.png` or a name that already exists can overwrite other files. Choose the key yourself (`uploads/<user>/<uuid>`) and keep the name in the database.
2. **Trusting the app's "upload done".** Mark files ready from the S3 event (or a `HeadObject` check), not from the app.
3. **Trusting the Content-Type.** It is whatever the app sent. Check the magic bytes and scan the file.
4. **Long-lived URLs.** A 7-day upload URL can be shared and reused for a week. Use minutes.
5. **Presigned PUT when the size must be capped.** Use a POST policy, or multipart with a fixed number of signed parts.
6. **No lifecycle rule for multipart.** Abandoned parts are billed forever and you can't see them in the bucket.
7. **Forgetting `ExposeHeaders: ["ETag"]` in CORS.** Browser multipart uploads then fail at the very end.
8. **A public bucket "just for uploads".** Anyone can then fill it or read it. Keep it private and presign everything.
9. **Serving user files from your main domain as they are.** An uploaded HTML or SVG (scalable vector graphics, an image format that can hold scripts) file can run scripts there. Serve from a separate domain or force downloads.

## Interview Q&As

These were reported by candidates in real interviews.

**Q: Design a file upload/download system** ([Microsoft, LeetCode Discuss](https://leetcode.com/discuss/post/7422741/microsoft-interview-experience-se2-l61-b-fpf3/))

A: The candidate reports the interviewer cared about the entities and how uploads and downloads are triggered, and questioned every "obvious" choice. So name the entities: an `Upload` (id, user, key, declared size and type, status `pending → ready | rejected`), its `Parts` for multipart, and a `File` the user sees. The flow: the app asks for permission, the server saves a pending row and signs URLs, the bytes go to S3, an S3 event moves the row to `ready` after checks. Downloads use a short presigned GET or a CDN. Say this in the interview: "My server gives permission and keeps the state; storage carries the bytes; and an event, not the client, says an upload finished."

**Q: Design an image upload/download service** ([Microsoft, PracHub](https://prachub.com/interview-questions/design-an-image-upload-download-service))

A: The report asks for APIs including single and multipart uploads and image variants. APIs: `POST /images` (returns a presigned POST, capped at 10 MB), `POST /images/multipart` for large images, `POST /images/{id}/complete`, `GET /images/{id}` (a presigned GET or CDN URL) and `GET /images/{id}/variants`. After the `ObjectCreated` event, a worker checks the magic bytes, strips location data from photos, and makes variants (for example 150 px, 600 px and 1,200 px wide) under keys like `images/{id}/600.webp`. Variants are served through the CDN with long cache times, because a variant's key never changes. Say this: "The upload path and the processing path are separate; the client never waits for thumbnails."

**Q: Design a system for a file upload feature (in a chat app)** ([Legora, PracHub](https://prachub.com/interview-experiences/legora-software-engineer-interview-experience-a-system-design-round-with-almost-no-coding))

A: The candidate's notes: use a presigned URL so uploads don't use the server's bandwidth, and expect follow-ups on how long an upload will take and how parsing happens after it. For progress: the browser knows how many bytes it has sent (`XMLHttpRequest` upload progress events, or finished parts for multipart), so the app shows progress itself; the server doesn't need to. For a time estimate: bytes left ÷ recent speed (92 MB left at 2.5 MB a second ≈ 37 s). For parsing (say, reading text from a PDF): the S3 event puts a job on a queue, a worker parses it, and the chat shows "processing" until the row says ready. Say this: "Uploading and processing are two jobs with two statuses, and the app polls or gets a push when the second one is done."

**Q: Design a Cloud File Storage Service** ([Harvey, PracHub](https://prachub.com/interview-questions/design-a-cloud-file-storage-service-2))

A: This is a bigger design (folders, sharing, sync), but the report asks for resumable large-file handling. Uploads are the multipart flow here: the server keeps the `UploadId` and finished parts, so a client that reconnects calls `ListParts` and sends only what is missing. For sync, go further and split files into content-addressed blocks (see [file sync](/?topic=file-sync&read)), so editing one page of a 1 GB file re-uploads one block, not the file.

Follow-ups interviewers push with:

**Q: What stops a user from uploading a 50 GB file with your URL?**

A: For a presigned PUT, only S3's 5 GB limit per request, so check sizes another way: use a presigned POST with `content-length-range`, or for multipart sign only as many part URLs as the declared size needs (a 1 GB limit with 8 MB parts is 128 URLs). Then the worker compares the real size from the event with the limit and deletes anything over it.

**Q: How do you know the upload really finished?**

A: From S3, not the app: an `ObjectCreated` event to a queue, or a `HeadObject` call that returns the real size and ETag. The app's "done" message is only a hint to check sooner.

**Q: Why not just make the bucket public for writes?**

A: Anyone could then write anything, of any size, to any key, and you'd pay for it. A presigned URL limits the action, the key and the time, and is tied to a user you checked.

**Q: What breaks at 10× the uploads?**

A: Not the signing: it is local maths on your server. Watch S3's write rate per key prefix (at least 3,500 writes a second), the queue and worker capacity for processing, and the database writes for upload rows. Spread keys over prefixes and scale workers on queue length.

**Q: How would you test it?**

A: Unit-test the checks (types, sizes, key format). Test against a local S3 such as MinIO: an expired URL gets 403, a POST over the size limit is refused, a multipart upload resumes after killing the client halfway. Send the same S3 event twice and check the row changes once.

## Related topics

- [Object storage (S3-style)](/?topic=object-storage&read): how S3 stores the bytes underneath.
- [AWS IAM](/?topic=aws-iam&read): the roles and policies that let your server sign URLs.
- [CDN](/?topic=cdn&read): serving the uploaded files fast.
- [Message queue](/?topic=message-queue&read): the queue between S3 events and the worker.
- [File sync](/?topic=file-sync&read): chunked, deduplicated uploads for a Dropbox-like product.

## Sources

- [Amazon S3: Download and upload objects with presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)
- [Amazon S3: Multipart upload limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html)
- [Amazon S3: Authenticating requests with query parameters (Signature Version 4)](https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html)
- [Amazon S3: Creating a POST policy](https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-HTTPPOSTConstructPolicy.html)
- [Amazon S3: Configuring a lifecycle rule to delete incomplete multipart uploads](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpu-abort-incomplete-mpu-lifecycle-config.html)
- [Amazon S3: Event notifications](https://docs.aws.amazon.com/AmazonS3/latest/userguide/EventNotifications.html)
- [Amazon S3 pricing](https://aws.amazon.com/s3/pricing/)

## Why This Matters

Almost every product lets users upload something: a profile photo, a receipt, a resume, a video. Done the simple way, uploads eat your servers' bandwidth, fail on big files and let harmful files through. Presigned URLs, multipart uploads and checks after the upload are the standard answer, and interviewers use "design file upload" to see whether you know where the bytes should go, how to resume, and why you never trust the client.
