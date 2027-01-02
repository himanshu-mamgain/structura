// Deep links between topics. When a topic's text mentions something another topic
// teaches ("Redis Sentinel", "rate limiter", "consistent hashing"), the first mention
// in each section links there, to the exact section in Read mode when there is one.
// The rules are written by hand, so a link always means "this is explained over there";
// `npm run test:links` checks that every target topic and section exists.

import type { Block, Rich } from './notesFormat'
import { withBase } from '../base'

export interface LinkRule {
  /** The topic that explains it. */
  topic: string
  /** A heading in that topic's Read mode (its deep note's ## sections, or its explanation's). */
  section?: string
  /** Words that link there, singular and plural spelled out. Case doesn't matter unless `exact`. */
  terms: string[]
  /** Match the capitals exactly: for names and acronyms (RAG, IAM, Raft). */
  exact?: boolean
  /** Link only if the same paragraph also matches this, or the text is from one of `nearTopics`. */
  near?: RegExp
  nearTopics?: string[]
  /** Don't link if the same paragraph matches this. */
  far?: RegExp
  /** Link from its own topic too: for a section of its Read-mode article that explains the term. */
  inTopic?: boolean
}

const REDIS = /\bRedis\b|\bSentinel/
const REDIS_TOPICS = ['redis-basics', 'redis-persistence', 'redis-replication', 'distributed-cache', 'locking']

// Earlier rules win when two match the same words, so the specific ones come first.
export const LINK_RULES: LinkRule[] = [
  // Redis: replication, Sentinel, Cluster
  { topic: 'database-replication', section: 'Replication lag and stale reads', terms: ['replication lag', 'read-your-writes', 'read your writes', 'read-after-write', 'stale read', 'stale reads', 'monotonic reads'] },
  { topic: 'database-replication', section: 'Synchronous, semi-synchronous and asynchronous', terms: ['semi-synchronous', 'semisynchronous', 'synchronous replication', 'async replication', 'synchronous_commit'] },
  { topic: 'database-replication', section: 'Failover and split brain', terms: ['split brain', 'split-brain', 'fencing token', 'fencing tokens', 'pg_rewind'] },
  { topic: 'database-replication', section: 'How the log is shipped', terms: ['write-ahead log', 'WAL', 'binlog', 'binary log', 'log shipping', 'streaming replication'], exact: true },
  { topic: 'database-replication', terms: ['primary-replica', 'primary-follower', 'leader-follower', 'master-slave', 'database replication', 'read replica lag'] },
  { topic: 'redis-replication', section: 'Sentinel: automatic failover', terms: ['Redis Sentinel', 'Sentinels', 'Sentinel'], exact: true },
  { topic: 'redis-replication', section: 'Redis Cluster: sharding with failover', terms: ['Redis Cluster', 'Redis clusters', 'cluster mode', 'hash slot', 'hash slots', 'hash tag', 'hash tags', 'CROSSSLOT'] },
  { topic: 'redis-replication', section: 'Redis Cluster: sharding with failover', terms: ['shards', 'shard', 'sharded', 'sharding'], near: REDIS, nearTopics: REDIS_TOPICS },
  { topic: 'redis-replication', section: 'Moving slots: MOVED and ASK', terms: ['MOVED', 'ASK redirect', 'resharding'], exact: true },
  { topic: 'redis-replication', section: 'Full sync and partial resync', terms: ['partial resync', 'partial resynchronization', 'full resync', 'full sync', 'replication backlog', 'repl-backlog-size', 'PSYNC'] },
  { topic: 'redis-replication', section: 'Asynchronous: what a failover can lose', terms: ['min-replicas-to-write', 'asynchronous replication', 'replication is asynchronous'] },
  { topic: 'redis-replication', section: 'How replication works', terms: ['Redis replica', 'Redis replicas', 'Redis replication', 'replication', 'replicas', 'replica', 'read replicas', 'read replica'], near: REDIS, nearTopics: REDIS_TOPICS },
  { topic: 'redis-persistence', terms: ['AOF', 'RDB snapshot', 'RDB snapshots', 'RDB', 'appendfsync'], exact: true },
  { topic: 'redis-persistence', terms: ['append-only file'], near: REDIS, nearTopics: REDIS_TOPICS },
  { topic: 'redis-persistence', terms: ['persistence', 'fsync'], near: REDIS, nearTopics: ['redis-basics', 'redis-replication', 'distributed-cache'] },
  { topic: 'processes-threads', section: 'What an operating system, a process and a thread are', terms: ['process vs thread', 'processes and threads', 'processes vs threads'], inTopic: true },
  { topic: 'processes-threads', section: 'How the CPU is shared: the scheduler and context switches', terms: ['context switch', 'context switches', 'context switching'], inTopic: true },
  { topic: 'processes-threads', section: 'How memory is kept apart: virtual memory', terms: ['virtual memory', 'page fault', 'page faults', 'copy-on-write'], inTopic: true },
  { topic: 'processes-threads', section: 'Deadlock', terms: ['deadlock', 'deadlocks'], far: /deadlock_timeout|deadlock detected/, inTopic: true },
  { topic: 'processes-threads', section: 'Sharing data: race conditions, mutexes, semaphores', terms: ['semaphore', 'semaphores'], inTopic: true },
  { topic: 'processes-threads', section: 'Three ways to run a server', terms: ['thread pool', 'thread pools', 'non-blocking I/O', 'worker threads'], inTopic: true },
  { topic: 'locking', section: 'Mutex: a lock inside one program', terms: ['mutex', 'mutexes', 'mutual exclusion'], inTopic: true },
  { topic: 'locking', section: 'What a race condition is', terms: ['race condition', 'race conditions', 'lost update', 'lost updates'], inTopic: true },
  { topic: 'locking', section: 'The paused holder, and fencing tokens', terms: ['fencing token', 'fencing tokens'], inTopic: true },
  { topic: 'monolith-microservices', section: 'What a modular monolith is', terms: ['modular monolith', 'modular monoliths'], inTopic: true },
  { topic: 'monolith-microservices', section: 'What microservices are', terms: ['microservice architecture', 'microservices architecture', 'monolith vs microservices'], inTopic: true },
  { topic: 'monolith-microservices', section: 'What SOA is, and how it differs', terms: ['service-oriented architecture', 'SOA', 'enterprise service bus', 'ESB'], exact: true, inTopic: true },
  { topic: 'monolith-microservices', section: 'What a backend for frontend is', terms: ['backend for frontend', 'backends for frontends', 'BFF', 'BFFs'], exact: true, inTopic: true },
  { topic: 'monolith-microservices', section: 'Splitting a monolith: the strangler fig', terms: ['strangler fig', 'strangler pattern'], inTopic: true },
  { topic: 'monolith-microservices', section: 'What microservices are', terms: ['distributed monolith'], inTopic: true },
  { topic: 'clean-architecture', section: 'Hexagonal architecture: ports and adapters', terms: ['hexagonal architecture', 'ports and adapters'], inTopic: true },
  { topic: 'clean-architecture', section: 'Clean architecture and the dependency rule', terms: ['clean architecture', 'dependency rule', 'onion architecture'], inTopic: true },
  { topic: 'clean-architecture', section: 'Layered architecture', terms: ['layered architecture', 'n-tier architecture'], inTopic: true },
  { topic: 'clean-architecture', section: 'Domain-driven design', terms: ['domain-driven design', 'DDD'], exact: true, inTopic: true },
  { topic: 'clean-architecture', section: 'Domain-driven design', terms: ['bounded context', 'bounded contexts', 'ubiquitous language', 'anti-corruption layer'], inTopic: true },
  { topic: 'clean-architecture', section: 'Domain-driven design', terms: ['aggregate root', 'value object', 'value objects'], inTopic: true },
  { topic: 'clean-architecture', section: 'Clean architecture and the dependency rule', terms: ['anemic domain model', 'anemic model', 'rich domain model'], inTopic: true },
  { topic: 'change-data-capture', section: 'What change data capture is', terms: ['change data capture', 'Change data capture', 'CDC', 'Debezium'], exact: true, inTopic: true },
  { topic: 'change-data-capture', section: 'Replication slots and the LSN', terms: ['replication slot', 'replication slots', 'LSN'], exact: true, inTopic: true },
  { topic: 'saga-outbox', section: 'What a saga is', terms: ['saga pattern', 'Saga pattern', 'saga', 'sagas', 'compensating transaction', 'compensating transactions'], inTopic: true },
  { topic: 'saga-outbox', section: 'The transactional outbox', terms: ['transactional outbox', 'outbox pattern', 'outbox table', 'dual-write problem', 'dual write', 'dual-write'], inTopic: true },
  { topic: 'saga-outbox', section: 'Orchestration or choreography', terms: ['saga orchestrator', 'orchestration vs choreography', 'orchestration or choreography', 'choreography'], inTopic: true },
  { topic: 'saga-outbox', section: 'Duplicates: the inbox table', terms: ['inbox table', 'idempotent consumer', 'idempotent consumers'], inTopic: true },
  { topic: 'event-sourcing-cqrs', section: 'What event sourcing is', terms: ['event sourcing', 'Event sourcing', 'event-sourced', 'event store', 'event stores'], inTopic: true },
  { topic: 'event-sourcing-cqrs', section: 'What CQRS is', terms: ['CQRS', 'command query responsibility segregation', 'read model', 'read models'], inTopic: true },
  { topic: 'event-sourcing-cqrs', section: 'Snapshots', terms: ['snapshot every', 'aggregate snapshot', 'aggregate snapshots'], inTopic: true },
  { topic: 'pagination', section: 'How keyset pagination works', terms: ['keyset pagination', 'cursor pagination', 'cursor-based pagination', 'keyset cursor', 'keyset cursors'], inTopic: true },
  { topic: 'pagination', section: 'How OFFSET works underneath, and why it slows down', terms: ['offset pagination', 'deep pages', 'deep pagination'], inTopic: true },
  { topic: 'pagination', terms: ['pagination', 'paginate', 'paginated'] },
  { topic: 'bloom-filter', terms: ['bloom filter', 'bloom filters', 'bloom-filter'] },
  { topic: 'food-delivery', terms: ['food delivery', 'courier dispatch', 'order dispatch', 'DoorDash', 'Swiggy'] },
  { topic: 'time-series-database', terms: ['time series database', 'time-series database', 'TSDB', 'Gorilla compression', 'high-cardinality', 'high cardinality', 'delta of delta'] },
  { topic: 'isolation-levels', section: 'The five anomalies, one example each', terms: ['dirty read', 'dirty reads', 'non-repeatable read', 'non-repeatable reads', 'phantom read', 'phantom reads', 'write skew'] },
  { topic: 'isolation-levels', section: 'How databases isolate: MVCC and locks', terms: ['MVCC', 'multi-version concurrency control'], exact: true },
  { topic: 'isolation-levels', section: 'How Serializable works in each database', terms: ['Serializable Snapshot Isolation', 'serialization failure', 'serialization failures'] },
  { topic: 'isolation-levels', terms: ['isolation level', 'isolation levels', 'Read Committed', 'Repeatable Read'] },
  { topic: 'storage-engines', terms: ['storage engine', 'storage engines', 'write amplification', 'read amplification', 'space amplification', 'B-tree', 'B-trees', 'B-tree index'] },
  { topic: 'distributed-counter', terms: ['sharded counter', 'sharded counters', 'distributed counter', 'like counter', 'hot row', 'hot key'] },
  { topic: 'flash-sale', terms: ['flash sale', 'flash sales', 'overselling', 'oversell', 'oversold'] },
  { topic: 'search-engine', terms: ['inverted index', 'inverted indexes', 'posting list', 'posting lists', 'BM25', 'TF-IDF', 'Elasticsearch', 'full-text search'] },
  { topic: 'top-k-trending', terms: ['count-min sketch', 'heavy hitters', 'heavy hitter', 'top-k', 'trending hashtags'] },
  { topic: 'locking', section: 'Database locks: let the data guard itself', terms: ['FOR NO KEY UPDATE', 'FOR KEY SHARE', 'row-lock levels', 'row lock levels'], exact: true, inTopic: true },
  { topic: 'locking', section: 'Table locks in Postgres: locking the whole table', terms: ['table lock', 'table locks', 'table-level lock', 'table-level locks', 'ACCESS EXCLUSIVE', 'lock_timeout'], inTopic: true },
  { topic: 'locking', section: 'Table locks in Postgres: locking the whole table', terms: ['advisory lock', 'advisory locks'], inTopic: true },
  { topic: 'locking', terms: ['distributed lock', 'distributed locks', 'Redis lock', 'Redis locks', 'Redlock'] },
  { topic: 'redis-basics', terms: ['sorted set', 'sorted sets'] },
  { topic: 'redis-basics', terms: ['Redis'], exact: true },

  // Patterns
  { topic: 'rate-limiter', section: 'How rules are stored', terms: ['Rules Store', 'rules store', 'rate limit rules', 'rate-limit rules'], inTopic: true },
  { topic: 'rate-limiter', section: 'Fail open or fail closed', terms: ['fail open', 'fail closed', 'fails open', 'fails closed', 'fail-open', 'fail-closed'], inTopic: true },
  { topic: 'rate-limiter', section: 'The fallback limiter', terms: ['Local Fallback Limiter', 'fallback limiter', 'local fallback'], inTopic: true },
  { topic: 'rate-limiter', terms: ['rate limiter', 'rate limiters', 'rate limiting', 'rate-limiting', 'rate limit', 'rate limits', 'token bucket', 'token buckets', 'sliding window', 'leaky bucket'] },
  { topic: 'retry-backoff', section: 'What a retry storm is', terms: ['retry storm', 'retry storms'], inTopic: true },
  { topic: 'retry-backoff', section: 'Limits: tries, budgets and layers', terms: ['retry budget', 'retry budgets'], inTopic: true },
  { topic: 'retry-backoff', section: 'Jitter: the random part', terms: ['Backoff + Jitter', 'full jitter', 'equal jitter', 'decorrelated jitter', 'jittered backoff', 'jitter'], far: /bandwidth|latency|buffering/i, inTopic: true },
  { topic: 'retry-backoff', section: 'How exponential backoff works', terms: ['exponential backoff', 'exponential back-off', 'backoff'], inTopic: true },
  // Retries, backoff and jitter link to retry-backoff above; the breaker itself links to its own topic.
  { topic: 'circuit-breaker', section: 'Circuit breaker: the three states', terms: ['circuit breaker', 'circuit breakers', 'half-open', 'cascading failure', 'cascading failures'], far: /deploy|rollback|rolling|\btasks?\b|task definition|bad image/i },
  { topic: 'circuit-breaker', section: 'Bulkheads: separate pools', terms: ['bulkhead', 'bulkheads'] },
  { topic: 'api-gateway', terms: ['API gateway', 'API gateways', 'API Gateway'] },
  { topic: 'global-load-balancing', section: 'Global Accelerator: balancing with anycast', terms: ['Global Accelerator', 'anycast'], inTopic: true },
  { topic: 'global-load-balancing', section: 'Route 53: balancing with DNS answers', terms: ['latency routing', 'latency-based routing', 'Route 53 health check', 'Route 53 health checks', 'DNS failover'], inTopic: true },
  { topic: 'global-load-balancing', terms: ['global load balancer', 'global load balancers', 'global load balancing', 'multi-region'] },
  { topic: 'consistent-hashing', terms: ['consistent hashing', 'hash ring', 'virtual nodes', 'vnodes'] },
  { topic: 'database-sharding', terms: ['shard key', 'shard keys', 'sharding', 'sharded', 'shards', 'resharding', 'scatter-gather'] },
  { topic: 'distributed-cache', terms: ['cache-aside', 'cache stampede', 'cache stampedes', 'thundering herd', 'distributed cache', 'single-flight'] },
  { topic: 'query-cache', terms: ['LRU', 'least recently used'] },
  { topic: 'object-storage', terms: ['erasure coding', 'erasure code', 'erasure codes', 'Reed-Solomon', 'object storage', 'object store'] },
  { topic: 'key-value-store', terms: ['read repair', 'hinted handoff', 'sloppy quorum', 'LSM tree', 'LSM-tree', 'LSM trees', 'SSTable', 'SSTables', 'memtable', 'quorum reads', 'quorum writes'] },
  { topic: 'service-discovery', terms: ['service discovery', 'service registry', 'Eureka', 'client-side discovery', 'server-side discovery'] },
  { topic: 'video-conferencing', terms: ['video conferencing', 'video call', 'video calls', 'WebRTC', 'simulcast'] },
  { topic: 'webhook-delivery', terms: ['webhook', 'webhooks', 'webhook delivery'], far: /Web Push|push notification|service worker/i },
  { topic: 'online-judge', terms: ['online judge', 'code judge', 'LeetCode', 'Codeforces', 'seccomp'], exact: true },
  { topic: 'leader-election', terms: ['Raft'], exact: true },
  { topic: 'leader-election', terms: ['leader election', 'election timeout'] },
  { topic: 'leader-election', terms: ['consensus'], far: /\bSentinel/ },
  { topic: 'feature-flags', terms: ['feature flag', 'feature flags', 'feature toggle', 'feature toggles', 'kill switch', 'kill switches', 'percentage rollout', 'percentage rollouts'] },
  { topic: 'gossip-protocol', terms: ['gossip protocol', 'gossip protocols', 'gossiping', 'SWIM', 'failure detector', 'failure detection'] },
  { topic: 'unique-id-generator', terms: ['Snowflake ID', 'Snowflake IDs', 'Snowflake-style', 'Snowflake'], exact: true },
  { topic: 'authentication', terms: ['JWT', 'JWTs', 'JSON Web Token', 'refresh token', 'refresh tokens', 'session cookie', 'session cookies', 'OAuth', 'OAuth 2.0', 'PKCE'], exact: true },
  { topic: 'authentication', terms: ['password hashing', 'sign-in', 'authentication'], near: /\b(?:JWT|session|OAuth|cookie|token)/i },
  { topic: 'unique-id-generator', terms: ['unique ID generator', 'ID generator'] },
  { topic: 'leaderboard', section: 'What a Redis sorted set is', terms: ['sorted set', 'sorted sets', 'skip list', 'skip lists', 'ZREVRANK', 'ZREVRANGE'], near: REDIS, nearTopics: [...REDIS_TOPICS, 'leaderboard'], inTopic: true },
  { topic: 'leaderboard', terms: ['leaderboard', 'leaderboards', 'game leaderboard'] },
  { topic: 'job-scheduler', terms: ['job scheduler', 'distributed scheduler', 'cron job', 'cron jobs', 'lease reaper'] },
  { topic: 'distributed-file-system', terms: ['HDFS', 'GFS', 'Google File System', 'Hadoop Distributed File System', 'NameNode', 'DataNode', 'DataNodes', 'distributed file system'], exact: true },
  { topic: 'hotel-reservation', terms: ['hotel reservation', 'hotel booking', 'room inventory', 'overbooking', 'half-open range'] },
  { topic: 'ticket-booking', terms: ['ticket booking', 'seat hold', 'seat holds', 'waiting room', 'virtual waiting room', 'double booking'] },
  { topic: 'photo-sharing', terms: ['photo sharing', 'pre-signed URL', 'pre-signed URLs', 'presigned URL', 'sharded counter', 'sharded like counter'] },
  { topic: 'payment-idempotency', terms: ['idempotency key', 'idempotency keys', 'Idempotency-Key'] },
  { topic: 'payment-system', terms: ['payment system', 'payment service provider', 'double-entry ledger', 'reconciliation job', 'settlement file'] },
  { topic: 'distributed-transactions', section: 'The blocking problem', terms: ['blocking protocol'], inTopic: true },
  { topic: 'distributed-transactions', section: 'Two-phase commit: ask, lock, then decide', terms: ['two-phase commit', 'two phase commit', '2PC', 'PREPARE TRANSACTION', 'COMMIT PREPARED'], exact: true },
  { topic: 'distributed-transactions', section: 'Saga: small steps, with undo', terms: ['saga', 'sagas', 'compensating transaction', 'compensating transactions'] },
  { topic: 'distributed-transactions', section: 'Saga: small steps, with undo', terms: ['distributed transaction', 'distributed transactions'] },
  { topic: 'queue-types', section: 'Standard and FIFO queues', terms: ['FIFO queue', 'FIFO queues', 'standard queue', 'standard queues', 'message group id'], inTopic: true },
  { topic: 'queue-types', section: 'Priority queues', terms: ['priority queue', 'priority queues'], inTopic: true },
  { topic: 'queue-types', section: 'Delay queues', terms: ['delay queue', 'delay queues'], inTopic: true },
  { topic: 'queue-types', section: 'Pub/sub and point-to-point', terms: ['pub/sub', 'publish/subscribe', 'point-to-point', 'fanout exchange'], inTopic: true },
  { topic: 'queue-types', section: 'Request/reply', terms: ['request/reply', 'correlation id', 'direct reply-to'], inTopic: true },
  { topic: 'queue-types', section: 'Bounded queues and backpressure', terms: ['backpressure', 'bounded queue', 'bounded queues'], inTopic: true },
  { topic: 'queue-types', section: 'In-memory queues: Redis and BullMQ', terms: ['BullMQ', 'Redis Streams'], exact: true, inTopic: true },
  { topic: 'message-queue', terms: ['message queue', 'message queues', 'visibility timeout', 'dead-letter queue', 'dead-letter queues', 'DLQ'], far: /shared memory/i },
  { topic: 'kafka-reliability', terms: ['exactly-once', 'idempotent producer', 'acks=all', 'in-sync replicas', 'ISR'] },
  { topic: 'kafka-basics', terms: ['consumer group', 'consumer groups', 'Kafka partition', 'Kafka partitions', 'Kafka topic', 'Kafka topics'] },
  { topic: 'kafka-basics', terms: ['Kafka'], exact: true },
  { topic: 'ad-click-aggregator', section: 'How it works underneath', terms: ['watermark', 'watermarks', 'tumbling window', 'tumbling windows', 'lambda architecture'] },
  { topic: 'kafka', terms: ['event streaming', 'event stream', 'change data capture'] },
  { topic: 'load-balancer', terms: ['load balancer', 'load balancers', 'load balancing', 'round robin', 'least connections'] },
  { topic: 'edge-bot-protection', section: 'CSRF: what the attack is', terms: ['CSRF', 'XSRF'], exact: true },
  { topic: 'edge-bot-protection', section: 'CSRF: what the attack is', terms: ['cross-site request forgery'] },
  { topic: 'edge-bot-protection', section: 'Stopping CSRF', terms: ['CSRF token', 'CSRF tokens', 'anti-CSRF token', 'double-submit cookie', 'synchronizer token'] },
  { topic: 'edge-bot-protection', section: 'Bot challenges and the cf_clearance cookie', terms: ['cf_clearance', 'bot challenge', 'bot challenges', 'Bot Fight Mode'] },
  { topic: 'edge-bot-protection', section: 'TLS fingerprinting: how the edge knows Postman isn\'t Chrome', terms: ['TLS fingerprint', 'TLS fingerprinting', 'JA3', 'JA4'], exact: true },
  { topic: 'edge-bot-protection', section: 'Turnstile: a human check for your forms', terms: ['Turnstile', 'Cloudflare Turnstile'], exact: true },
  { topic: 'osi-model', section: 'The seven layers at a glance', terms: ['OSI model', 'OSI', 'seven layers'], exact: true },
  { topic: 'osi-model', section: 'TCP vs UDP', terms: ['TCP vs UDP', 'UDP vs TCP', 'three-way handshake', 'TCP handshake'] },
  { topic: 'osi-model', section: 'TCP vs UDP', terms: ['head-of-line blocking', 'fast retransmit', 'duplicate ACKs'] },
  { topic: 'osi-model', section: 'QUIC and HTTP/3: TCP\'s jobs, rebuilt on UDP', terms: ['QUIC'], exact: true },
  { topic: 'osi-model', section: 'QUIC and HTTP/3: TCP\'s jobs, rebuilt on UDP', terms: ['HTTP/3'] },
  { topic: 'osi-model', section: 'How it works underneath: encapsulation', terms: ['encapsulation', 'MTU', 'maximum transmission unit'] },
  { topic: 'osi-model', section: 'What happens when you type a URL: one request, all the way', terms: ['what happens when you type a URL'] },
  { topic: 'web-attacks', section: 'SQL injection', terms: ['SQL injection', 'SQLi'] },
  { topic: 'web-attacks', section: 'XSS: cross-site scripting', terms: ['XSS'], exact: true },
  { topic: 'web-attacks', section: 'XSS: cross-site scripting', terms: ['cross-site scripting', 'stored XSS', 'reflected XSS', 'DOM-based XSS'] },
  { topic: 'web-attacks', section: 'IDOR and broken access control', terms: ['IDOR'], exact: true },
  { topic: 'web-attacks', section: 'IDOR and broken access control', terms: ['insecure direct object reference', 'broken access control'] },
  { topic: 'web-attacks', section: 'SSRF: server-side request forgery', terms: ['SSRF'], exact: true },
  { topic: 'web-attacks', section: 'SSRF: server-side request forgery', terms: ['server-side request forgery', 'instance metadata service'] },
  { topic: 'web-attacks', section: 'Credential stuffing and brute force', terms: ['credential stuffing', 'brute force', 'brute-force'] },
  { topic: 'web-attacks', section: 'Clickjacking', terms: ['clickjacking', 'frame-ancestors'] },
  { topic: 'web-attacks', section: 'Path traversal', terms: ['path traversal', 'directory traversal'] },
  { topic: 'web-attacks', section: 'Security headers in one place', terms: ['Content-Security-Policy', 'security headers'] },
  { topic: 'web-attacks', section: 'What a web attack is', terms: ['OWASP Top 10', 'OWASP'], exact: true },
  { topic: 'dns', terms: ['recursive resolver', 'DNS resolver', 'DNS resolution', 'DNS TTL', 'authoritative server', 'authoritative name server', 'nameserver', 'name server'] },
  { topic: 'cdn', terms: ['CDN', 'CDNs'], exact: true },
  { topic: 'cdn', terms: ['content delivery network', 'edge cache', 'edge caches'] },
  { topic: 'url-shortener', section: 'URL, URI and URN', terms: ['URI', 'URIs', 'URN', 'URNs'], exact: true, inTopic: true },
  { topic: 'url-shortener', terms: ['base62', 'base 62', 'URL shortener'] },
  { topic: 'twitter-timeline', terms: ['fan-out on write', 'fan-out on read', 'fanout', 'home timeline'] },
  { topic: 'lora-qlora', section: 'How LoRA works underneath', terms: ['LoRA', 'low-rank adaptation', 'LoRA adapter', 'LoRA adapters'], exact: true, inTopic: true },
  { topic: 'lora-qlora', section: 'How QLoRA works underneath', terms: ['QLoRA', 'NF4', 'NormalFloat'], exact: true, inTopic: true },
  { topic: 'dbml', section: 'The syntax, one piece at a time', terms: ['DBML', 'Database Markup Language'], exact: true, inTopic: true },
  { topic: 'dbml', section: 'The tools', terms: ['dbml2sql', 'db2dbml', 'sql2dbml', 'dbdiagram.io'], inTopic: true },
  { topic: 'llm-vs-jev-vs-cdm', section: 'How it works underneath', terms: ['constrained decoding', 'structured outputs', 'structured output', 'JSON mode', 'logit masking'], inTopic: true },
  { topic: 'llm-vs-jev-vs-cdm', section: 'What the three are', terms: ['decision model', 'decision models', 'Jev'], inTopic: true },
  { topic: 's3-file-upload', section: 'How it works underneath', terms: ['presigned URL', 'presigned URLs', 'pre-signed URL', 'pre-signed URLs', 'presigned POST'], inTopic: true },
  { topic: 's3-file-upload', section: 'How it works underneath', terms: ['multipart upload', 'multipart uploads'], inTopic: true },
  { topic: 'web-push', section: 'How it works underneath', terms: ['VAPID', 'VAPID key', 'VAPID keys'], exact: true, inTopic: true },
  { topic: 'web-push', section: 'The web-push library', terms: ['web-push library', 'npx web-push'], inTopic: true },
  { topic: 'web-push', terms: ['Web Push', 'web push', 'push subscription', 'push subscriptions', 'PushManager'] },
  { topic: 'notification-system', terms: ['push notification', 'push notifications'] },
  { topic: 'search-autocomplete', terms: ['autocomplete', 'typeahead', 'trie'] },
  { topic: 'proximity-service', terms: ['geohash', 'geohashes', 'quadtree'] },
  { topic: 'google-maps', section: 'Part 2: Finding the fastest route', terms: ['dijkstra', 'a* search', 'shortest path', 'route planner', 'contraction hierarchies'], inTopic: true },
  { topic: 'google-maps', section: 'Part 1: Drawing the map with tiles', terms: ['map tiles', 'vector tiles', 'vector tile', 'slippy map'], inTopic: true },
  { topic: 'google-maps', terms: ['google maps', 'maps app', 'turn-by-turn'] },
  { topic: 'distributed-tracing', terms: ['distributed tracing', 'traceparent', 'tail sampling', 'head sampling', 'OpenTelemetry', 'Jaeger'] },
  { topic: 'log-aggregation', terms: ['log aggregation', 'centralised logging', 'centralized logging', 'ELK stack', 'log agent'] },
  { topic: 'metrics-monitoring', terms: ['Prometheus', 'time-series database', 'time series database'] },
  { topic: 'web-crawler', terms: ['web crawler', 'simhash'] },
  { topic: 'social-graph', terms: ['breadth-first search', 'bidirectional search'] },
  { topic: 'sales-rank', terms: ['MapReduce'] },
  { topic: 'video-streaming', terms: ['adaptive bitrate', 'HLS'] },
  { topic: 'collaborative-editing', terms: ['operational transformation', 'collaborative editing'] },
  { topic: 'collaborative-editing', terms: ['OT', 'CRDT', 'CRDTs'], exact: true },
  { topic: 'file-sync', terms: ['content-defined chunking', 'delta sync'] },
  { topic: 'websocket-scaling', section: 'Problem 1: a broadcast reaches one server\'s fans', terms: ['Redis adapter', 'pub/sub between servers'], inTopic: true },
  { topic: 'websocket-scaling', section: 'Socket.IO vs plain WebSockets', terms: ['Socket.IO'], exact: true, inTopic: true },
  { topic: 'websocket-scaling', section: 'What each one is', terms: ['long polling', 'long-polling', 'server-sent events'], inTopic: true },
  { topic: 'email-service', terms: ['SMTP', 'MX record', 'MX records', 'SPF', 'DKIM', 'DMARC'], exact: true },
  { topic: 'live-comments', terms: ['live comments', 'live chat', 'live comment'] },
  { topic: 'chat-system', terms: ['WebSocket', 'WebSockets'] },
  { topic: 'uber-surge', terms: ['surge pricing'] },
  { topic: 'stock-exchange', terms: ['order book', 'matching engine', 'price-time priority'] },
  { topic: 'rbac', terms: ['RBAC', 'JWT', 'JWTs'], exact: true },
  { topic: 'rbac', terms: ['role-based access control'] },

  // AI
  { topic: 'rag-pipeline', terms: ['RAG'], exact: true },
  { topic: 'rag-pipeline', terms: ['retrieval-augmented generation'] },
  { topic: 'vector-database', terms: ['vector database', 'vector databases', 'vector search', 'HNSW', 'embeddings', 'embedding'] },
  { topic: 'llm-gateway', terms: ['LLM gateway', 'model gateway'] },
  { topic: 'ai-agent', terms: ['AI agent', 'AI agents'] },
  { topic: 'tool-calling', section: 'Forcing and forbidding tools: tool_choice', terms: ['tool_choice'], exact: true, inTopic: true },
  { topic: 'tool-calling', section: 'Several tools at once: parallel calls', terms: ['parallel tool calls', 'parallel tool calling'], inTopic: true },
  { topic: 'tool-calling', terms: ['tool calling', 'function calling', 'tool call', 'tool calls'] },
  { topic: 'langgraph', section: 'Checkpoints: save every step', terms: ['checkpointer', 'checkpointers', 'PostgresSaver', 'MemorySaver'], inTopic: true },
  { topic: 'langgraph', section: 'Pause for a person: interrupt and resume', terms: ['interrupt()', 'human-in-the-loop'], inTopic: true },
  { topic: 'langgraph', terms: ['LangGraph', 'StateGraph'], exact: true },
  { topic: 'langchain', section: 'Middleware: rules around every step', terms: ['humanInTheLoopMiddleware', 'agent middleware'], inTopic: true },
  { topic: 'llm-guardrails', section: 'Evaluating an agent, and the tools for it: LangSmith vs Langfuse', terms: ['LangSmith', 'Langfuse'], exact: true, inTopic: true },
  { topic: 'langchain', terms: ['LangChain', 'createAgent', 'create_agent'], exact: true },
  { topic: 'llm-inference', section: 'The KV cache', terms: ['KV cache', 'KV caches', 'paged attention', 'PagedAttention'], inTopic: true },
  { topic: 'llm-inference', section: 'Quantization: fewer bits for each weight', terms: ['quantization', 'quantized', 'quantize'], far: /product quantization|IVF|\bPQ\b|vector/i, inTopic: true },
  { topic: 'llm-inference', section: 'What model weights are', terms: ['model weights', 'open-weight model', 'open-weight models', 'open weights', 'open-weight'], inTopic: true },
  { topic: 'llm-inference', section: 'Serving it: batching and vLLM', terms: ['vLLM', 'continuous batching', 'tensor parallelism'], inTopic: true },
  { topic: 'llm-inference', terms: ['LLM inference', 'self-hosted model', 'self-hosted models'] },
  { topic: 'llm-guardrails', section: 'A judge model: the generative reward model', terms: ['generative reward model', 'generative reward models', 'reward model', 'reward models', 'LLM-as-a-judge', 'judge model'], inTopic: true },
  { topic: 'llm-guardrails', section: 'Checking citations with code', terms: ['citation check', 'citation checks', 'citation checker'], inTopic: true },
  { topic: 'llm-guardrails', section: 'Attacks: prompt injection and rephrasing', terms: ['indirect prompt injection', 'indirect injection'], inTopic: true },
  { topic: 'llm-guardrails', section: 'Evals: proving it works', terms: ['eval set', 'eval sets'], inTopic: true },
  { topic: 'llm-guardrails', terms: ['hallucination', 'hallucinations', 'LLM guardrails'] },
  { topic: 'agent-context', section: 'The harness, orchestration and context engineering', terms: ['agent harness', 'agent harnesses', 'context engineering'], inTopic: true },
  { topic: 'agent-context', section: 'The techniques, one by one', terms: ['compaction', 'compacting', 'compacts'], near: /context|agent|summar/i, inTopic: true },
  { topic: 'agent-context', section: 'The techniques, one by one', terms: ['tool-result clearing', 'tool result clearing'], inTopic: true },
  { topic: 'agent-context', section: 'The techniques, one by one', terms: ['sub-agent', 'sub-agents', 'subagent', 'subagents'], inTopic: true },
  { topic: 'agent-context', section: 'What the subject is', terms: ['context window', 'context windows'] },

  // Infra
  { topic: 'docker-vs-vm', section: 'Writing a Dockerfile', terms: ['Dockerfile', 'Dockerfiles'], exact: true },
  { topic: 'docker-vs-vm', section: 'Dockerfile vs docker-compose.yaml', terms: ['Docker Compose', 'docker-compose.yaml', 'compose.yaml', 'Compose file', 'Compose files'], inTopic: true },
  { topic: 'docker-vs-vm', section: 'Container vs virtual machine', terms: ['virtual machine', 'virtual machines', 'hypervisor'] },
  { topic: 'docker-vs-vm', terms: ['Docker'], exact: true },
  { topic: 'aws-vpc', section: 'Security groups and network ACLs', terms: ['security group', 'security groups', 'network ACL', 'network ACLs'] },
  { topic: 'aws-vpc', section: 'Route tables: what makes a subnet public', terms: ['route table', 'route tables'], near: /\b(VPC|subnets?|NAT|internet gateway|CIDR|0\.0\.0\.0)/i, nearTopics: ['aws-basics', 'aws-ecs-fargate', 'aws-ecs-fullstack', 'aws-alb', 'scaling-aws', 'aws-disaster-recovery'] },
  { topic: 'aws-vpc', section: 'Getting out: Internet Gateway, NAT gateway, egress-only', terms: ['NAT gateway', 'NAT gateways', 'internet gateway'] },
  { topic: 'aws-vpc', section: 'VPC endpoints: reaching AWS without the internet', terms: ['VPC endpoint', 'VPC endpoints', 'gateway endpoint'] },
  { topic: 'aws-vpc', section: 'CIDR in five minutes', terms: ['CIDR'], exact: true },
  { topic: 'aws-vpc', terms: ['VPC', 'VPCs'], exact: true },
  { topic: 'aws-vpc', terms: ['private subnet', 'private subnets', 'public subnet', 'public subnets'] },
  { topic: 'aws-iam', section: 'Roles and temporary credentials', terms: ['IAM role', 'IAM roles', 'task role', 'task roles', 'instance profile'] },
  { topic: 'aws-iam', section: 'Least privilege in practice', terms: ['least privilege', 'least-privilege'] },
  { topic: 'aws-iam', terms: ['IAM'], exact: true },
  { topic: 'aws-alb', section: 'Health checks', terms: ['health check', 'health checks'], near: /\b(ALB|target|load balancer)/i, nearTopics: ['aws-alb', 'aws-ecs-fargate', 'aws-ecs-fullstack', 'load-balancer'] },
  { topic: 'aws-alb', terms: ['Application Load Balancer', 'Application Load Balancers', 'target group', 'target groups'] },
  { topic: 'aws-alb', terms: ['ALB', 'ALBs'], exact: true },
  { topic: 'aws-elb-types', section: 'Cross-zone load balancing, worked out', terms: ['cross-zone load balancing', 'cross-zone'] },
  { topic: 'aws-elb-types', section: 'Sticky sessions', terms: ['sticky sessions', 'sticky session', 'session affinity'], near: /\b(ALB|AWSALB|load balancer|target)/i },
  { topic: 'aws-elb-types', section: 'Draining: the deregistration delay', terms: ['deregistration delay', 'connection draining'] },
  { topic: 'aws-elb-types', section: 'NLB: Layer 4', terms: ['Network Load Balancer', 'Network Load Balancers'] },
  { topic: 'aws-elb-types', section: 'NLB: Layer 4', terms: ['NLB', 'NLBs'], exact: true },
  { topic: 'aws-elb-types', section: 'GWLB: Layer 3', terms: ['Gateway Load Balancer', 'Gateway Load Balancers'] },
  { topic: 'aws-elb-types', section: 'GWLB: Layer 3', terms: ['GWLB'], exact: true },
  { topic: 'aws-elb-types', section: 'CLB: the previous generation', terms: ['Classic Load Balancer', 'Classic Load Balancers'] },
  { topic: 'aws-elb-types', section: 'CLB: the previous generation', terms: ['CLB'], exact: true },
  { topic: 'aws-elb-types', terms: ['Elastic Load Balancing'] },
  { topic: 'tcp-tls-termination', section: 'SSL termination: where the lock comes off', terms: ['SSL termination', 'TLS termination', 'terminates TLS', 'terminate TLS', 'TLS passthrough', 'SSL offloading'] },
  { topic: 'tcp-tls-termination', section: 'TLS: the lock on the connection', terms: ['TLS handshake', 'TLS handshakes'] },
  { topic: 'tcp-tls-termination', section: 'Ports: which program gets the connection', terms: ['port 443', 'port 80', 'ephemeral port', 'ephemeral ports', 'well-known ports'] },
  { topic: 'tcp-tls-termination', section: 'SSL termination: where the lock comes off', terms: ['X-Forwarded-For', 'X-Forwarded-Proto'] },
  { topic: 'aws-ecs-fargate', section: 'What a vCPU is', terms: ['vCPU', 'vCPUs', 'CPU units', 'CPU unit'], exact: true, inTopic: true },
  { topic: 'aws-ecs-fargate', section: 'A task definition, line by line', terms: ['task definition', 'task definitions'] },
  { topic: 'aws-ecs-fargate', section: 'What Fargate is', terms: ['Fargate'], exact: true },
  { topic: 'ecs-deploy', section: 'Step 7: Capacity: Fargate, or EC2 with an Auto Scaling group', terms: ['Auto Scaling group', 'Auto Scaling groups', 'capacity provider', 'capacity providers', 'ENI trunking', 'CapacityProviderReservation'], inTopic: true },
  { topic: 'ecs-deploy', section: 'Step 10: One-off tasks', terms: ['one-off task', 'one-off tasks', 'standalone task', 'standalone tasks', 'run-task', 'RunTask', 'EventBridge Scheduler'], inTopic: true },
  { topic: 'ecs-deploy', section: 'Step 9: Scaling has two layers', terms: ['cluster auto scaling', 'managed scaling'], inTopic: true },
  { topic: 'aws-ecs-fargate', terms: ['ECS'], exact: true },
  { topic: 'aws-ecs-fullstack', section: 'Blue/green on ECS, underneath', terms: ['blue/green', 'blue-green'] },
  { topic: 'aws-ecs-fullstack', terms: ['CodeDeploy', 'CodePipeline', 'CodeBuild'], exact: true },
  { topic: 'aws-disaster-recovery', section: 'Setting RTO and RPO', terms: ['RPO', 'RTO'], exact: true },
  { topic: 'aws-disaster-recovery', section: 'The four strategies', terms: ['pilot light', 'warm standby', 'disaster recovery'] },
  { topic: 'aws-basics', section: 'Regions, Availability Zones and edge locations', terms: ['Availability Zone', 'Availability Zones', 'AZs'] },
  { topic: 'aws-basics', section: 'Compute: EC2, containers or Lambda', terms: ['EC2', 'Lambda'], exact: true },
  { topic: 'scaling-aws', terms: ['read replica', 'read replicas', 'Auto Scaling group', 'Auto Scaling groups'] },
  { topic: 'terraform-state', terms: ['remote state', 'state locking', 'state file'] },
  { topic: 'terraform-modules', terms: ['Terraform module', 'Terraform modules'] },
  { topic: 'terraform-basics', terms: ['Terraform'], exact: true },
]

/** The id Read mode gives a section's heading, so a link can land on it. */
export const anchor = (heading: string) => `read-${heading.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`

/** Where a rule's link goes: the section in Read mode, or the topic itself. */
export function hrefOf(rule: LinkRule, read: boolean): string {
  if (rule.section) return withBase(`/topic/${rule.topic}/?read#${anchor(rule.section)}`)
  return withBase(`/topic/${rule.topic}/${read ? '?read' : ''}`)
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// One pattern per rule. A term must stand alone: not inside a longer word, a file name,
// a URL, a hyphenated name (rate-limiter.ts) or a {hash tag}. No lookbehind, which older
// Safari can't parse: the character before is captured instead.
const PATTERNS = LINK_RULES.map((rule) => {
  const terms = [...rule.terms].sort((a, b) => b.length - a.length).map(escape)
  return new RegExp(`(^|[^\\w/@{.-])(${terms.join('|')})(?![\\w/@}-]|\\.\\w)`, rule.exact ? 'g' : 'gi')
})

export interface Linked {
  text: string
  rule?: LinkRule
}

/** What "already linked" is kept by: a topic, or one section of it. */
const keyOf = (rule: LinkRule) => `${rule.topic}#${rule.section ?? ''}`

/**
 * Splits text into plain parts and links. `from` is the topic the text belongs to (it
 * doesn't link to itself, except `inTopic` rules); `here` is the Read-mode section the
 * text is in, never linked to; `used` holds the targets already linked in this section,
 * and is updated, so each target is linked once per section.
 */
export function linkText(text: string, from: string, used: Set<string>, here?: string): Linked[] {
  const found: { start: number; end: number; rule: number }[] = []
  // Words this topic teaches, or already linked here, still count as matches: they stop a
  // shorter term inside them ("Load Balancer" in "Application Load Balancer") from linking.
  PATTERNS.forEach((pattern, i) => {
    const rule = LINK_RULES[i]
    if (rule.near && !rule.nearTopics?.includes(from) && !rule.near.test(text)) return
    if (rule.far?.test(text)) return
    pattern.lastIndex = 0
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
      const start = m.index + m[1].length
      found.push({ start, end: start + m[2].length, rule: i })
      pattern.lastIndex = start + m[2].length
    }
  })
  if (!found.length) return [{ text }]
  // The earliest match first; at the same place the longer one, then the earlier rule.
  found.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start) || a.rule - b.rule)
  const out: Linked[] = []
  let at = 0 // where the next match may start
  let plain = 0 // where the text not yet output starts
  for (const f of found) {
    const rule = LINK_RULES[f.rule]
    if (f.start < at) continue
    const self = rule.topic === from && (!rule.inTopic || rule.section === here)
    if (self || used.has(keyOf(rule))) {
      at = f.end // taken, but not linked
      continue
    }
    if (f.start > plain) out.push({ text: text.slice(plain, f.start) })
    out.push({ text: text.slice(f.start, f.end), rule })
    used.add(keyOf(rule))
    at = plain = f.end
  }
  if (plain < text.length) out.push({ text: text.slice(plain) })
  return out
}

/** Links plain runs of a deep note's rich text; code and existing links stay as they are. */
export function linkRich(rich: Rich[], from: string, used: Set<string>, read: boolean, here?: string): Rich[] {
  const out: Rich[] = []
  for (const run of rich) {
    const [text, marks = '', href] = run
    if (href || marks.includes('c')) {
      out.push(run)
      continue
    }
    for (const part of linkText(text, from, used, here)) {
      out.push(part.rule ? [part.text, marks, hrefOf(part.rule, read)] : marks ? [part.text, marks] : [part.text])
    }
  }
  return out
}

/** A deep note's section with its first mentions linked. Headings, code and images are left alone. */
export function linkBlocks(blocks: Block[], from: string, here?: string, used = new Set<string>()): Block[] {
  const rich = (r: Rich[]) => linkRich(r, from, used, true, here)
  return blocks.map((b): Block => {
    switch (b.t) {
      case 'p':
      case 'quote':
      case 'toggle':
      case 'callout':
        return { ...b, r: rich(b.r), ...(b.c && { c: linkBlocks(b.c, from, here, used) }) }
      case 'ul':
      case 'ol':
      case 'todo':
        return { ...b, items: b.items.map((item) => ({ ...item, r: rich(item.r), ...(item.c && { c: linkBlocks(item.c, from, here, used) }) })) }
      case 'table':
        return { ...b, rows: b.rows.map((row, i) => (b.head && i === 0 ? row : row.map(rich))) }
      default:
        return b
    }
  })
}
