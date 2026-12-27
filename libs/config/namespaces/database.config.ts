import { ConfigType, registerAs } from '@nestjs/config';

export const databaseConfig = registerAs('database', () => ({
  url: process.env.DATABASE_URL ?? '',
  poolMax: Number(process.env.DB_POOL_MAX || 15),
  idleTimeoutMs: Number(process.env.DB_IDLE_TIMEOUT_MS || 30000),
  connectionTimeoutMs: Number(process.env.DB_CONNECTION_TIMEOUT_MS || 5000),
}));

export type DatabaseConfig = ConfigType<typeof databaseConfig>;
