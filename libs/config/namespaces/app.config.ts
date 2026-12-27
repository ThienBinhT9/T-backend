import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigType, registerAs } from '@nestjs/config';

function parseOrigins(raw?: string): string[] {
  if (!raw) {
    return [];
  }

  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function resolveAppVersion(): string {
  if (process.env.APP_VERSION) {
    return process.env.APP_VERSION;
  }

  if (process.env.npm_package_version) {
    return process.env.npm_package_version;
  }

  try {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const appConfig = registerAs('app', () => {
  const nodeEnv = (process.env.NODE_ENV ?? 'development') as 'development' | 'production' | 'test';

  return {
    nodeEnv,
    appVersion: resolveAppVersion(),
    isDevelopment: nodeEnv === 'development',
    isProduction: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    clientApiPort: Number(process.env.CLIENT_API_PORT ?? 3000),
    adminApiPort: Number(process.env.ADMIN_API_PORT ?? 3001),
    sellerApiPort: Number(process.env.SELLER_API_PORT ?? 3002),
    clientCorsOrigins: parseOrigins(process.env.CLIENT_CORS_ORIGINS ?? 'http://localhost:5173'),
    adminCorsOrigins: parseOrigins(process.env.ADMIN_CORS_ORIGINS ?? 'http://localhost:5174'),
    sellerCorsOrigins: parseOrigins(process.env.SELLER_CORS_ORIGINS ?? 'http://localhost:5175'),
  };
});

export type AppConfig = ConfigType<typeof appConfig>;
