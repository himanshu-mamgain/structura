import { authentication } from './authentication'
import { adClickAggregator } from './ad-click-aggregator'
import { BASE, withBase } from '../base'
import { objectStorage } from './object-storage'
import { apiGateway } from './api-gateway'
import { agentContext } from './agent-context'
import { aiAgent } from './ai-agent'
import { langchain } from './langchain'
import { langgraph } from './langgraph'
import { toolCalling } from './tool-calling'
import { googleMaps } from './google-maps'
import { pagination } from './pagination'
import { sagaOutbox } from './saga-outbox'
import { changeDataCapture } from './change-data-capture'
import { eventSourcingCqrs } from './event-sourcing-cqrs'
import { webPush } from './web-push'
import { s3FileUpload } from './s3-file-upload'
import { llmVsJevVsCdm } from './llm-vs-jev-vs-cdm'
import { dbml } from './dbml'
import { loraQlora } from './lora-qlora'
import { processesThreads } from './processes-threads'
import { monolithMicroservices } from './monolith-microservices'
import { cleanArchitecture } from './clean-architecture'
import { distributedTransactions } from './distributed-transactions'
import { bloomFilter } from './bloom-filter'
import { topKTrending } from './top-k-trending'
import { logAggregation } from './log-aggregation'
import { flashSale } from './flash-sale'
import { databaseReplication } from './database-replication'
import { distributedCounter } from './distributed-counter'
import { timeSeriesDatabase } from './time-series-database'
import { storageEngines } from './storage-engines'
import { isolationLevels } from './isolation-levels'
import { foodDelivery } from './food-delivery'
import { awsAlb } from './aws-alb'
import { awsElbTypes } from './aws-elb-types'
import { tcpTlsTermination } from './tcp-tls-termination'
import { awsEcsFargate } from './aws-ecs-fargate'
import { awsEcsFullstack } from './aws-ecs-fullstack'
import { ecsDeploy } from './ecs-deploy'
import { awsVpc } from './aws-vpc'
import { cdn } from './cdn'
import { dns } from './dns'
import { edgeBotProtection } from './edge-bot-protection'
import { osiModel } from './osi-model'
import { webAttacks } from './web-attacks'
import { circuitBreaker } from './circuit-breaker'
import { chatSystem } from './chat-system'
import { collaborativeEditing } from './collaborative-editing'
import { consistentHashing } from './consistent-hashing'
import { databaseSharding } from './database-sharding'
import { dockerVsVm } from './docker-vs-vm'
import { globalLoadBalancing } from './global-load-balancing'
import { fileSync } from './file-sync'
import { jobScheduler } from './job-scheduler'
import { webhookDelivery } from './webhook-delivery'
import { distributedTracing } from './distributed-tracing'
import { onlineJudge } from './online-judge'
import { videoConferencing } from './video-conferencing'
import { leaderboard } from './leaderboard'
import { leaderElection } from './leader-election'
import { serviceDiscovery } from './service-discovery'
import { loadBalancer } from './load-balancer'
import { llmGateway } from './llm-gateway'
import { llmGuardrails } from './llm-guardrails'
import { llmInference } from './llm-inference'
import { locking } from './locking'
import { distributedCache } from './distributed-cache'
import { emailService } from './email-service'
import { awsBasics } from './aws-basics'
import { awsDisasterRecovery } from './aws-disaster-recovery'
import { awsIam } from './aws-iam'
import { kafka } from './kafka'
import { kafkaBasics } from './kafka-basics'
import { kafkaReliability } from './kafka-reliability'
import { redisBasics } from './redis-basics'
import { redisPersistence } from './redis-persistence'
import { redisReplication } from './redis-replication'
import { keyValueStore } from './key-value-store'
import { rbacLoad, urlShortenerLoad } from './loadtests'
import { messageQueue } from './message-queue'
import { queueTypes } from './queue-types'
import { metricsMonitoring } from './metrics-monitoring'
import { mint } from './mint'
import { notificationSystem } from './notification-system'
import { pastebin } from './pastebin'
import { paymentIdempotency } from './payment-idempotency'
import { paymentSystem } from './payment-system'
import { proximityService } from './proximity-service'
import { queryCache } from './query-cache'
import { ragPipeline } from './rag-pipeline'
import { rateLimiter } from './rate-limiter'
import { retryBackoff } from './retry-backoff'
import { rbac } from './rbac'
import { salesRank } from './sales-rank'
import { terraformBasics } from './terraform-basics'
import { terraformModules } from './terraform-modules'
import { terraformState } from './terraform-state'
import { scalingAws } from './scaling-aws'
import { searchAutocomplete } from './search-autocomplete'
import { searchEngine } from './search-engine'
import { socialGraph } from './social-graph'
import { stockExchange } from './stock-exchange'
import { ticketBooking } from './ticket-booking'
import { photoSharing } from './photo-sharing'
import { hotelReservation } from './hotel-reservation'
import { distributedFileSystem } from './distributed-file-system'
import { twitterTimeline } from './twitter-timeline'
import type { StaticTopic } from './types'
import { uberSurge } from './uber-surge'
import { uniqueIdGenerator } from './unique-id-generator'
import { gossipProtocol } from './gossip-protocol'
import { featureFlags } from './feature-flags'
import { liveComments } from './live-comments'
import { urlShortener } from './url-shortener'
import { vectorDatabase } from './vector-database'
import { videoStreaming } from './video-streaming'
import autoVideos from './videos.json'
import { webCrawler } from './web-crawler'
import { websocketScaling } from './websocket-scaling'

export type { StaticTopic } from './types'

const BASE_TOPICS: StaticTopic[] = [
  { ...urlShortener, loadTest: urlShortenerLoad },
  { ...rbac, loadTest: rbacLoad },
  uberSurge,
  dockerVsVm,
  twitterTimeline,
  webCrawler,
  kafka,
  paymentIdempotency,
  paymentSystem,
  mint,
  pastebin,
  keyValueStore,
  socialGraph,
  salesRank,
  queryCache,
  scalingAws,
  rateLimiter,
  retryBackoff,
  apiGateway,
  consistentHashing,
  chatSystem,
  websocketScaling,
  cdn,
  dns,
  edgeBotProtection,
  osiModel,
  webAttacks,
  notificationSystem,
  uniqueIdGenerator,
  gossipProtocol,
  featureFlags,
  liveComments,
  leaderboard,
  authentication,
  ticketBooking,
  photoSharing,
  hotelReservation,
  distributedFileSystem,
  stockExchange,
  jobScheduler,
  webhookDelivery,
  distributedTracing,
  onlineJudge,
  videoConferencing,
  searchAutocomplete,
  searchEngine,
  proximityService,
  videoStreaming,
  metricsMonitoring,
  circuitBreaker,
  fileSync,
  collaborativeEditing,
  leaderElection,
  serviceDiscovery,
  messageQueue,
  queueTypes,
  locking,
  distributedCache,
  emailService,
  databaseSharding,
  ragPipeline,
  vectorDatabase,
  llmGateway,
  aiAgent,
  llmInference,
  llmGuardrails,
  agentContext,
  toolCalling,
  pagination,
  sagaOutbox,
  changeDataCapture,
  eventSourcingCqrs,
  webPush,
  s3FileUpload,
  llmVsJevVsCdm,
  dbml,
  loraQlora,
  processesThreads,
  monolithMicroservices,
  cleanArchitecture,
  distributedTransactions,
  googleMaps,
  bloomFilter,
  topKTrending,
  logAggregation,
  flashSale,
  databaseReplication,
  distributedCounter,
  timeSeriesDatabase,
  storageEngines,
  isolationLevels,
  foodDelivery,
  langchain,
  langgraph,
  awsVpc,
  awsAlb,
  awsElbTypes,
  tcpTlsTermination,
  globalLoadBalancing,
  awsEcsFargate,
  awsEcsFullstack,
  ecsDeploy,
  loadBalancer,
  redisBasics,
  redisPersistence,
  redisReplication,
  awsBasics,
  awsIam,
  awsDisasterRecovery,
  kafkaBasics,
  kafkaReliability,
  terraformBasics,
  terraformState,
  terraformModules,
  adClickAggregator,
  objectStorage,
]

/**
 * Hand-written topics: instant and identical every time. Add new ones above.
 * Topics without a hand-made video get the automatic one, when it has been
 * rendered (apps/video/scripts/render-topics.ts writes videos.json).
 */
export const STATIC_TOPICS: StaticTopic[] = BASE_TOPICS.map((t) => {
  const auto = (autoVideos as unknown as Record<string, { video: string; chapters: [number, string][] }>)[t.id]
  const topic = t.video || !auto ? t : { ...t, video: auto.video, chapters: auto.chapters }
  // Served from a sub-folder (GitHub Pages), the files live under the base path.
  // Only in the browser: catalog.json (written in Node) keeps plain paths, and catalog.ts adds the base.
  if (!BASE || typeof window === 'undefined' || (!topic.video && !topic.reels?.length)) return topic
  return { ...topic, video: withBase(topic.video), reels: topic.reels?.map((r) => ({ ...r, video: withBase(r.video) })) }
})
