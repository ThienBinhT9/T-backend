export { AppConfigModule } from './config.module';

export { envSchema, validateEnv } from './config.schema';
export type { EnvVars } from './config.schema';

export { appConfig } from './namespaces/app.config';
export type { AppConfig } from './namespaces/app.config';

export { databaseConfig } from './namespaces/database.config';
export type { DatabaseConfig } from './namespaces/database.config';

export { redisConfig } from './namespaces/redis.config';
export type { RedisConfig } from './namespaces/redis.config';

export { rabbitmqConfig } from './namespaces/rabbitmq.config';
export type { RabbitmqConfig } from './namespaces/rabbitmq.config';
