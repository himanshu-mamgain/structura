import { AREA_OF, AREAS, type AreaId } from '../topics/areas'
import type { TopicMeta } from '../topics/catalog'
import type { Progress } from './progress'

// The learning roadmap: where to start and what comes next. Each area (Development,
// Infra, Databases, AI) is a track of four stages, Foundations → Intermediate →
// Advanced → Expert, and each stage holds a few small modules (a card on the roadmap
// page) of steps, in the order they build on each other. A final project uses all of
// them. A step either opens a Structura topic (done when the topic is marked complete)
// or points at readings from the library and is ticked off by hand.
//
// When you add a topic, give it a step here, in a module of its area and the right
// stage (a new module is fine). Topics without one still appear, at the end of their
// area, under "More topics".

export type Stage = 'Foundations' | 'Intermediate' | 'Advanced' | 'Expert'

export const STAGES: Stage[] = ['Foundations', 'Intermediate', 'Advanced', 'Expert']

export interface RoadmapStep {
  /** Stable id: progress for hand-ticked steps is stored under it. */
  id: string
  title: string
  /** One line: what to get out of this step. */
  detail: string
  /** A Structura topic id. */
  topic?: string
  /** Library guide slugs, for reading around it. */
  guides?: string[]
  /** Something to build yourself. */
  practice?: boolean
}

/** A module: one card on the roadmap page, opening its steps (?page=roadmap&part=<id>). */
export interface RoadmapPart {
  id: string
  /** The track it belongs to; null for the final project, which spans them all. */
  area: AreaId | null
  stage: Stage
  title: string
  /** One line: what the module covers. */
  why: string
  steps: RoadmapStep[]
}

export const ROADMAP: RoadmapPart[] = [
  // Development
  {
    id: 'dev-first',
    area: 'development',
    stage: 'Foundations',
    title: 'First designs',
    why: 'Small, complete systems to start with: a short link, a paste bin, who can do what.',
    steps: [
      { id: 'cl-url', title: 'URL shortener', detail: 'Base62 codes, read-heavy caching and redirects.', topic: 'url-shortener' },
      { id: 'cl-paste', title: 'Pastebin', detail: 'Object storage for content, metadata in a database.', topic: 'pastebin' },
      { id: 'cl-rbac', title: 'Role-based access control', detail: 'Users, roles and permissions, checked on every request.', topic: 'rbac' },
      { id: 'cl-auth', title: 'Sessions, JWT and OAuth', detail: 'How an app remembers who signed in: cookies, signed tokens and "Sign in with Google".', topic: 'authentication' },
      { id: 'cl-web-attacks', title: 'Web attacks and how to stop them', detail: 'SQL injection, XSS, IDOR, SSRF, credential stuffing, clickjacking and path traversal, each with the fix in code.', topic: 'web-attacks', guides: ['top-12-tips-for-api-security'] },
    ],
  },
  {
    id: 'dev-os',
    area: 'development',
    stage: 'Foundations',
    title: 'How a server runs your code',
    why: 'Processes, threads, the scheduler and memory: what your server is doing between a request and its reply.',
    steps: [
      { id: 'os-processes-threads', title: 'Processes, threads and the OS', detail: 'Process vs thread, context switches, event loop vs thread pool vs processes, virtual memory, race conditions, mutexes, semaphores and deadlocks.', topic: 'processes-threads' },
    ],
  },
  {
    id: 'building-blocks',
    area: 'development',
    stage: 'Intermediate',
    title: 'Building blocks',
    why: 'The patterns inside almost every bigger design: IDs, notifications, chat and feeds.',
    steps: [
      { id: 'sd-ids', title: 'Unique IDs at scale', detail: 'Snowflake IDs: sortable, unique and generated without coordination.', topic: 'unique-id-generator' },
      { id: 'sd-notifications', title: 'A notification system', detail: 'Queues, retries and fan-out to push, email and SMS.', topic: 'notification-system' },
      { id: 'sd-web-push', title: 'Web Push in the browser', detail: 'Service workers, push services, VAPID keys, encrypted payloads, TTL and the web-push library.', topic: 'web-push' },
      { id: 'sd-retries', title: 'Retries without a retry storm', detail: 'Exponential backoff, jitter, retry budgets and dead letters.', topic: 'retry-backoff', guides: ['how-do-we-retry-on-failures'] },
      { id: 'sd-feature-flags', title: 'Feature flags and safe rollouts', detail: 'Rules in memory, a stable hash bucket, a kill switch and push updates.', topic: 'feature-flags', guides: ['primer-availability-vs-consistency'] },
      { id: 'sd-resilience', title: 'Surviving a slow dependency', detail: 'Timeouts, retries with backoff, circuit breakers and bulkheads.', topic: 'circuit-breaker', guides: ['resiliency-patterns'] },
      { id: 'sd-queue', title: 'A distributed message queue', detail: 'Acks, visibility timeouts, dead-letter queues and at-least-once delivery.', topic: 'message-queue', guides: ['types-of-message-queue'] },
      { id: 'sd-queue-types', title: 'Which kind of queue', detail: 'Standard or FIFO, priority, delay, pub/sub, request/reply, in memory, and what to do when a queue is full.', topic: 'queue-types', guides: ['explaining-the-4-most-commonly-used-types-of-queues-in-a-single-diagram'] },
      { id: 'sd-chat', title: 'A chat system', detail: 'WebSockets, presence and message ordering.', topic: 'chat-system' },
      { id: 'sd-email', title: 'An email service', detail: 'SMTP, MX records, retries and bounces, spam checks, and storing and searching mail.', topic: 'email-service', guides: ['how-is-email-delivered'] },
      { id: 'sd-live-comments', title: 'Live comments on a live stream', detail: 'Fan-out to a million viewers: gateways, one Pub/Sub channel, batching and sampling, SSE.', topic: 'live-comments', guides: ['shortlong-polling-sse-websocket'] },
      { id: 'sd-websockets', title: 'Scaling WebSockets vs HTTP', detail: 'Connections not requests, pub/sub between servers, pings, reconnect storms and Socket.IO.', topic: 'websocket-scaling', guides: ['shortlong-polling-sse-websocket'] },
      { id: 'sd-scheduler', title: 'A distributed job scheduler', detail: 'Cron at scale: due-time polling, leased runs, retries and dead letters.', topic: 'job-scheduler', guides: ['scale-distributed-task-scheduling-3-parts-at-pagerduty'] },
      { id: 'sd-video-calls', title: 'Video conferencing', detail: 'Live video calls: signaling, WebRTC, STUN and TURN, SFU vs MCU vs mesh, and simulcast.', topic: 'video-conferencing', guides: ['top-4-most-popular-use-cases-for-udp'] },
      { id: 'sd-webhooks', title: 'Webhook delivery', detail: 'Sending events to customer URLs: signed calls, retries with backoff, dead letters and one bad endpoint.', topic: 'webhook-delivery', guides: ['polling-vs-webhooks'] },
      { id: 'sd-payments', title: 'A payment system', detail: 'Hosted card page, signed webhooks, a double-entry ledger and daily reconciliation.', topic: 'payment-system', guides: ['payment-system'] },
      { id: 'sd-hotel', title: 'A hotel reservation system', detail: 'Room counts per night, one atomic update for the last room, timed holds, idempotent retries, async payments and overbooking.', topic: 'hotel-reservation' },
      { id: 'sd-flash-sale', title: 'A flash sale', detail: 'Selling 100 units to 500k shoppers: an atomic counter, a waiting room, a queue and holds that expire.', topic: 'flash-sale' },
      { id: 'sd-tickets', title: 'A ticket booking system', detail: 'Waiting rooms, timed seat holds and never selling a seat twice.', topic: 'ticket-booking' },
      { id: 'sd-photos', title: 'A photo sharing app', detail: 'Pre-signed uploads, a resize queue, CDN images, a hybrid feed and hot like counters.', topic: 'photo-sharing' },
      { id: 'sd-leaderboard', title: 'A real-time leaderboard', detail: 'Redis sorted sets: top N and "my rank" without scanning every player.', topic: 'leaderboard', guides: ['how-can-redis-be-used'] },
      { id: 'sd-timeline', title: 'A timeline with fan-out', detail: 'Push vs pull, and the celebrity problem.', topic: 'twitter-timeline' },
    ],
  },
  {
    id: 'dev-search',
    area: 'development',
    stage: 'Intermediate',
    title: 'Search and discovery',
    why: 'Crawling the web, suggesting as you type, and finding what is nearby.',
    steps: [
      { id: 'cl-crawler', title: 'Web crawler', detail: 'A frontier queue, politeness and deduplication.', topic: 'web-crawler' },
      { id: 'cl-autocomplete', title: 'Search autocomplete', detail: 'Tries, top-k suggestions and precomputation.', topic: 'search-autocomplete' },
      { id: 'cl-proximity', title: 'Proximity service', detail: 'Geohashes and finding what is nearby.', topic: 'proximity-service' },
      { id: 'cl-maps', title: 'Google Maps', detail: 'Tiles on a CDN, shortest paths with Dijkstra and A*, and live traffic for the ETA.', topic: 'google-maps', guides: ['design-google-maps'] },
    ],
  },
  {
    id: 'dev-media',
    area: 'development',
    stage: 'Advanced',
    title: 'Media and files',
    why: 'Streaming video to millions and keeping files in sync across devices.',
    steps: [
      { id: 'cl-video', title: 'Video streaming', detail: 'Transcoding, adaptive bitrate and CDNs.', topic: 'video-streaming' },
      { id: 'cl-sync', title: 'File sync', detail: 'Chunking, deduplication and conflict handling.', topic: 'file-sync' },
      { id: 'cl-collab', title: 'Collaborative editing', detail: 'Operational transformation: many people typing in one document.', topic: 'collaborative-editing' },
    ],
  },
  {
    id: 'dev-microservices',
    area: 'development',
    stage: 'Advanced',
    title: 'Microservices patterns',
    why: 'Once each service owns its data, one order spans several databases. These patterns keep it consistent.',
    steps: [
      { id: 'ms-split', title: 'Monolith vs microservices', detail: 'Monolith, modular monolith, SOA, microservices and backends for frontends: what each costs, and splitting safely with a strangler fig.', topic: 'monolith-microservices' },
      { id: 'ms-clean', title: 'Layered, clean and hexagonal architecture', detail: 'Inside one service: ports and adapters, the dependency rule, rich entities, and domain-driven design\'s aggregates and bounded contexts.', topic: 'clean-architecture' },
      { id: 'ms-saga', title: 'Saga and transactional outbox', detail: 'Local transactions with compensations, orchestration vs choreography, publishing events safely, and idempotent consumers.', topic: 'saga-outbox', guides: ['orchestration-vs-choreography-microservices', 'scale-life-beyond-distributed-transactions'] },
      { id: 'ms-eventsourcing', title: 'Event sourcing and CQRS', detail: 'Save every change as an event, rebuild state from them, split writes from reads, and check versions so two writers can\'t clash.', topic: 'event-sourcing-cqrs', guides: ['how-do-we-incorporate-event-sourcing-into-the-systems'] },
      { id: 'ms-saga-practice', title: 'Draw a checkout saga', detail: 'For order, stock, payment and shipping: write each step, its compensation, and what the customer sees while it runs. Then make each step fail in turn.', practice: true },
    ],
  },
  {
    id: 'dev-data',
    area: 'development',
    stage: 'Advanced',
    title: 'Data pipelines',
    why: 'Systems that collect, aggregate and watch data: rankings, finance, metrics.',
    steps: [
      { id: 'cl-rank', title: 'Sales rank by category', detail: 'Batch aggregation with MapReduce-style jobs.', topic: 'sales-rank' },
      { id: 'cl-mint', title: 'Personal finance aggregator', detail: 'Pulling bank data on a schedule and categorising it.', topic: 'mint' },
      { id: 'cl-metrics', title: 'Metrics and monitoring', detail: 'Collecting time series, compressing them, and alerting without false pages.', topic: 'metrics-monitoring', guides: ['push-vs-pull-in-metrics-collecting-systems'] },
      { id: 'cl-tracing', title: 'Distributed tracing', detail: 'Following one request across services: trace ids, spans, the traceparent header, head and tail sampling.', topic: 'distributed-tracing', guides: ['push-vs-pull-in-metrics-collecting-systems'] },
      { id: 'cl-ad-clicks', title: 'Ad click aggregator', detail: 'Counting clicks in windows, late events, duplicates and exact billing.', topic: 'ad-click-aggregator', guides: ['scale-stream-data-deduplication'] },
      { id: 'cl-food-delivery', title: 'Food delivery', detail: 'The order state machine, matching a courier to a kitchen, sending them just in time and live tracking.', topic: 'food-delivery', guides: ['proximity-service'] },
      { id: 'cl-search-engine', title: 'Search engine', detail: 'The inverted index, analyzers, BM25 ranking, shards, scatter-gather and keeping the index in sync.', topic: 'search-engine' },
      { id: 'cl-top-k', title: 'Top-K trending', detail: 'Finding the most-used hashtags in a stream with a count-min sketch, a small heap, merging workers and an exact recount.', topic: 'top-k-trending' },
      { id: 'cl-dist-counter', title: 'Distributed counter', detail: 'Likes and views on a viral post: one hot row, sharded counters, a Redis buffer, unique viewers with HyperLogLog and a nightly recount.', topic: 'distributed-counter' },
      { id: 'cl-tsdb', title: 'Time series database', detail: 'How metrics are stored: series and labels, a write-ahead log, Gorilla compression, 2-hour blocks, rollups and the cardinality trap.', topic: 'time-series-database', guides: ['time-series-db-tsdb-in-20-lines'] },
    ],
  },
  {
    id: 'dev-hard',
    area: 'development',
    stage: 'Expert',
    title: 'Hard problems',
    why: 'A social graph across shards, a stock exchange, pricing a marketplace in real time, and one checkout across many services.',
    steps: [
      { id: 'cl-graph', title: 'Social graph', detail: 'Friends of friends across shards.', topic: 'social-graph' },
      { id: 'cl-exchange', title: 'A stock exchange', detail: 'Price-time priority, a single-threaded matching engine and a replayable journal.', topic: 'stock-exchange', guides: ['design-stock-exchange'] },
      { id: 'cl-online-judge', title: 'An online judge (LeetCode)', detail: 'Running strangers\' code: a job queue, sandboxes with CPU, memory and system call limits, hidden tests and a contest leaderboard.', topic: 'online-judge', guides: ['primer-asynchronism'] },
      { id: 'cl-surge', title: 'Surge pricing', detail: 'Supply, demand and real-time pricing by area.', topic: 'uber-surge' },
      { id: 'cl-transactions', title: 'Distributed transactions', detail: 'One checkout across three services: two-phase commit, sagas, undo steps and idempotent retries.', topic: 'distributed-transactions', guides: ['orchestration-vs-choreography-microservices', 'scale-life-beyond-distributed-transactions'] },
    ],
  },
  // Infra
  {
    id: 'docker',
    area: 'infra',
    stage: 'Foundations',
    title: 'Docker',
    why: 'Containers: build an image, run it, and run a whole stack with Compose.',
    steps: [
      { id: 'docker-why', title: 'Containers vs virtual machines', detail: 'What a container shares with its host, what it doesn\'t, and why it starts in milliseconds.', topic: 'docker-vs-vm', guides: ['how-does-docker-work'] },
      { id: 'docker-images', title: 'Images, Dockerfiles and layers', detail: 'Write a Dockerfile, build and tag an image, and keep it small with layer caching and multi-stage builds.', guides: ['top-8-must-know-docker-concepts', 'ref-docker-curriculum', '9-docker-best-practices-you-must-know'] },
      { id: 'docker-run', title: 'Running containers', detail: 'Ports, environment variables, volumes and logs: everything you pass to docker run.', guides: ['ref-docker-curriculum'] },
      { id: 'docker-compose', title: 'Docker Compose', detail: 'Run your Node app, Redis and Postgres together with one file and one command.', guides: ['ref-docker-curriculum'] },
      { id: 'docker-practice', title: 'Containerise one of your own Node projects', detail: 'A Dockerfile, a .dockerignore, a compose file with its database, and it runs on a clean machine.', practice: true },
    ],
  },
  {
    id: 'aws-start',
    area: 'infra',
    stage: 'Foundations',
    title: 'AWS basics',
    why: 'What the cloud is and why, the big picture, and who can do what with IAM.',
    steps: [
      { id: 'aws-basics', title: 'What AWS is, and why', detail: 'Buying vs renting servers, regions and Availability Zones, Auto Scaling, Lambda, and what each one costs.', topic: 'aws-basics', guides: ['2-decades-of-cloud-evolution', 'hidden-costs-of-the-cloud'] },
      { id: 'aws-overview', title: 'The big picture', detail: 'From one server to millions of users, and which AWS service does each job.', topic: 'scaling-aws', guides: ['what-are-the-most-important-aws-services-to-learn', 'aws-services-cheat-sheet'] },
      { id: 'aws-iam', title: 'IAM: users, roles and policies', detail: 'Who can do what. Roles for services, least privilege, explicit deny, and never long-lived keys in code.', topic: 'aws-iam', guides: ['scale-scalable-iam-architecture-to-secure-access-to-100-aws-accounts-at-segm'] },
      { id: 'aws-s3-upload', title: 'File uploads to S3', detail: 'Presigned URLs, PUT vs POST, multipart uploads that resume, and checking files after they land.', topic: 's3-file-upload', guides: ['how-to-upload-a-large-file-to-s3'] },
    ],
  },
  {
    id: 'traffic',
    area: 'infra',
    stage: 'Foundations',
    title: 'Serving traffic',
    why: 'Load balancers spread requests; CDNs cache close to users; a gateway guards the front door.',
    steps: [
      { id: 'sd-osi', title: 'The OSI model and TCP/IP', detail: 'The seven layers, TCP vs UDP, QUIC, and one request from the keyboard to the server with its round trips.', topic: 'osi-model', guides: ['what-is-osi-model', 'how-does-the-domain-name-system-dns-lookup-work'] },
      { id: 'sd-tcp-tls', title: 'TCP, ports 80 and 443, and SSL termination', detail: 'The three-way handshake, what a port is, how TLS locks the connection, and where the load balancer decrypts it.', topic: 'tcp-tls-termination', guides: ['18-common-ports-worth-knowing', 'how-does-https-work'] },
      { id: 'sd-dns', title: 'DNS', detail: 'How a name becomes an IP address: resolvers, root and TLD servers, caching and TTL.', topic: 'dns' },
      { id: 'sd-load-balancer', title: 'Load balancing', detail: 'Spreading requests, health checks, and layer 4 vs layer 7.', topic: 'load-balancer' },
      { id: 'sd-cdn', title: 'CDNs', detail: 'Caching at the edge, close to users.', topic: 'cdn' },
      { id: 'sd-edge-security', title: 'Edge security and CSRF', detail: 'Bot challenges, TLS fingerprints, Turnstile, and the CSRF tokens that stop other sites using your cookies.', topic: 'edge-bot-protection' },
      { id: 'sd-api-gateway', title: 'API gateway', detail: 'One front door: tokens, limits, routing and circuit breakers.', topic: 'api-gateway' },
      { id: 'sd-service-discovery', title: 'Service discovery', detail: 'How a caller finds a live instance: a registry, heartbeats, health checks and DNS.', topic: 'service-discovery', guides: ['primer-domain-name-system'] },
    ],
  },
  {
    id: 'kafka',
    area: 'infra',
    stage: 'Intermediate',
    title: 'Kafka',
    why: 'Topics, partitions and consumer groups, a real pipeline, and delivery guarantees.',
    steps: [
      { id: 'kafka-basics', title: 'Topics, partitions, offsets and consumer groups', detail: 'Events in an append-only log: keys pick partitions, a group shares them, offsets let you replay.', topic: 'kafka-basics', guides: ['the-ultimate-kafka-101-you-cannot-miss', 'why-is-kafka-fast'] },
      { id: 'kafka-pipeline', title: 'Replication and a real pipeline', detail: 'Brokers, replicas, acks, two consumer groups and a dead-letter topic, end to end.', topic: 'kafka' },
      { id: 'kafka-delivery', title: 'Delivery guarantees and idempotent consumers', detail: 'At-least-once delivery means duplicates; idempotency keys make them harmless.', topic: 'payment-idempotency', guides: ['can-kafka-lose-messages'] },
      { id: 'kafka-choose', title: 'Kafka, Redis Streams or a simple queue?', detail: 'When a log beats a queue, and when it is overkill.', guides: ['types-of-message-queue', 'how-do-message-queue-architectures-evolve', 'top-5-kafka-use-cases'] },
      { id: 'kafka-practice', title: 'Run Kafka in Docker Compose with a Node producer and consumer', detail: 'Publish an event from your app and process it in a second service.', practice: true, guides: ['ref-kafka-nodejs-tutorial'] },
    ],
  },
  {
    id: 'aws-build',
    area: 'infra',
    stage: 'Intermediate',
    title: 'AWS building blocks',
    why: 'Your own network, compute, load balancers, containers, data and monitoring.',
    steps: [
      { id: 'aws-vpc', title: 'VPC networking', detail: 'Subnets, route tables, NAT gateways and endpoints.', topic: 'aws-vpc', guides: ['tf-aws-vpc-simple'] },
      { id: 'aws-compute', title: 'Compute: EC2, then containers', detail: 'Instances, AMIs and Auto Scaling groups, and why most teams move to containers.', guides: ['aws-services-evolution', 'tf-aws-ecs-ec2-autoscaling'] },
      { id: 'aws-alb', title: 'Application Load Balancer', detail: 'Listeners, rules, target groups and health checks.', topic: 'aws-alb' },
      { id: 'aws-elb-types', title: 'Load balancer types: ALB, NLB, GWLB, CLB', detail: 'Which type to choose, cross-zone load balancing, sticky sessions, draining and Auto Scaling policies.', topic: 'aws-elb-types' },
      { id: 'aws-ecs', title: 'ECR and ECS on Fargate', detail: 'Task definitions, services, autoscaling and safe deploys.', topic: 'aws-ecs-fargate' },
      { id: 'aws-ecs-deploy', title: 'Deploy an app on ECS, end to end', detail: 'VPC, NAT, security groups, ALB, task definition, Fargate or an Auto Scaling group, the service, and one-off tasks for migrations and cron jobs.', topic: 'ecs-deploy', guides: ['tf-aws-ecs-ec2-autoscaling'] },
      { id: 'aws-data', title: 'Data: RDS, DynamoDB, S3, ElastiCache and MSK', detail: 'Managed Postgres, a key-value database, object storage, and managed Redis and Kafka.', guides: ['understanding-database-types', 'what-happens-when-you-upload-a-file-to-amazon-s3', 'scale-sql-vs-nosql', 'db-storage'] },
      { id: 'aws-observe', title: 'CloudWatch: logs, metrics and alarms', detail: 'Know when something breaks before your users tell you.', guides: ['logging-tracing-metrics', 'cloud-monitoring-cheat-sheet'] },
    ],
  },
  {
    id: 'terraform',
    area: 'infra',
    stage: 'Intermediate',
    title: 'Terraform',
    why: 'Infrastructure as code: plan, apply and state, then remote state with locking.',
    steps: [
      { id: 'tf-basics', title: 'Providers, resources, variables, outputs and state', detail: 'How plan and apply turn code into cloud resources, in-place vs replace, drift, and why state matters.', topic: 'terraform-basics', guides: ['how-does-terraform-turn-code-into-cloud', 'a-cheatsheet-on-infrastructure-as-code-landscape'] },
      { id: 'tf-state', title: 'Remote state with locking', detail: 'Keep state in S3 with a lock, so two people can never apply at once.', topic: 'terraform-state', guides: ['how-does-terraform-turn-code-into-cloud'] },
    ],
  },
  {
    id: 'kafka-reliability',
    area: 'infra',
    stage: 'Advanced',
    title: 'Kafka reliability',
    why: 'Not losing events: replicas, acks, idempotent producers and transactions.',
    steps: [
      { id: 'kafka-reliability', title: 'Durability and exactly-once', detail: 'ISR and min.insync.replicas, unclean leader election, idempotent producers, transactions and rebalances.', topic: 'kafka-reliability', guides: ['can-kafka-lose-messages'] },
    ],
  },
  {
    id: 'aws-ship',
    area: 'infra',
    stage: 'Advanced',
    title: 'Shipping and surviving',
    why: 'Blue/green deploys that roll back on their own, and recovering from a lost region.',
    steps: [
      { id: 'aws-cicd', title: 'CI/CD with blue/green deploys', detail: 'CodePipeline, CodeBuild and CodeDeploy, with an alarm that rolls back.', topic: 'aws-ecs-fullstack', guides: ['aws-ecs-fullstack-cicd', 'cicd-pipeline-explained-in-simple-terms'] },
      { id: 'aws-global-lb', title: 'Global vs local load balancing', detail: 'Route 53 or Global Accelerator picks the region, API Gateway checks the request, the ALB picks the server.', topic: 'global-load-balancing' },
      { id: 'aws-dr', title: 'Disaster recovery across regions', detail: 'RTO and RPO, the four strategies from backup and restore to active/active, and why replicas are not backups.', topic: 'aws-disaster-recovery', guides: ['cloud-disaster-recovery-strategies'] },
      { id: 'cl-logs', title: 'Log aggregation', detail: 'Collecting log lines from every host: agents, a Kafka buffer, indexers, full-text or label indexes, and hot and cold storage.', topic: 'log-aggregation', guides: ['scale-distributed-logging'] },
    ],
  },
  {
    id: 'terraform-scale',
    area: 'infra',
    stage: 'Expert',
    title: 'Terraform for a team',
    why: 'Versioned modules, an environment per root, and rebuilding a real stack from code.',
    steps: [
      { id: 'tf-modules', title: 'Modules and environments', detail: 'Versioned modules, a root per environment, promotion from dev to prod, and guards against destroy.', topic: 'terraform-modules', guides: ['tf-aws-vpc', 'tf-aws-alb', 'tf-aws-ecs'] },
      { id: 'tf-practice', title: 'Rebuild the full-stack ECS sample from its Terraform', detail: 'Plan it, read every resource it creates, apply it, then destroy it.', practice: true, guides: ['aws-ecs-fullstack-sample', 'aws-ecs-fullstack-modules'] },
    ],
  },
  // Databases
  {
    id: 'redis-start',
    area: 'databases',
    stage: 'Foundations',
    title: 'Redis basics',
    why: 'Data types and commands, TTLs, and why every command is atomic.',
    steps: [
      { id: 'redis-types', title: 'Data types and commands', detail: 'Strings, hashes, lists, sets and sorted sets, TTLs, and why every command is atomic.', topic: 'redis-basics', guides: ['the-ultimate-redis-101', 'how-can-redis-be-used', 'why-is-redis-so-fast'] },
    ],
  },
  {
    id: 'db-schema',
    area: 'databases',
    stage: 'Foundations',
    title: 'Writing a schema down',
    why: 'Tables, keys and relationships as text you can review, draw and turn into SQL.',
    steps: [
      { id: 'db-dbml', title: 'DBML: schemas as text', detail: 'Tables, refs, indexes and enums in DBML; the diagram, dbml2sql and db2dbml; and where generated SQL goes wrong.', topic: 'dbml' },
      { id: 'db-dbml-practice', title: 'Design three schemas in Schemata', detail: 'Answer Schemata\'s DBML design questions: a food-delivery app, a hotel booking and a team chat. Check each against its rules.', practice: true },
    ],
  },
  {
    id: 'db-inside',
    area: 'databases',
    stage: 'Foundations',
    title: 'How databases work inside',
    why: 'B-trees, LSM-trees, transactions and query plans: the reading behind every choice.',
    steps: [
      { id: 'cl-storage-engines', title: 'Storage engines: B-tree vs LSM-tree', detail: 'How rows sit on disk: in-place pages or sorted files merged later, and the read, write and space amplification each one costs.', topic: 'storage-engines' },
      { id: 'db-isolation', title: 'Transaction isolation levels', detail: 'Dirty reads, non-repeatable reads, phantoms, lost updates and write skew: what each level stops in PostgreSQL and MySQL, and the targeted fixes.', topic: 'isolation-levels', guides: ['db-isolation-levels'] },
      { id: 'sd-db-internals', title: 'How a database works inside', detail: 'B-trees and LSM-trees, transactions and isolation levels, and how a query is planned: the reading list behind every database choice.', guides: ['ref-awesome-database-learning', 'db-b-tree', 'db-lsm-tree', 'db-isolation-levels', 'db-query-optimizer'] },
    ],
  },
  {
    id: 'redis-cache',
    area: 'databases',
    stage: 'Intermediate',
    title: 'Caching',
    why: 'Cache-aside, invalidation, a cache across many nodes, and adding it to your app.',
    steps: [
      { id: 'redis-cache', title: 'Caching patterns', detail: 'Cache-aside, TTLs and invalidation, and what happens on a miss storm.', topic: 'query-cache', guides: ['top-5-caching-strategies'] },
      { id: 'redis-distributed', title: 'A cache across many nodes', detail: 'Sharding keys, replication and eviction when one Redis is not enough.', topic: 'distributed-cache', guides: ['memcached-vs-redis'] },
      { id: 'redis-practice', title: 'Add caching and a rate limiter to your Dockerised app', detail: 'Redis in the compose file, cache-aside on one slow endpoint, a limit on the login route.', practice: true },
    ],
  },
  {
    id: 'db-fast-queries',
    area: 'databases',
    stage: 'Intermediate',
    title: 'Queries that stay fast',
    why: 'Lists that stay quick on page 6,000, and why OFFSET doesn\'t.',
    steps: [
      { id: 'db-pagination', title: 'Pagination at scale', detail: 'Why OFFSET slows down on deep pages, keyset cursors on (created_at, id), previous pages, and totals without COUNT(*).', topic: 'pagination', guides: ['how-do-we-perform-pagination-in-api-design'] },
      { id: 'db-bloom', title: 'Bloom filters', detail: 'A tiny bit array that says "definitely not" or "maybe": sizing it, its false positives, and where it guards a database.', topic: 'bloom-filter', guides: ['db-bloom-filter'] },
      { id: 'db-pagination-practice', title: 'Switch one list to cursors', detail: 'Time an endpoint at page 1 and page 5k with EXPLAIN ANALYZE, add the (created_at, id) index, move it to a cursor, and time it again.', practice: true },
    ],
  },
  {
    id: 'db-cdc',
    area: 'databases',
    stage: 'Advanced',
    title: 'Streaming changes out of a database',
    why: 'Read the database log to feed search, caches and warehouses, without losing or double-counting a change.',
    steps: [
      { id: 'db-cdc-topic', title: 'Change data capture', detail: 'Log-based capture vs polling and triggers, replication slots, snapshots, at-least-once delivery and idempotent consumers.', topic: 'change-data-capture', guides: ['change-data-capture-key-to-leverage-real-time-data', 'delivery-semantics'] },
      { id: 'db-cdc-practice', title: 'Stream a table into a search index', detail: 'Run Postgres, Debezium and Kafka in Docker Compose, then update, delete and replay a row and watch each event.', practice: true },
    ],
  },
  {
    id: 'redis-coordination',
    area: 'databases',
    stage: 'Intermediate',
    title: 'Coordination with Redis',
    why: 'Rate limits, distributed locks and pub/sub, and where each one breaks.',
    steps: [
      { id: 'redis-rate-limit', title: 'Rate limiting with Redis', detail: 'Token buckets and sliding windows with atomic counters.', topic: 'rate-limiter' },
      { id: 'redis-locks', title: 'Distributed locks and their pitfalls', detail: 'SET NX with a TTL, fencing tokens, and when the database should hold the lock instead.', topic: 'locking', guides: ['db-isolation-levels'] },
      { id: 'redis-pubsub', title: 'Pub/sub', detail: 'Publishing messages to subscribers, and why a subscriber that was offline never sees them.', guides: ['build-a-simple-chat-application'] },
    ],
  },
  {
    id: 'db-replication',
    area: 'databases',
    stage: 'Intermediate',
    title: 'Copies of a database',
    why: 'Followers for reads and for survival: what the primary waits for, how stale a read can be, and what a failover loses.',
    steps: [
      { id: 'db-replication', title: 'Replication, lag and failover', detail: 'Asynchronous and synchronous commits, replication lag, read-your-writes, promoting a follower and avoiding two primaries.', topic: 'database-replication', guides: ['read-replica-pattern', 'scale-replication'] },
    ],
  },
  {
    id: 'redis-durability',
    area: 'databases',
    stage: 'Advanced',
    title: 'Persistence and failover',
    why: 'RDB and AOF, replicas, Sentinel and Cluster, and killing the primary on purpose.',
    steps: [
      { id: 'redis-persist', title: 'Persistence, replication and failover', detail: 'RDB vs the AOF, replicas and Sentinel, and what each kind of failure really loses.', topic: 'redis-persistence', guides: ['how-does-redis-persist-data', 'how-redis-architecture-evolve'] },
      { id: 'redis-replicate', title: 'Replication, Sentinel and Cluster', detail: 'How a replica syncs and catches up, how Sentinel picks a new primary, and how Cluster splits keys into 16,384 slots.', topic: 'redis-replication', guides: ['how-redis-architecture-evolve', 'scale-replication'] },
      { id: 'redis-practice-failover', title: 'Kill the primary on purpose', detail: 'Run a primary, a replica and three Sentinels in Docker Compose, stop the primary, and time the failover.', practice: true },
    ],
  },
  {
    id: 'partitioning',
    area: 'databases',
    stage: 'Advanced',
    title: 'Partitioning data',
    why: 'Consistent hashing and sharding: splitting data across machines without pain.',
    steps: [
      { id: 'sd-hashing', title: 'Consistent hashing', detail: 'Adding a server without moving every key.', topic: 'consistent-hashing' },
      { id: 'sd-sharding', title: 'Sharding a database', detail: 'Choosing a shard key, hot shards and resharding.', topic: 'database-sharding', guides: ['db-data-partitioning'] },
    ],
  },
  {
    id: 'consensus',
    area: 'databases',
    stage: 'Expert',
    title: 'Replication and consensus',
    why: 'A Dynamo-style store with quorums, and Raft keeping replicas in agreement.',
    steps: [
      { id: 'sd-dfs', title: 'A distributed file system (HDFS and GFS)', detail: 'A NameNode for the map, DataNodes for big blocks, rack-aware copies, heartbeats, re-copying lost blocks, erasure coding and the small-files problem.', topic: 'distributed-file-system', guides: ['scale-distributed-storage'] },
      { id: 'sd-object-store', title: 'Object storage (S3-style)', detail: 'Flat keys, a metadata index, erasure coding and checksums.', topic: 'object-storage', guides: ['scale-object-storage'] },
      { id: 'sd-kv', title: 'A key-value store, Dynamo-style', detail: 'Replication, quorums and what CAP means in practice.', topic: 'key-value-store', guides: ['db-replication-consistency'] },
      { id: 'sd-leader', title: 'Leader election', detail: 'How Raft picks one leader and keeps a log in agreement.', topic: 'leader-election', guides: ['db-consensus'] },
      { id: 'sd-gossip', title: 'Gossip and failure detection', detail: 'SWIM: ping, ask helpers, suspect, then declare dead, and spread the news in log n rounds.', topic: 'gossip-protocol', guides: ['db-consensus'] },
    ],
  },
  // AI
  {
    id: 'ai-rag',
    area: 'ai',
    stage: 'Intermediate',
    title: 'RAG pipelines',
    why: 'Chunking, embeddings, hybrid search and answers with citations.',
    steps: [
      { id: 'ai-rag', title: 'RAG pipeline', detail: 'Chunking, embeddings, hybrid search and citations.', topic: 'rag-pipeline' },
    ],
  },
  {
    id: 'ai-gateway',
    area: 'ai',
    stage: 'Intermediate',
    title: 'LLM gateway',
    why: 'One front door for models: keys, budgets, routing and fallbacks.',
    steps: [
      { id: 'ai-gateway', title: 'LLM gateway', detail: 'Keys, budgets, routing, token limits and fallbacks.', topic: 'llm-gateway' },
    ],
  },
  {
    id: 'ai-tool-calling',
    area: 'ai',
    stage: 'Intermediate',
    title: 'Tool calling',
    why: 'How a model uses your code: definitions in, a structured request out, your app runs it.',
    steps: [
      { id: 'ai-tool-calling', title: 'Tool calling under the hood', detail: 'The five steps, both providers\' formats, validation, permissions and parallel calls.', topic: 'tool-calling', guides: ['what-is-an-ai-agent'] },
      { id: 'ai-structured-decisions', title: 'LLM vs Jev vs constrained decoding', detail: 'Free text, JSON mode, schema-constrained decoding and decision models with probabilities; routing on a confidence threshold.', topic: 'llm-vs-jev-vs-cdm' },
    ],
  },
  {
    id: 'ai-guardrails',
    area: 'ai',
    stage: 'Intermediate',
    title: 'Guardrails and evals',
    why: 'Stop an assistant making things up, and prove it with an eval set.',
    steps: [
      { id: 'ai-guardrails', title: 'LLM guardrails', detail: 'Grounding, citation checks, a judge model, handing over, and evals.', topic: 'llm-guardrails', guides: ['how-does-chatgpt-work'] },
    ],
  },
  {
    id: 'ai-vector',
    area: 'ai',
    stage: 'Advanced',
    title: 'Vector databases',
    why: 'HNSW and IVF-PQ indexes, recall, and filtered search.',
    steps: [
      { id: 'ai-vector', title: 'Vector database', detail: 'HNSW, IVF-PQ, recall and filtered search.', topic: 'vector-database' },
    ],
  },
  {
    id: 'ai-agent',
    area: 'ai',
    stage: 'Advanced',
    title: 'Agents with tools',
    why: 'The agent loop, tool policy, prompt injection and safe actions.',
    steps: [
      { id: 'ai-agent', title: 'AI agent with tools', detail: 'The agent loop, tool policy, prompt injection and idempotent actions.', topic: 'ai-agent' },
      { id: 'ai-agent-context', title: 'Context engineering for long-running agents', detail: 'Compaction, notes, clearing tool results and sub-agents.', topic: 'agent-context', guides: ['what-is-an-ai-agent'] },
    ],
  },
  {
    id: 'ai-frameworks',
    area: 'ai',
    stage: 'Advanced',
    title: 'LangChain and LangGraph',
    why: 'Build agents with the standard libraries: one model interface, tools, middleware, graphs and checkpoints.',
    steps: [
      { id: 'ai-langchain', title: 'LangChain', detail: 'createAgent, tools, any provider, and middleware that asks a person.', topic: 'langchain', guides: ['what-is-an-ai-agent'] },
      { id: 'ai-langgraph', title: 'LangGraph', detail: 'State, nodes and edges, checkpoints, interrupt and resume, time travel.', topic: 'langgraph' },
    ],
  },
  {
    id: 'ai-fine-tuning',
    area: 'ai',
    stage: 'Expert',
    title: 'Fine-tuning a model',
    why: 'Teach an open model your format and tone on one GPU, and serve one adapter per task.',
    steps: [
      { id: 'ai-lora', title: 'LoRA and QLoRA', detail: 'Low-rank adapters, where the memory goes, 4-bit NF4 bases, and merging or serving many adapters.', topic: 'lora-qlora' },
    ],
  },
  {
    id: 'ai-inference',
    area: 'ai',
    stage: 'Expert',
    title: 'Running your own model',
    why: 'Model weights, GPU memory, quantization and the KV cache, served with vLLM.',
    steps: [
      { id: 'ai-inference', title: 'Model weights & LLM inference', detail: 'How big a model is, which GPU it needs, and how fast it answers.', topic: 'llm-inference', guides: ['the-open-source-ai-stack', 'scale-scaling-aiml-infrastructure-at-uber'] },
    ],
  },
  // Final project
  {
    id: 'project',
    area: null,
    stage: 'Expert',
    title: 'Final project',
    why: 'One app, the whole path: Docker, Redis, Kafka, AWS and Terraform together.',
    steps: [
      { id: 'project-docker', title: 'Dockerise a Node app with Redis caching', detail: 'Parts 1 and 2: compose file, cache-aside and a rate limiter.', practice: true },
      { id: 'project-kafka', title: 'Publish its events to Kafka', detail: 'Part 3: one producer, one consumer that is safe to run twice.', practice: true },
      { id: 'project-aws', title: 'Deploy it on ECS Fargate behind an ALB in your own VPC', detail: 'Part 5: private subnets, a NAT gateway per zone, autoscaling on CPU.', practice: true },
      { id: 'project-terraform', title: 'Write all of it in Terraform with a blue/green pipeline', detail: 'Part 6: remote state, modules, and a 5xx alarm that rolls back.', practice: true },
    ],
  },
]

export const ROADMAP_STEPS = ROADMAP.flatMap((part) => part.steps.map((step) => ({ part, step })))

export function stepDone(step: RoadmapStep, progress: Progress): boolean {
  return step.topic ? Boolean(progress.topics[step.topic]?.completed) : Boolean(progress.roadmap?.[step.id])
}

export const partDone = (part: RoadmapPart, progress: Progress) => part.steps.filter((s) => stepDone(s, progress)).length

/** An area's modules, in order; the final project belongs to none. */
export const partsOf = (area: AreaId | null) => ROADMAP.filter((part) => part.area === area)

export const partById = (id: string | null | undefined) => ROADMAP.find((part) => part.id === id)

/** The module after this one in its track (the final project has none). */
export function nextPart(part: RoadmapPart): RoadmapPart | null {
  const track = partsOf(part.area)
  return track[track.indexOf(part) + 1] ?? null
}

/** The next topic after this one in its area's track, to keep reading in order. */
export function nextTopicAfter(topicId: string): string | null {
  const at = ROADMAP_STEPS.findIndex(({ step }) => step.topic === topicId)
  if (at < 0) return null
  const area = ROADMAP_STEPS[at].part.area
  return ROADMAP_STEPS.slice(at + 1).find(({ part, step }) => part.area === area && step.topic && step.topic !== topicId)?.step.topic ?? null
}

/**
 * The first step not done yet, in order, or null when everything is. Given an area,
 * only that track counts.
 */
export function nextStep(progress: Progress, area?: AreaId) {
  return ROADMAP_STEPS.find(({ part, step }) => (!area || part.area === area) && !stepDone(step, progress)) ?? null
}

/**
 * The track you're on: the area of the topic you opened most recently, or the first
 * area if you haven't opened one yet.
 */
export function currentArea(progress: Progress): AreaId {
  let latest: { at: number; area: AreaId } | null = null
  for (const [id, p] of Object.entries(progress.topics)) {
    const area = AREA_OF[id]
    if (area && p.lastOpenedAt && (!latest || p.lastOpenedAt > latest.at)) latest = { at: p.lastOpenedAt, area }
  }
  return latest?.area ?? AREAS[0].id
}

/** Topics no part mentions yet (new ones), so they still have a place to be read. */
export function unplacedTopics(topics: TopicMeta[], area?: AreaId): TopicMeta[] {
  const placed = new Set(ROADMAP_STEPS.map(({ step }) => step.topic).filter(Boolean))
  return topics.filter((t) => !placed.has(t.id) && (!area || AREA_OF[t.id] === area))
}
