# Instagram Photo Sharing

> 💡 **TL;DR**: A photo app has three problems that look like one. **Photos are huge** (3 MB) while a post is tiny (300 bytes), so the photo bytes go straight from the phone to object storage with a **pre-signed URL** and never touch your API servers. **Phones need small images**, so a queue of workers makes three smaller copies, and a **CDN** (content delivery network: servers near the user that keep copies of popular files) delivers them. **The feed is read far more than it is written**, so for most accounts each new post id is pushed into every follower's feed ahead of time. Celebrities with millions of followers are the exception: their posts are merged in when the feed is read.

## At a glance

| Question | Answer |
|---|---|
| What the system does | Upload a photo, follow people, scroll their posts, like a photo |
| Where photo bytes go | Phone → Photo Storage (S3) directly, using a pre-signed URL |
| What the database stores | A small row per post: user, photo key, caption, time |
| Sizes made per photo | 150 px (6 KB), 640 px (70 KB), 1080 px (180 KB) |
| Resizing runs | In the background, from a queue of jobs |
| Feed for most accounts | Precomputed: a list of 500 post ids per user in Redis |
| Feed for celebrities (over 500k followers) | Merged in when the feed is read |
| How images reach the phone | CDN, with about 95% of requests answered without touching storage |
| Likes | A row for correctness, a counter for speed, split into 16 pieces when hot |
| Size at 20 million photos a day | 45 TB of new storage a day, about 16.5 PB a year |

## What the subject is

**Instagram-style photo sharing** is a service where people post photos and see a feed of photos from people they follow. Two ideas are named in the title, so here they are:
- A **photo sharing system** stores pictures and shows them to the right people quickly. Without a design for it, you would put photos in the database and serve them from the same servers as the API. The database would grow by terabytes a day and every feed would move megabytes through servers that should only be answering small questions.
- A **feed** is the page of posts you see when you open the app: the newest posts from everyone you follow. Building it by asking "what did each of my 400 follows post?" on every open is too slow when billions of feeds are opened a day.

Everything below follows from those two facts: photos are big, and feeds are read all day.

## Follow one photo all the way through

Asha has 180 followers. She posts a 3 MB brunch photo on a 20 Mbps (megabits per second) connection.

| Step | What happens | Box in the diagram |
|---|---|---|
| 1 | The app asks for permission to upload and gets a pre-signed URL, good for 10 minutes | Phone (App) → API Gateway → Upload Service |
| 2 | The phone sends 3 MB straight to storage: 3 MB × 8 bits ÷ 20 Mbps = 1.2 s | Phone (App) → Photo Storage (S3) |
| 3 | Storage adds an "upload done" job to the queue | Photo Storage (S3) → Image Jobs (Queue) |
| 4 | A worker writes 150 px, 640 px and 1080 px copies: 6 + 70 + 180 = 256 KB | Resize Worker → Photo Storage (S3) |
| 5 | The post row is saved: 3,000 KB + 256 KB = 3,256 KB of storage in total, but only a few hundred bytes in the database | Post Service → Posts DB (Postgres) |
| 6 | 180 followers means 180 pushes of the post id into their feed lists: 180 ÷ 200k writes a second = 0.9 ms | Fan Out Worker → Feed Cache (Redis) |
| 7 | A follower opens the app. The Feed Service reads 12 ids from Redis and the posts from the database | Feed Service |
| 8 | The app downloads 12 photos of 70 KB: 12 × 70 = 840 KB. The original photos would have been 12 × 3 MB = 36 MB, about 43 times more | Phone (App) → CDN |

Asha's phone sees "Posted" after step 5. Steps 6 onwards are background work.

## What S3 and a pre-signed URL are

**S3** (Simple Storage Service) is Amazon's object storage: you store a file under a key such as `orig/1849302284.jpg` and read it back by that key. It is cheap, holds almost any amount of data, and has no folders to run out of space in. Google Cloud Storage and Azure Blob Storage work the same way.

A **pre-signed URL** is a web address that includes a signature made with your secret key. Anyone holding it may do exactly one thing (here, upload one file under one key) until it expires, without an account of their own. The Upload Service creates it in a few microseconds and returns it. The phone then sends the bytes to storage itself.

Why it matters, with numbers: at a peak of 694 uploads a second × 2 MB, sending photos through the API would push 1.4 GB a second through your servers. With a pre-signed URL, your servers only handle a request of a few hundred bytes.

The code below creates the URL. `expiresIn: 600` is 600 seconds, so 10 minutes. `ContentType` makes storage reject anything that is not a JPEG (a common photo format).

```javascript
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

const s3 = new S3Client({ region: 'ap-south-1' })

export async function uploadUrl(photoId) {
  const command = new PutObjectCommand({
    Bucket: 'photos',
    Key: `orig/${photoId}.jpg`,
    ContentType: 'image/jpeg',
  })
  return getSignedUrl(s3, command, { expiresIn: 600 })
}
```

Limits to know: a single S3 PUT can send at most 5 GB, and larger files need multipart upload. A photo is far below that, but videos are not. Also check the size: the app can send a smaller size than it promised, so the Upload Service sets a maximum size and a background check removes anything unexpected.

## The resize pipeline

A phone camera makes a 3 to 8 MB photo. A phone screen needs about 640 px wide. So after upload, workers make smaller copies.

1. Storage sends an event ("object created") to a queue. A **queue** is a line of jobs: producers add to one end and workers take from the other.
2. A **Resize Worker** takes a job, reads the original, and writes three copies:

| Copy | Width | Size | Used for |
|---|---|---|---|
| thumb | 150 px | 6 KB | Profile grid, notifications |
| medium | 640 px | 70 KB | The feed on a phone |
| large | 1080 px | 180 KB | Tapping a photo open |

3. The worker removes location data and other hidden metadata, called EXIF (exchangeable image file format: the camera details stored inside a photo file), so a private location is not shared by mistake.
4. When all three are written, it tells the Post Service. **Only now** does the post become visible.

Why wait: if the post appeared first, followers would see a broken image for a few seconds. Why a queue: a burst of 3× the usual uploads does not crash anything. The jobs wait, and the queue gets longer for a minute. If a worker crashes mid-job, the job goes back in the queue. Resizing is safe to repeat because it writes the same files under the same keys. That property is called being **idempotent**.

## Storing posts

The Posts DB (Postgres) stores a few hundred bytes per post:

```sql
INSERT INTO posts (post_id, user_id, photo_key, caption, created_at)
VALUES (1849302284, 4412, 'orig/1849302284.jpg', 'sunday brunch', now());
```

The row holds the **key** of the photo, not the photo. The app builds image addresses from the key: `https://cdn.example.com/medium/1849302284.jpg`. At 20 million posts a day and about 300 bytes a row, that is 6 GB a day: 2.2 TB a year. One server cannot take unlimited writes, so when it grows you **shard** (split rows across servers) by `user_id`. A profile page then reads one shard.

A post id should sort by time, so ids work as a cursor for "posts older than this". A **snowflake id** (a 64-bit number that holds a timestamp in its top bits) does this.

## The feed: push for most, pull for the famous

**Fan-out on write** means: when someone posts, copy the post id into every follower's feed list ahead of time. Reading is then one list read.

Costs in this design:
- 20 million posts × 200 followers on average = 4 billion list writes a day, about 46k a second.
- Each feed holds 500 post ids of 8 bytes: 200 million users × 500 × 8 bytes = 800 GB of Redis memory.
- Feed reads are about 23k a second on average and 69k at a 3× peak, each one a single list read.

The cost grows with the follower count. Asha's 180 followers take 0.9 ms. A creator with 25k followers: 25,000 ÷ 200k = 125 ms. A celebrity with 30 million: 30,000,000 ÷ 200k = **150 s** for one post, and the same fleet is busy with everyone else's posts too.

So above **500k followers** the post is **not** pushed. When a follower opens the feed, the Feed Service reads the cached ids, then asks the database for the latest posts of the few celebrities this user follows, and merges by time. Most people follow only a handful of such accounts, so this adds a few reads, not 30 million writes. The rule of thumb: push where it is cheap, pull where it is not. The [Twitter timeline](/?topic=twitter-timeline&read) topic works through the same hybrid in more detail.

Two more rules keep the cache small. Only **active** users (opened the app in the last 30 days) get a feed list. A user coming back after a year has a feed rebuilt once from the database.

## Serving images: the CDN

A **CDN** has servers in many cities. The first request in a city for `medium/1849302284.jpg` goes on to Photo Storage (a **miss**), and the CDN keeps the file. Later requests are answered locally (a **hit**).

Numbers: 2 billion feed opens × 12 photos × 70 KB = 1.68 PB a day. If 95% are hits, only 5% reach storage: about 84 TB a day. That is the difference between a cost you can pay and one you cannot.

Cache rules that make it work:
- Image keys never change. A new edit gets a new key, so a CDN never serves stale pictures and you can cache for a year.
- Pick the size: the app asks for `thumb` in a grid and `medium` in the feed.
- When a post is deleted, the post row is removed at once so no feed lists it. The files are then removed from storage, and the CDN copies are **purged** (told to forget the file) or simply expire.

## Likes

A like needs two things: it must count only once per person, and it must be fast.

1. **Correctness**: a `likes` row with a primary key of `(post_id, user_id)`. A double tap does nothing the second time.
2. **Speed**: a counter in Redis, so the feed shows "12,413 likes" without counting rows.

A single Redis key handles roughly 100k simple commands a second, and the one thread that runs them is shared with every other command on the server. A viral photo may get 12,000 likes a second. That is within one key's limit, but a famous account's photo can take far more, and one hot key sits on one Redis server whatever the cluster size. The fix is a **sharded counter**: split it into 16 keys (`likes:<post>:0` to `likes:<post>:15`) and pick one by user id. Each key then takes 12,000 ÷ 16 = 750 writes a second. To read the total, read all 16 and add them.

```javascript
const SHARDS = 16
export async function like(postId, userId) {
  const shard = Number(BigInt(userId) % BigInt(SHARDS))
  await redis.incr(`likes:${postId}:${shard}`)
}
```

`INCR` adds one to a number held in Redis as one step, so two likes at the same time cannot overwrite each other. The Redis counter is a fast copy. The `likes` table is the truth: if Redis loses a counter, a job recounts from the rows.

## What it costs and where it stops

- **Storage grows for ever**: 45 TB a day, so move old originals to cheaper cold storage after a few months and keep the three small sizes hot.
- **Fan-out delay**: a post may appear in followers' feeds a few seconds after the author sees it.
- **Counters are approximate**: the Redis number can lag the table by a little. Show "12.4k" and never promise the exact value.
- **Resize lag**: after a big upload spike, posts appear late while the queue drains. Add workers or accept a longer wait.
- **Video is a different design**: it needs chunked upload, several bitrates and streaming. See [Video streaming](/?topic=video-streaming&read).
- **Ranking**: a feed sorted by time is simple. A feed ranked by interest needs a model that scores candidates; this design supplies the candidates.

## How to choose

- **Small app, under 1k uploads a day?** Skip the queue and the CDN setup at first. Upload through the API, resize in the request, serve from storage with a CDN in front later.
- **Photos only?** Pre-signed upload plus a queue plus a CDN is the standard answer.
- **Followers mostly under 10k?** Pure fan-out on write is enough. Add the celebrity rule when one account is over about 500k followers.
- **Counter under 1k writes a second?** One Redis key per post. Shard only the hot ones.
- **Need strict "see your own post at once"?** Add the author's own new post to their feed locally in the app, before fan-out finishes.

## ⚠️ Critical Mistakes

- **Uploading through the API servers.** Gigabytes a second flow through machines that should handle tiny requests.
- **Showing the post before resizing finishes.** Followers see a broken image.
- **Putting the photo in the database.** The table grows by terabytes and every backup and replica pays for it.
- **Sending the original to every phone.** A 3 MB photo where 70 KB would do, on a slow network.
- **Fan-out for celebrities.** One post takes 150 s of fan-out capacity and delays everyone's posts.
- **One hot counter key.** All likes for a viral photo hit one Redis server.
- **Changing a photo under the same key.** The CDN keeps the old picture. Use a new key for every edit.
- **Trusting the client's size and type.** Limit the type in the signed URL and check the stored file.

## Interview Q&As

The first four are questions candidates reported being asked. I could not open the report pages from the build environment, so the company and wording come from the search results.

**Q: design an instagram like photo sharing platform** ([Meta, PracHub](https://prachub.com/interview-questions/design-an-instagram-like-photo-sharing-platform))

A: Start with the numbers (20 million photos a day, 45 TB of new storage a day). Draw three paths: upload (pre-signed URL, queue, resize), feed (fan-out on write with a celebrity exception) and image delivery (CDN). Keep photo bytes in object storage and only keys in the database. Say what you would build second: ranking, stories, video.

**Q: Design Instagram: Feed Fan-Out, Celebrity Accounts and Photo Storage** ([DoorDash, PracHub](https://prachub.com/interview-questions/design-instagram-feed-fan-out-celebrity-accounts-and-photo-storage))

A: Fan-out on write for accounts under about 500k followers, because it makes a feed one list read. For a celebrity, one post is 30 million writes (150 s at 200k a second), so skip it and merge their latest posts at read time. Photos go to object storage; the post row keeps only the key.

**Q: Design a photo-sharing social network with follows, media uploads and a home feed** ([Oracle, PracHub](https://prachub.com/interview-questions/design-a-photo-sharing-social-network-with-follows-media-uploads-and-a-home-feed))

A: Tables: `users`, `posts`, `follows` (indexed on `followee_id`), `likes`. Upload with a pre-signed URL, then resize in the background. Home feed: a Redis list of post ids per user, trimmed to 500, topped up from the database for inactive users.

**Q: design an instagram like feed system** ([OpenAI, PracHub](https://prachub.com/interview-questions/design-an-instagram-like-feed-system))

A: Focus on read traffic: 69k feed reads a second at peak, each one list read plus one batched post read. Explain the write cost of fan-out (46k writes a second) and the trade-off against fan-out on read. Mention a ranking step that scores the candidate ids before returning them.

**Q: Why not upload photos through your API servers?**

A: At 694 uploads a second peak × 2 MB that is 1.4 GB a second through servers built for small requests. A pre-signed URL sends the bytes straight to storage, and the API only issues the URL.

**Q: A photo gets 12,000 likes a second. What breaks?**

A: One Redis key becomes a hot spot. Split the counter into 16 keys, so each takes 750 writes a second, and add them to read the total. The `likes` table stays the source of truth.

**Q: What breaks at 10× the load?**

A: Fan-out first: 460k writes a second. Lower the celebrity threshold from 500k to, say, 50k followers so fewer posts are pushed, add fan-out workers, and shard the Redis feed lists. Storage is the next cost, so move old originals to cold storage.

**Q: How would you test it?**

A: Test the resize worker twice on the same job and check the files are identical. Replay a celebrity post and check no fan-out happens. Kill a worker mid-job and check the job is retried. Load test feed reads at 3× the peak.

## Related topics

- [Twitter Timeline & Search](/?topic=twitter-timeline&read): the same push and pull feed in more detail.
- [Object Storage](/?topic=object-storage&read): how S3 stores and serves files.
- [CDN](/?topic=cdn&read): how edge caches keep copies near users.
- [Message Queue](/?topic=message-queue&read): how the resize jobs are delivered and retried.
- [Distributed Counter](/?topic=distributed-counter&read): sharded counters in more depth.
- [Database Sharding](/?topic=database-sharding&read): splitting posts across servers.

## Sources

- AWS: [Sharing objects with presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ShareObjectPreSignedURL.html)
- AWS: [Uploading objects, including the 5 GB single PUT limit](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html)
- Redis: [INCR command](https://redis.io/docs/latest/commands/incr/)
- Reported interview questions: the PracHub links above.
- Written from scratch for Structura.

## Why This Matters

"Design Instagram" is one of the most common system design questions because it joins three separate skills in one answer: moving large files without choking your servers, building a feed that is read thousands of times for every write, and handling the one account that is a million times bigger than the rest. The same moves (send bytes around your servers, do work ahead of time, give the outlier its own path, serve from the edge) apply to video apps, document stores and any product that shows user files.
