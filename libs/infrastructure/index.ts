export { DATABASE_TX_CLS_KEY, PG_POOL } from './database/database.constant';
export { DatabaseModule } from './database/database.module';
export { DatabaseService } from './database/database.service';
export type { DatabaseSchema, DrizzleClient } from './database/database.service';
export * as databaseSchema from './database/schema';

export {
  DEFAULT_CACHE_JITTER_RATIO,
  DEFAULT_CACHE_TTL_SECONDS,
  REDIS_CLIENT,
} from './cache/cache.constant';
export { CacheModule } from './cache/cache.module';
export { CacheService } from './cache/cache.service';

export {
  AMQP_PING_EXCHANGE,
  DEFAULT_QUEUE_MAX_RETRIES,
  DEFAULT_QUEUE_RETRY_DELAY_MS,
  DEFAULT_QUEUE_TYPE,
  DEFAULT_RECONNECT_JITTER_RATIO,
  INFRA_DLX_EXCHANGE,
  QUEUE_DEATH_REASONS,
  QUEUE_ERROR_CODES,
  QUEUE_HEADERS,
} from './queue/queue.constant';
export { NonRetryableQueueError, QueueInfrastructureError } from './queue/queue.error';
export type {
  NonRetryableQueueErrorOptions,
  QueueErrorCode,
  QueueInfrastructureErrorOptions,
} from './queue/queue.error';
export { QueueModule } from './queue/queue.module';
export { QueueService } from './queue/queue.service';
export type {
  ConsumeQueueOptions,
  ConsumerRegistrationResult,
  ExchangeDefinition,
  ExchangeType,
  PublishMessageOptions,
  QueueBindingDefinition,
  QueueDeathReason,
  QueueMessageMetadata,
  QueueTopologyDefinition,
  QueueType,
} from './queue/queue.type';
export {
  applyHeartbeatToAmqpUrl,
  classifyConsumerError,
  computeReconnectDelayMs,
  extractRabbitmqVhost,
  extractRetryCount,
  isSafeTestVhost,
  parseAndValidateEnvelopeBuffer,
  redactAmqpUrl,
} from './queue/queue.util';
export type { ClassifiedConsumerError, ParsedEnvelopeResult } from './queue/queue.util';
