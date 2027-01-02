// Structura's four areas. Every topic belongs to one, and Explore, Home, search, the
// roadmap and each topic page are organised by them. A new topic needs a line in
// AREA_OF (scripts/export-catalog.ts refuses to build without one).

export type AreaId = 'development' | 'infra' | 'databases' | 'ai'

export interface Area {
  id: AreaId
  title: string
  /** One line: what's in it. */
  tagline: string
}

/** In the order they're shown. */
export const AREAS: Area[] = [
  { id: 'development', title: 'Development', tagline: 'Designing the apps you build: APIs, feeds, chat, payments and search' },
  { id: 'infra', title: 'Infra', tagline: 'Containers, traffic, messaging, the cloud and infrastructure as code' },
  { id: 'databases', title: 'Databases', tagline: 'Storage, caching, sharding, replication and consistency' },
  { id: 'ai', title: 'AI', tagline: 'LLM apps: retrieval, vector search, gateways and agents' },
]

export const AREA_IDS = AREAS.map((a) => a.id)
export const isArea = (id: string | null | undefined): id is AreaId => Boolean(id && (AREA_IDS as string[]).includes(id))
export const areaById = (id: AreaId): Area => AREAS.find((a) => a.id === id)!

/** Each topic's area, by topic id. */
export const AREA_OF: Record<string, AreaId> = {
  // Development: whole systems and the patterns apps are built from
  'url-shortener': 'development',
  pastebin: 'development',
  rbac: 'development',
  authentication: 'development',
  'rate-limiter': 'development',
  'retry-backoff': 'development',
  'circuit-breaker': 'development',
  'ad-click-aggregator': 'development',
  'api-gateway': 'development',
  'payment-idempotency': 'development',
  'payment-system': 'development',
  'unique-id-generator': 'development',
  leaderboard: 'development',
  'notification-system': 'development',
  'message-queue': 'development',
  'queue-types': 'development',
  'chat-system': 'development',
  'email-service': 'development',
  'ticket-booking': 'development',
  'photo-sharing': 'development',
  'hotel-reservation': 'development',
  'stock-exchange': 'development',
  'job-scheduler': 'development',
  'webhook-delivery': 'development',
  'online-judge': 'development',
  'video-conferencing': 'development',
  'twitter-timeline': 'development',
  'search-autocomplete': 'development',
  'web-crawler': 'development',
  'proximity-service': 'development',
  'video-streaming': 'development',
  'file-sync': 'development',
  'collaborative-editing': 'development',
  'social-graph': 'development',
  'sales-rank': 'development',
  mint: 'development',
  'metrics-monitoring': 'development',
  'distributed-tracing': 'development',
  'uber-surge': 'development',

  'web-attacks': 'development',

  // Infra: where and how it runs
  'docker-vs-vm': 'infra',
  'load-balancer': 'infra',
  cdn: 'infra',
  'edge-bot-protection': 'infra',
  'osi-model': 'infra',
  'kafka-basics': 'infra',
  kafka: 'infra',
  'kafka-reliability': 'infra',
  'aws-basics': 'infra',
  'scaling-aws': 'infra',
  'aws-iam': 'infra',
  'aws-vpc': 'infra',
  'aws-alb': 'infra',
  'aws-elb-types': 'infra',
  'tcp-tls-termination': 'infra',
  'aws-ecs-fargate': 'infra',
  'aws-ecs-fullstack': 'infra',
  'ecs-deploy': 'infra',
  'aws-disaster-recovery': 'infra',
  'terraform-basics': 'infra',
  'terraform-state': 'infra',
  'terraform-modules': 'infra',

  // Databases: keeping data, fast and consistent
  'redis-basics': 'databases',
  'query-cache': 'databases',
  'distributed-cache': 'databases',
  locking: 'databases',
  'redis-persistence': 'databases',
  'redis-replication': 'databases',
  'database-replication': 'databases',
  'consistent-hashing': 'databases',
  'database-sharding': 'databases',
  'key-value-store': 'databases',
  'leader-election': 'databases',
  'gossip-protocol': 'databases',
  'feature-flags': 'development',
  'live-comments': 'development',
  'object-storage': 'databases',
  'distributed-file-system': 'databases',

  // AI: systems built around language models
  'rag-pipeline': 'ai',
  'vector-database': 'ai',
  'llm-gateway': 'ai',
  'llm-inference': 'ai',
  'llm-guardrails': 'ai',
  'agent-context': 'ai',
  'global-load-balancing': 'infra',
  dns: 'infra',
  'service-discovery': 'infra',
  'websocket-scaling': 'development',
  'ai-agent': 'ai',
  'tool-calling': 'ai',
  pagination: 'databases',
  'change-data-capture': 'databases',
  'saga-outbox': 'development',
  'event-sourcing-cqrs': 'development',
  'web-push': 'development',
  's3-file-upload': 'infra',
  'llm-vs-jev-vs-cdm': 'ai',
  dbml: 'databases',
  'lora-qlora': 'ai',
  'processes-threads': 'development',
  'monolith-microservices': 'development',
  'clean-architecture': 'development',
  'distributed-transactions': 'development',
  'google-maps': 'development',
  'bloom-filter': 'databases',
  'top-k-trending': 'development',
  'search-engine': 'development',
  'log-aggregation': 'infra',
  'flash-sale': 'development',
  'distributed-counter': 'development',
  'time-series-database': 'databases',
  'storage-engines': 'databases',
  'isolation-levels': 'databases',
  'food-delivery': 'development',
  langchain: 'ai',
  langgraph: 'ai',
}

/**
 * Library categories (library.json) that belong to an area, so an area's page can show
 * its own reading. General ones (core concepts, fundamentals, broad scalability reading)
 * belong to none and show under All.
 */
export const LIBRARY_AREAS: Record<AreaId, string[]> = {
  development: [
    'primer-solutions',
    'api-web-development',
    'real-world-case-studies',
    'payment-and-fintech',
    'software-architecture',
    'software-development',
    'devtools-productivity',
    'security',
    'how-it-works',
    'technical-interviews',
    'scalability-architecture',
    'scalability-interview',
    'prep-system-design',
    'prep-javascript',
  ],
  infra: ['cloud-distributed-systems', 'devops-cicd', 'aws-sample', 'aws-terraform', 'aws-roadmap', 'scalability-availability', 'scalability-stability'],
  databases: ['database-and-storage', 'caching-performance', 'db-learning', 'scalability-performance'],
  ai: ['ai-machine-learning', 'scalability-intelligence'],
}
