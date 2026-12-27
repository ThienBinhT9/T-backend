import { ConfigType, registerAs } from '@nestjs/config';

export const redisConfig = registerAs('redis', () => ({
  url: process.env.REDIS_URL ?? '',
  keyPrefix: process.env.REDIS_KEY_PREFIX ?? 'trendify:',
  connectTimeoutMs: Number(process.env.REDIS_CONNECT_TIMEOUT_MS || 5000),
}));

export type RedisConfig = ConfigType<typeof redisConfig>;
