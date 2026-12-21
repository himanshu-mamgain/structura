import { shortNumber } from '../learn/numbers'
import type { Trace } from '@structura/shared'
import { defaultTrace, json, stableHash, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// An Instagram-style photo sharing system, written from scratch. Three ideas carry it:
// photo bytes never pass through the API servers (a pre-signed URL sends them straight
// to storage), every photo is shrunk into a few sizes by a queue of workers, and the
// feed is built ahead of time for most accounts but merged at read time for celebrities.

const CELEBRITY = 500_000 // above this many followers, skip fan-out
const FEED_LENGTH = 500 // post ids kept per feed in memory
const WRITES_PER_SECOND = 200_000 // what the fan-out fleet can push into Redis
const UPLOAD_MBPS = 20 // a typical phone connection
const LIKE_SHARDS = 16 // pieces a hot like counter is split into
const VARIANTS_KB = { thumb: 6, medium: 70, large: 180 } // 150 px, 640 px, 1080 px

const PHONE = 'Phone (App)'
const GATEWAY = 'API Gateway'
const UPLOAD = 'Upload Service'
const STORAGE = 'Photo Storage (S3)'
const QUEUE = 'Image Jobs (Queue)'
const RESIZE = 'Resize Worker'
const POST = 'Post Service'
const DB = 'Posts DB (Postgres)'
const FANOUT = 'Fan Out Worker'
const GRAPH = 'Follow Graph Service'
const CACHE = 'Feed Cache (Redis)'
const FEED = 'Feed Service'
const CDN = 'CDN'
const LIKE = 'Like Service'

const AUTHORS: Record<string, { name: string; id: string; followers: number }> = {
  'Regular user (180 followers)': { name: 'asha.eats', id: '4412', followers: 180 },
  'Creator (25,000 followers)': { name: 'trailnotes', id: '9087', followers: 25_000 },
  'Celebrity (30 million followers)': { name: 'cricketstar', id: '17', followers: 30_000_000 },
}
const PHOTOS: Record<string, number> = { 'Small (1 MB)': 1, 'Typical (3 MB)': 3, 'Large (8 MB)': 8 }

const fmt = (n: number) => shortNumber(n)
const variantsKb = VARIANTS_KB.thumb + VARIANTS_KB.medium + VARIANTS_KB.large // 256

const simulator: Simulator = {
  fields: [
    { id: 'author', label: 'Who posts', options: Object.keys(AUTHORS) },
    { id: 'photo', label: 'Photo from the phone', options: Object.keys(PHOTOS) },
    { id: 'action', label: 'What happens', options: ['Post a photo', 'A follower opens their feed', 'Someone likes the photo'] },
  ],
  defaults: { author: 'Creator (25,000 followers)', photo: 'Typical (3 MB)', action: 'Post a photo' },
  run({ author, photo, action }) {
    const a = AUTHORS[author] ?? AUTHORS['Regular user (180 followers)']
    const mb = PHOTOS[photo] ?? 3
    const celebrity = a.followers >= CELEBRITY
    const photoId = String(1_849_302_000 + (stableHash(a.name) % 1000))
    const key = `orig/${photoId}.jpg`
    const steps: Trace['steps'] = []

    if (action === 'Post a photo') {
      const seconds = (mb * 8) / UPLOAD_MBPS
      const storedKb = mb * 1000 + variantsKb
      steps.push(
        { text: `@${a.name} picks a ${mb} MB photo. The app asks the API Gateway for permission to upload. The Upload Service answers with a pre-signed URL: a web address that lets this one phone write one file to Photo Storage for 10 minutes, with no password.`, nodes: [PHONE, GATEWAY, UPLOAD], data: `POST /v1/photos/upload-url\n${json({ content_type: 'image/jpeg', bytes: mb * 1_000_000 })}\n→ ${json({ photo_id: photoId, url: `https://photos.s3.amazonaws.com/${key}?X-Amz-Expires=600&X-Amz-Signature=…` })}` },
        { text: `The phone sends the ${mb} MB straight to Photo Storage. The bytes never touch an API server, so the API fleet stays small. On a ${UPLOAD_MBPS} Mbps connection that takes ${seconds.toFixed(1)} s (${mb} MB × 8 bits ÷ ${UPLOAD_MBPS} Mbps).`, nodes: [PHONE, STORAGE], data: `PUT ${key}  (${mb} MB)\n→ 200 OK after about ${seconds.toFixed(1)} s` },
        { text: 'Storage tells the Image Jobs queue that a new original has landed. The queue holds the job until a worker is free, so a burst of uploads waits in line instead of crashing the workers.', nodes: [STORAGE, QUEUE], data: json({ event: 'ObjectCreated', key, bytes: mb * 1_000_000 }) },
        { text: `A Resize Worker takes the job and makes three smaller copies: 150 px, 640 px and 1080 px wide. They total ${variantsKb} KB (${VARIANTS_KB.thumb} + ${VARIANTS_KB.medium} + ${VARIANTS_KB.large}), so the phone later downloads about 70 KB instead of ${mb} MB.`, nodes: [QUEUE, RESIZE, STORAGE], data: `thumb/${photoId}.jpg    ${VARIANTS_KB.thumb} KB\nmedium/${photoId}.jpg   ${VARIANTS_KB.medium} KB\nlarge/${photoId}.jpg    ${VARIANTS_KB.large} KB\nstored per photo: ${mb * 1000} KB original + ${variantsKb} KB = ${fmt(storedKb)} KB` },
        { text: 'Only now does the post become visible. The Resize Worker tells the Post Service, which saves one small row in the Posts DB: who posted, the photo key, the caption and the time. The row holds a key, not the picture.', nodes: [RESIZE, POST, DB], data: `INSERT INTO posts (post_id, user_id, photo_key, caption, created_at)\nVALUES (${photoId}, ${a.id}, '${key}', 'sunday brunch', now());` },
      )
      if (celebrity) {
        steps.push({
          text: `@${a.name} has ${fmt(a.followers)} followers. Pushing the post into every feed would be ${fmt(a.followers)} writes. At ${fmt(WRITES_PER_SECOND)} writes a second that is ${fmt(a.followers / WRITES_PER_SECOND)} s (${fmt(a.followers)} ÷ ${fmt(WRITES_PER_SECOND)}). So the Fan Out Worker skips this post. Followers pull it in when they open their feed.`,
          nodes: [POST, FANOUT],
          data: `followers ${fmt(a.followers)} ≥ ${fmt(CELEBRITY)} → skip fan-out\nwrites avoided: ${fmt(a.followers)}`,
        })
      } else {
        steps.push(
          { text: `The Post Service hands the post to the Fan Out Worker. It asks the Follow Graph Service for the author's followers: ${fmt(a.followers)} user ids.`, nodes: [POST, FANOUT, GRAPH], data: `followers(${a.id}) → ${fmt(a.followers)} user ids` },
          { text: `Fan-out on write: the post id goes onto each follower's feed list in the Feed Cache, and each list keeps only its newest ${FEED_LENGTH} ids. ${fmt(a.followers)} writes at ${fmt(WRITES_PER_SECOND)} a second take about ${((a.followers / WRITES_PER_SECOND) * 1000).toFixed(a.followers < 1000 ? 1 : 0)} ms.`, nodes: [FANOUT, CACHE], data: `# for each follower f, batched\nLPUSH feed:<f> ${photoId}\nLTRIM feed:<f> 0 ${FEED_LENGTH - 1}\n→ ${fmt(a.followers)} list writes` },
        )
      }
      steps.push({ text: 'The author sees "Posted" as soon as the row is saved. Fan-out is background work.', nodes: [POST, PHONE], data: `HTTP/1.1 201 Created\n${json({ post_id: photoId, photo: `${key}` })}` })
      return { input: `@${a.name} (${fmt(a.followers)} followers) posts a ${mb} MB photo`, steps }
    }

    if (action === 'A follower opens their feed') {
      steps.push(
        { text: 'A follower (user 7730) opens the app. The API Gateway sends the request to the Feed Service.', nodes: [PHONE, GATEWAY, FEED], data: 'GET /v1/feed?user_id=7730&limit=12' },
        { text: 'The Feed Service reads the ready-made feed from the Feed Cache: just post ids, newest first. One list read.', nodes: [FEED, CACHE], data: `LRANGE feed:7730 0 11\n→ ["${celebrity ? '1849301774' : photoId}", …]` },
      )
      if (celebrity) {
        steps.push({ text: `7730 follows @${a.name}, whose posts were never pushed. The Feed Service reads the celebrity's latest posts from the Posts DB and merges them in by time. Most people follow only a few such accounts, so this is a few extra reads.`, nodes: [FEED, DB], data: `SELECT post_id, photo_key, created_at FROM posts\nWHERE user_id IN (${a.id}) ORDER BY created_at DESC LIMIT 12;\nmerge(cached ids, celebrity posts) by created_at` })
      }
      steps.push(
        { text: 'The ids become full posts with one batched read from the Posts DB. The response holds addresses of images, not images.', nodes: [FEED, DB], data: `SELECT post_id, user_id, photo_key, caption FROM posts\nWHERE post_id IN (…12 ids…);` },
        { text: `The app now downloads 12 photos from the CDN, a network of servers near the user. About 95 in 100 are already there, so most downloads never reach Photo Storage. Each 640 px photo is about ${VARIANTS_KB.medium} KB: 12 × ${VARIANTS_KB.medium} = ${12 * VARIANTS_KB.medium} KB for one screen.`, nodes: [PHONE, CDN, STORAGE], data: `GET https://cdn.example.com/medium/${photoId}.jpg\nX-Cache: HIT   (${VARIANTS_KB.medium} KB)\nmiss: CDN → Photo Storage, then kept at the edge` },
      )
      return { input: `A follower of @${a.name} opens their feed`, steps }
    }

    // A like: a counter that is cheap to bump, and split in pieces when it is hot.
    const shards = celebrity ? LIKE_SHARDS : 1
    const shard = stableHash(`${photoId}:7730`) % shards
    const likesPerSecond = celebrity ? 12_000 : a.followers >= 10_000 ? 400 : 3
    steps.push(
      { text: 'A follower taps the heart. The API Gateway sends it to the Like Service.', nodes: [PHONE, GATEWAY, LIKE], data: `POST /v1/posts/${photoId}/like\n${json({ user_id: '7730' })}` },
      { text: 'The Like Service saves one row (user 7730, post). A unique key on the pair means a double tap cannot count twice.', nodes: [LIKE, DB], data: `INSERT INTO likes (post_id, user_id) VALUES (${photoId}, 7730)\nON CONFLICT DO NOTHING;` },
      {
        text: celebrity
          ? `A hot photo can get ${fmt(likesPerSecond)} likes a second, and one Redis key can only take so many writes. So the counter is split into ${LIKE_SHARDS} pieces. This like picks piece ${shard}. About ${fmt(likesPerSecond / LIKE_SHARDS)} writes a second land on each piece (${fmt(likesPerSecond)} ÷ ${LIKE_SHARDS}). Reading the total means adding the ${LIKE_SHARDS} pieces.`
          : `The Like Service adds 1 to a counter in the Feed Cache's Redis. About ${likesPerSecond} likes a second is easy for one key, so the counter is not split.`,
        nodes: [LIKE, CACHE],
        data: celebrity ? `INCR likes:${photoId}:${shard}\n# total = MGET likes:${photoId}:0 … likes:${photoId}:${LIKE_SHARDS - 1}, then add` : `INCR likes:${photoId}`,
      },
    )
    return { input: `A follower likes @${a.name}'s photo (${fmt(a.followers)} followers)`, steps }
  },
}

export const photoSharing: StaticTopic = {
  kind: 'static',
  id: 'photo-sharing',
  title: 'Instagram Photo Sharing',
  blurb: 'Direct-to-storage uploads, resize queue, hybrid feed fan-out, CDN and hot like counters',
  difficulty: 'Intermediate',
  guides: ['primer-design-the-twitter-timeline-and-search-or-facebook-feed-and-search', 'primer-cache', 'primer-asynchronism'],
  takeaways: [
    'Send photo bytes straight to object storage with a pre-signed URL, so API servers never carry them.',
    'Shrink every upload into a few sizes with queued workers, and show a post only after they finish.',
    'Keep the database row small: a photo key and a caption, never the picture.',
    'Build feeds ahead of time for most accounts, and merge celebrity posts in when the feed is read.',
    'Serve images from a CDN with the right size for the screen: a 70 KB photo beats a 3 MB one.',
    'Split a hot like counter into pieces so one Redis key does not become the bottleneck.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'upload', label: 'Upload path' },
      { id: 'feedpath', label: 'Feed path' },
      { id: 'data', label: 'Storage' },
    ],
    nodes: [
      { id: 'phone', label: PHONE, shape: 'ellipse', color: 'blue', group: null },
      { id: 'gateway', label: GATEWAY, shape: 'rectangle', color: 'violet', group: null },
      { id: 'upload', label: UPLOAD, shape: 'rectangle', color: 'violet', group: 'upload' },
      { id: 'queue', label: QUEUE, shape: 'rectangle', color: 'yellow', group: 'upload' },
      { id: 'resize', label: RESIZE, shape: 'rectangle', color: 'orange', group: 'upload' },
      { id: 'post', label: POST, shape: 'rectangle', color: 'violet', group: 'upload' },
      { id: 'fanout', label: FANOUT, shape: 'rectangle', color: 'orange', group: 'feedpath' },
      { id: 'graph', label: GRAPH, shape: 'rectangle', color: 'light-violet', group: 'feedpath' },
      { id: 'feed', label: FEED, shape: 'rectangle', color: 'violet', group: 'feedpath' },
      { id: 'like', label: LIKE, shape: 'rectangle', color: 'violet', group: 'feedpath' },
      { id: 'storage', label: STORAGE, shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'db', label: DB, shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'cache', label: CACHE, shape: 'rectangle', color: 'red', group: 'data' },
      { id: 'cdn', label: CDN, shape: 'cloud', color: 'blue', group: null },
    ],
    edges: [
      { from: 'phone', to: 'gateway', label: 'HTTPS', dashed: false },
      { from: 'gateway', to: 'upload', label: 'POST /photos', dashed: false },
      { from: 'upload', to: 'storage', label: 'pre-signed URL', dashed: true },
      { from: 'phone', to: 'storage', label: 'PUT photo bytes', dashed: false },
      { from: 'storage', to: 'queue', label: 'upload done', dashed: false },
      { from: 'queue', to: 'resize', label: 'resize job', dashed: false },
      { from: 'resize', to: 'storage', label: 'write 3 sizes', dashed: false },
      { from: 'resize', to: 'post', label: 'photo ready', dashed: false },
      { from: 'post', to: 'db', label: 'insert post', dashed: false },
      { from: 'post', to: 'fanout', label: 'new post', dashed: false },
      { from: 'fanout', to: 'graph', label: 'who follows?', dashed: false },
      { from: 'graph', to: 'db', label: 'follows', dashed: true },
      { from: 'fanout', to: 'cache', label: 'push post ids', dashed: false },
      { from: 'gateway', to: 'feed', label: 'GET /feed', dashed: false },
      { from: 'feed', to: 'cache', label: 'read ids', dashed: false },
      { from: 'feed', to: 'db', label: 'posts, celebrity merge', dashed: true },
      { from: 'phone', to: 'cdn', label: 'GET image', dashed: false },
      { from: 'cdn', to: 'storage', label: 'on a miss', dashed: true },
      { from: 'gateway', to: 'like', label: 'POST /like', dashed: false },
      { from: 'like', to: 'db', label: 'likes row', dashed: false },
      { from: 'like', to: 'cache', label: 'INCR counter', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'users',
        name: 'users',
        columns: [
          { name: 'user_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'handle', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'follower_count', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'posts',
        name: 'posts',
        columns: [
          { name: 'post_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: false, fk: 'users.user_id', nullable: false, unique: false },
          { name: 'photo_key', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'caption', type: 'varchar(2200)', pk: false, fk: null, nullable: true, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(user_id, created_at DESC) — profile page and celebrity merge'],
      },
      {
        id: 'follows',
        name: 'follows',
        columns: [
          { name: 'follower_id', type: 'bigint', pk: true, fk: 'users.user_id', nullable: false, unique: false },
          { name: 'followee_id', type: 'bigint', pk: true, fk: 'users.user_id', nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(followee_id) — who to fan out to'],
      },
      {
        id: 'likes',
        name: 'likes',
        columns: [
          { name: 'post_id', type: 'bigint', pk: true, fk: 'posts.post_id', nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: true, fk: 'users.user_id', nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['primary key (post_id, user_id) — one like per person'],
      },
    ],
    relations: [
      { from: 'posts', to: 'users', kind: 'one-to-many', label: 'posts' },
      { from: 'follows', to: 'users', kind: 'many-to-many', label: 'follows' },
      { from: 'likes', to: 'posts', kind: 'one-to-many', label: 'likes' },
    ],
  },
  explanation: {
    title: 'Instagram Photo Sharing',
    summary:
      'Users upload photos, follow people and scroll a feed of their posts. Photos go straight from the phone to object storage, a queue of workers makes smaller copies, a CDN serves them, and the feed is precomputed for most accounts and merged at read time for celebrities.',
    sections: [
      {
        heading: 'Overview',
        body: 'Three jobs make a photo app hard:\n- Photos are big. A phone photo is 2 to 8 MB, and a post is a few hundred bytes. Mixing them in one path wastes everything.\n- The feed is read far more than it is written, and some accounts have tens of millions of followers.\n- Photos are viewed on screens of very different sizes, over slow networks.\n\nSo the design separates bytes from metadata, shrinks photos in the background, builds feeds ahead of time, and serves images from a CDN.',
      },
      {
        heading: 'Requirements',
        body: 'In scope:\n- Upload a photo with a caption.\n- Follow users, and see a feed of their posts, newest first.\n- Like a photo and see its like count.\n- Photos load fast on any phone.\n\nOut of scope: video, stories, ads, ranking by interest, comments, direct messages.',
      },
      {
        heading: 'Capacity estimates',
        body: 'Assumptions:\n- 200 million daily active users and 20 million new photos a day.\n- Each user opens the feed 10 times a day: 2 billion feed opens a day.\n- A stored original averages 2 MB after the app shrinks it, plus three sizes of 6, 70 and 180 KB.\n\nWhich works out to:\n- Uploads: 20 million ÷ 86,400 s ≈ 231 a second, about 694 a second at a 3× peak.\n- Storage: 2 MB + 256 KB = 2.256 MB a photo, so 45 TB a day and about 16.5 PB a year.\n- Feed reads: 2 billion ÷ 86,400 s ≈ 23k a second, about 69k a second at peak.\n- Feed cache: 200 million feeds × 500 ids × 8 bytes = 800 GB.\n- Fan-out: 20 million photos × 200 followers = 4 billion writes a day, about 46k a second.\n- Image traffic: 2 billion feed opens × 12 photos × 70 KB ≈ 1.7 PB a day. With a 95% CDN hit rate, only about 84 TB a day reaches storage.',
      },
      {
        heading: 'Step by step',
        body: '1. The Phone (App) asks the API Gateway for an upload address, and the Upload Service returns a pre-signed URL.\n2. The Phone (App) sends the photo bytes straight to Photo Storage (S3).\n3. Photo Storage (S3) puts an "upload done" job on Image Jobs (Queue).\n4. A Resize Worker makes 150 px, 640 px and 1080 px copies and writes them to Photo Storage (S3).\n5. The Resize Worker tells the Post Service, which saves the post in Posts DB (Postgres).\n6. The Fan Out Worker asks the Follow Graph Service for followers and pushes the post id into each Feed Cache (Redis) list. Celebrity posts are skipped.\n7. To read, the Feed Service takes ids from the Feed Cache (Redis), merges celebrity posts from Posts DB (Postgres), and returns image addresses.\n8. The Phone (App) downloads the photos from the CDN, which falls back to Photo Storage (S3) on a miss.\n9. A like goes through the Like Service: one row in Posts DB (Postgres) and one counter bump in Feed Cache (Redis).',
      },
      {
        heading: 'Components',
        body: '- Phone (App): shrinks the photo, uploads it, and shows the feed.\n- API Gateway: checks the login token, rate limits, and routes each request.\n- Upload Service: checks the request and returns a pre-signed URL. It never touches photo bytes.\n- Photo Storage (S3): object storage for originals and resized copies. Cheap and nearly unlimited.\n- Image Jobs (Queue): holds resize jobs so an upload spike waits in line.\n- Resize Worker: makes the smaller copies and reports the photo as ready.\n- Post Service: saves the post row and starts the fan-out.\n- Posts DB (Postgres): posts, follows and likes. Split by user id when one server is not enough.\n- Fan Out Worker: copies a new post id into each follower\'s feed list.\n- Follow Graph Service: answers who follows whom.\n- Feed Cache (Redis): one list of post ids per user, plus the like counters.\n- Feed Service: builds a feed page from cached ids and celebrity posts.\n- CDN: servers near users that keep popular images.\n- Like Service: saves a like once and counts it.',
      },
      {
        heading: 'Key decisions',
        body: '- Pre-signed URL vs upload through the API. Through the API, 694 uploads a second × 2 MB means 1.4 GB a second flowing through your servers. A pre-signed URL moves that to storage.\n- Show a post only when resizing is done. Otherwise followers see a broken image.\n- Fan-out on write for most accounts, merge on read above 500k followers. The same hybrid as the Twitter timeline.\n- Several image sizes: a phone should download 70 KB, not 3 MB.\n- Post ids and photo keys in the feed cache, never image bytes.\n- Likes: a row for correctness (one per person), a counter for speed.',
      },
      {
        heading: 'Scaling and failure',
        body: '- A resize worker crashes: the job returns to the queue and another worker retries. Resizing the same photo twice writes the same files, so it is safe.\n- A viral post makes one like counter hot: split it into 16 keys and add them when reading.\n- Posts DB grows: split by user id so a profile page hits one shard.\n- CDN miss storm for a new viral photo: the CDN collapses many requests for one file into one fetch to storage.\n- An abandoned upload leaves an original with no post: a daily job removes originals older than a day with no post row.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How do you stop someone uploading a 2 GB file or a non-image?\n- How do you delete a photo everywhere, including CDN copies?\n- How would you add stories that vanish after 24 hours?\n- How would you rank the feed instead of sorting by time?\n- What breaks at 10× the load?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Pre-signed upload URL',
        language: 'javascript',
        source: `import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

const s3 = new S3Client({ region: 'ap-south-1' })

// The phone uploads to this URL itself, so the bytes skip our servers.
export async function uploadUrl(photoId) {
  const command = new PutObjectCommand({
    Bucket: 'photos',
    Key: \`orig/\${photoId}.jpg\`,
    ContentType: 'image/jpeg', // storage rejects any other type
  })
  return getSignedUrl(s3, command, { expiresIn: 600 }) // valid for 10 minutes
}`,
        versions: [
          {
            language: 'java',
            source: `import java.time.Duration;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest;

public class Upload {
  private static final S3Presigner presigner = S3Presigner.create();

  // The phone uploads to this URL itself, so the bytes skip our servers.
  public static String uploadUrl(String photoId) {
    PutObjectRequest put = PutObjectRequest.builder()
        .bucket("photos").key("orig/" + photoId + ".jpg")
        .contentType("image/jpeg") // storage rejects any other type
        .build();
    PutObjectPresignRequest request = PutObjectPresignRequest.builder()
        .signatureDuration(Duration.ofMinutes(10)) // valid for 10 minutes
        .putObjectRequest(put).build();
    return presigner.presignPutObject(request).url().toString();
  }
}`,
          },
        ],
      },
      {
        title: 'Sharded like counter (Redis)',
        language: 'javascript',
        source: `import Redis from 'ioredis'

const redis = new Redis()
const SHARDS = 16 // pieces of one hot counter

// Spread writes over 16 keys so no single key takes every like.
export async function like(postId, userId) {
  const shard = Number(BigInt(userId) % BigInt(SHARDS))
  await redis.incr(\`likes:\${postId}:\${shard}\`)
}

// The total is the sum of the pieces.
export async function likeCount(postId) {
  const keys = Array.from({ length: SHARDS }, (_, i) => \`likes:\${postId}:\${i}\`)
  const parts = await redis.mget(keys)
  return parts.reduce((sum, n) => sum + Number(n ?? 0), 0)
}`,
        versions: [
          {
            language: 'java',
            source: `import java.util.List;
import java.util.stream.IntStream;
import redis.clients.jedis.RedisClient;

public class Likes {
  private static final RedisClient redis = RedisClient.create("localhost", 6379);
  private static final int SHARDS = 16; // pieces of one hot counter

  // Spread writes over 16 keys so no single key takes every like.
  public static void like(long postId, long userId) {
    redis.incr("likes:" + postId + ":" + (userId % SHARDS));
  }

  // The total is the sum of the pieces.
  public static long likeCount(long postId) {
    String[] keys = IntStream.range(0, SHARDS).mapToObj(i -> "likes:" + postId + ":" + i).toArray(String[]::new);
    List<String> parts = redis.mget(keys);
    return parts.stream().mapToLong(n -> n == null ? 0 : Long.parseLong(n)).sum();
  }
}`,
          },
        ],
      },
      {
        title: 'Posts, feed fill and likes',
        language: 'sql',
        source: `-- Celebrity merge and profile page: one index range scan.
SELECT post_id, photo_key, created_at
FROM posts
WHERE user_id = $1
ORDER BY created_at DESC
LIMIT 12;

-- Who gets this post: uses the index on follows(followee_id).
SELECT follower_id FROM follows WHERE followee_id = $1;

-- One like per person: a repeat tap changes nothing.
INSERT INTO likes (post_id, user_id) VALUES ($1, $2)
ON CONFLICT DO NOTHING;`,
      },
    ],
    related: ['Fan-out on write vs read', 'Object storage', 'CDN', 'Message queues', 'Redis counters', 'Sharding'],
  },
  simulator,
}
