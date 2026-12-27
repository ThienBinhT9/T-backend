import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

const nodeEnv = process.env.NODE_ENV ?? 'development';

for (const envFile of [`.env.${nodeEnv}`, '.env']) {
  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
    break;
  }
}

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL không được để trống khi chạy lệnh drizzle-kit');
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './libs/infrastructure/database/schema/index.ts',
  out: './libs/infrastructure/database/migrations',
  casing: 'snake_case',
  dbCredentials: {
    url: databaseUrl,
  },
  verbose: true,
  strict: true,
});
