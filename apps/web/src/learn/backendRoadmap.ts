// "Backend System Design": a 150-item interview checklist in 10 sections, by Shubham
// (codersoni), shared by the owner as a PDF. Only the item names are used here, with
// Structura's own mapping: where each one is taught in Structura or Schemata, and how fully.
// Ticks are kept in progress.roadmap under "be-<section>-<n>", so they sync with the account.

export type Coverage = 'covered' | 'partial' | 'missing'

export interface BackendItem {
  title: string
  /** Structura topics that teach it (ids). */
  topics?: string[]
  /** A Schemata page that teaches it (a path such as /topics/indexing). */
  schemata?: string
  coverage: Coverage
}

export interface BackendSection {
  id: string
  title: string
  items: BackendItem[]
}

const c = (title: string, topics?: string[], schemata?: string): BackendItem => ({ title, topics, schemata, coverage: 'covered' })
const p = (title: string, topics?: string[], schemata?: string): BackendItem => ({ title, topics, schemata, coverage: 'partial' })
const m = (title: string): BackendItem => ({ title, coverage: 'missing' })

export const BACKEND_ROADMAP: BackendSection[] = [
  {
    id: '01',
    title: 'Backend Architecture',
    items: [
      c('Monolithic Architecture', ['monolith-microservices', 'scaling-aws']),
      c('Microservices Architecture', ['monolith-microservices', 'saga-outbox', 'service-discovery']),
      c('Service-Oriented Architecture (SOA)', ['monolith-microservices']),
      c('Event-Driven Architecture', ['kafka-basics', 'event-sourcing-cqrs']),
      c('Layered Architecture', ['clean-architecture']),
      c('Clean Architecture', ['clean-architecture']),
      c('Domain-Driven Design (DDD)', ['clean-architecture']),
      c('Hexagonal Architecture', ['clean-architecture']),
      c('API Gateway Pattern', ['api-gateway']),
      c('Backend for Frontend (BFF)', ['monolith-microservices', 'api-gateway']),
      c('Service Discovery', ['service-discovery']),
      p('Service Mesh', ['service-discovery']),
      p('Multi-Tenant Architecture', ['rbac', 'database-sharding']),
      c('Modular Monolith', ['monolith-microservices']),
      c('Distributed System Fundamentals', ['consistent-hashing', 'leader-election', 'key-value-store']),
    ],
  },
  {
    id: '02',
    title: 'Database Design & Management',
    items: [
      c('SQL vs NoSQL', ['key-value-store'], '/topics/nosql'),
      c('Relational Database Design', ['dbml'], '/topics/modelling'),
      c('Database Normalization', undefined, '/topics/modelling'),
      c('Database Denormalization', undefined, '/topics/modelling'),
      c('Indexing Strategies', ['pagination'], '/topics/indexing'),
      c('Composite Indexes', ['pagination'], '/topics/indexing'),
      c('Database Partitioning', ['database-sharding'], '/topics/scaling'),
      c('Sharding', ['database-sharding'], '/topics/scaling'),
      c('Replication', ['database-replication', 'redis-replication'], '/topics/scaling'),
      c('Master-Slave Architecture', ['database-replication', 'redis-replication'], '/topics/scaling'),
      c('ACID Properties', ['isolation-levels', 'locking'], '/topics/transactions'),
      c('CAP Theorem', ['key-value-store'], '/topics/scaling'),
      c('Database Transactions', ['isolation-levels', 'locking', 'distributed-transactions'], '/topics/transactions'),
      c('Connection Pooling', ['locking'], '/topics/scaling'),
      p('Database Migration Strategies', ['locking', 'dbml']),
    ],
  },
  {
    id: '03',
    title: 'API Design & Communication',
    items: [
      p('REST API Design', ['url-shortener', 'api-gateway']),
      m('GraphQL'),
      m('gRPC'),
      m('SOAP'),
      m('API Versioning'),
      c('API Gateway', ['api-gateway']),
      c('Rate Limiting', ['rate-limiter']),
      c('Pagination Strategies', ['pagination']),
      c('Idempotency', ['payment-idempotency']),
      p('Request Validation', ['tool-calling', 'api-gateway']),
      p('Error Handling & Status Codes', ['retry-backoff', 'api-gateway']),
      c('WebSockets', ['websocket-scaling', 'chat-system']),
      c('Server-Sent Events (SSE)', ['websocket-scaling']),
      c('Long Polling', ['websocket-scaling']),
      m('API Documentation (OpenAPI/Swagger)'),
    ],
  },
  {
    id: '04',
    title: 'Caching Architecture',
    items: [
      c('Caching Fundamentals', ['query-cache', 'distributed-cache']),
      p('Client-Side vs Server-Side Caching', ['cdn']),
      c('In-Memory Caching', ['redis-basics']),
      c('Redis', ['redis-basics', 'redis-persistence', 'redis-replication']),
      p('Memcached', ['distributed-cache']),
      c('Cache-Aside Pattern', ['query-cache', 'distributed-cache']),
      p('Read-Through Cache', ['query-cache']),
      p('Write-Through Cache', ['distributed-cache']),
      m('Write-Behind Cache'),
      c('Cache Invalidation', ['distributed-cache', 'cdn']),
      c('TTL & Eviction Policies', ['redis-basics', 'distributed-cache']),
      c('Distributed Caching', ['distributed-cache']),
      c('CDN Caching', ['cdn']),
      c('Cache Stampede', ['distributed-cache', 'query-cache']),
      p('Cache Consistency', ['distributed-cache']),
    ],
  },
  {
    id: '05',
    title: 'Distributed Systems & Scalability',
    items: [
      c('Horizontal vs Vertical Scaling', ['scaling-aws']),
      c('Load Balancing', ['load-balancer', 'aws-alb', 'global-load-balancing']),
      c('Consistent Hashing', ['consistent-hashing']),
      c('CAP Theorem', ['key-value-store'], '/topics/scaling'),
      p('Eventual Consistency', ['key-value-store', 'event-sourcing-cqrs']),
      p('Strong Consistency', ['service-discovery', 'object-storage']),
      c('Distributed Transactions', ['distributed-transactions']),
      c('Two-Phase Commit (2PC)', ['distributed-transactions']),
      c('Saga Pattern', ['saga-outbox', 'distributed-transactions']),
      c('Leader Election', ['leader-election']),
      c('Distributed Locking', ['locking']),
      p('Fault Tolerance', ['circuit-breaker', 'scaling-aws']),
      c('Circuit Breaker Pattern', ['circuit-breaker']),
      c('Bulkhead Pattern', ['circuit-breaker']),
      c('Retry & Backoff Strategies', ['retry-backoff']),
    ],
  },
  {
    id: '06',
    title: 'Message Queues & Event-Driven Systems',
    items: [
      c('Message Queue Fundamentals', ['message-queue']),
      c('Apache Kafka', ['kafka-basics', 'kafka', 'kafka-reliability']),
      p('RabbitMQ', ['queue-types', 'message-queue']),
      c('AWS SQS', ['queue-types', 'message-queue']),
      c('Publish-Subscribe Pattern', ['queue-types']),
      c('Event Streaming', ['kafka', 'ad-click-aggregator']),
      c('Event Sourcing', ['event-sourcing-cqrs']),
      c('CQRS', ['event-sourcing-cqrs']),
      c('Dead Letter Queues (DLQ)', ['message-queue', 'webhook-delivery']),
      c('Message Ordering', ['message-queue', 'kafka-basics']),
      c('At-Least-Once Delivery', ['message-queue', 'saga-outbox']),
      p('At-Most-Once Delivery', ['message-queue', 'kafka']),
      c('Exactly-Once Processing', ['kafka-reliability']),
      c('Consumer Groups', ['kafka-basics']),
      p('Backpressure Handling', ['message-queue', 'rate-limiter']),
    ],
  },
  {
    id: '07',
    title: 'Authentication & Backend Security',
    items: [
      c('Authentication vs Authorization', ['authentication', 'rbac']),
      c('Session-Based Authentication', ['authentication']),
      c('JWT Authentication', ['authentication']),
      c('OAuth 2.0', ['authentication']),
      c('OpenID Connect', ['authentication']),
      c('Role-Based Access Control (RBAC)', ['rbac']),
      p('Attribute-Based Access Control (ABAC)', ['rbac', 'aws-iam']),
      p('Password Hashing (bcrypt/Argon2)', ['authentication']),
      p('Refresh Token Rotation', ['authentication']),
      p('API Key Management', ['api-gateway', 'llm-gateway']),
      p('Encryption at Rest & In Transit', ['osi-model', 'authentication']),
      c('SQL Injection', ['web-attacks'], '/topics/app-to-database'),
      c('Cross-Site Scripting (XSS)', ['web-attacks', 'authentication']),
      c('CSRF Protection', ['authentication', 'edge-bot-protection']),
      p('Secrets Management', ['aws-ecs-fargate', 'aws-iam']),
    ],
  },
  {
    id: '08',
    title: 'Performance & Reliability',
    items: [
      c('Database Query Optimization', undefined, '/topics/indexing'),
      c('N+1 Query Problem', undefined, '/topics/indexing'),
      c('Connection Pooling', ['locking'], '/topics/scaling'),
      c('Asynchronous Processing', ['message-queue', 'job-scheduler']),
      c('Thread Pools', ['processes-threads', 'circuit-breaker']),
      c('Non-Blocking I/O', ['processes-threads']),
      p('Memory Management', ['processes-threads']),
      m('CPU Profiling'),
      p('Load Testing', ['url-shortener', 'websocket-scaling']),
      m('Stress Testing'),
      c('Rate Limiting & Throttling', ['rate-limiter']),
      p('Graceful Shutdown', ['aws-ecs-fargate', 'aws-alb']),
      c('Health Checks', ['load-balancer', 'aws-alb']),
      c('Fault Isolation', ['circuit-breaker', 'processes-threads']),
      c('Performance Monitoring', ['metrics-monitoring']),
    ],
  },
  {
    id: '09',
    title: 'DevOps, Deployment & Observability',
    items: [
      p('CI/CD Pipelines', ['aws-ecs-fullstack', 'ecs-deploy']),
      c('Docker & Containerization', ['docker-vs-vm']),
      p('Kubernetes', ['docker-vs-vm']),
      c('Container Orchestration', ['aws-ecs-fargate', 'ecs-deploy']),
      p('Blue-Green Deployment', ['aws-alb', 'aws-ecs-fullstack']),
      p('Canary Deployment', ['aws-alb']),
      c('Rolling Deployments', ['aws-ecs-fargate']),
      c('Infrastructure as Code', ['terraform-basics', 'terraform-state', 'terraform-modules']),
      p('Horizontal Pod Autoscaling', ['aws-ecs-fargate']),
      m('Centralized Logging'),
      c('Metrics & Monitoring', ['metrics-monitoring']),
      m('Distributed Tracing'),
      m('OpenTelemetry'),
      p('Alerting & Incident Management', ['metrics-monitoring']),
      c('Disaster Recovery & Backup Strategies', ['aws-disaster-recovery']),
    ],
  },
  {
    id: '10',
    title: 'Real-World Backend System Design',
    items: [
      c('Design URL Shortener (Bitly)', ['url-shortener']),
      c('Design WhatsApp Backend', ['chat-system']),
      p('Design Instagram Backend', ['twitter-timeline', 's3-file-upload']),
      c('Design YouTube Backend', ['video-streaming']),
      p('Design Netflix Backend', ['video-streaming', 'cdn']),
      p('Design Uber Backend', ['proximity-service', 'uber-surge', 'food-delivery']),
      p('Design Amazon E-commerce Backend', ['payment-system', 'sales-rank']),
      c('Design Twitter/X Backend', ['twitter-timeline']),
      c('Design Notification Service', ['notification-system', 'web-push']),
      c('Design Payment System', ['payment-system']),
      c('Design Rate Limiter', ['rate-limiter']),
      c('Design Distributed Job Scheduler', ['job-scheduler']),
      c('Design File Storage System (Google Drive)', ['file-sync', 'object-storage', 's3-file-upload']),
      c('Design Search Engine', ['web-crawler', 'search-engine', 'search-autocomplete']),
      c('Design Real-Time Chat System', ['chat-system', 'websocket-scaling']),
    ],
  },
]

export const backendItemId = (section: BackendSection, index: number) => `be-${section.id}-${String(index + 1).padStart(2, '0')}`

export const BACKEND_TOTAL = BACKEND_ROADMAP.reduce((n, s) => n + s.items.length, 0)
