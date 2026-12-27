import { configureHttpApp } from '@libs/common';
import { type AppConfig, type RabbitmqConfig, appConfig, rabbitmqConfig } from '@libs/config';
import {
  DatabaseService,
  type DrizzleClient,
  PG_POOL,
  QueueService,
  REDIS_CLIENT,
} from '@libs/infrastructure';
import type { Type } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { App } from 'supertest/types';
import { ensureTestVhost } from './rabbitmq-test';

export interface CreateTestAppOptions {
  readonly enableLogs?: boolean;
  readonly corsOrigins?: string[];
  readonly overrideThirdPartyProviders?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}

function resolveSurfaceCorsOrigins(rootModuleName: string, config: AppConfig): string[] {
  if (rootModuleName === 'SellerApiModule') {
    return config.sellerCorsOrigins;
  }

  if (rootModuleName === 'AdminApiModule') {
    return config.adminCorsOrigins;
  }

  return config.clientCorsOrigins;
}

export interface TestAppContext {
  readonly app: NestFastifyApplication;
  readonly httpServer: App;
  readonly db: DrizzleClient;
  readonly pool: Pool;
  readonly redis: Redis;
  readonly queueService?: QueueService;
  readonly close: () => Promise<void>;
}

/**
 * Khởi tạo ứng dụng Fastify hoàn chỉnh cho kiểm thử tích hợp / E2E trên môi trường `test`.
 * Dùng chung `configureHttpApp` với `main.ts` để đảm bảo hành vi HTTP giống Production 100%.
 */
export async function createTestApp(
  rootModule: Type<unknown>,
  options: CreateTestAppOptions = {},
): Promise<TestAppContext> {
  if (process.env.NODE_ENV !== 'test') {
    process.env.NODE_ENV = 'test';
  }

  let moduleBuilder = Test.createTestingModule({
    imports: [rootModule],
  });

  if (options.overrideThirdPartyProviders) {
    moduleBuilder = options.overrideThirdPartyProviders(moduleBuilder);
  }

  const moduleRef = await moduleBuilder.compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter({ trustProxy: true }),
    {
      logger: options.enableLogs ? ['log', 'warn', 'error'] : ['error'],
    },
  );

  const config = app.get<AppConfig>(appConfig.KEY);

  try {
    let mqConfig: RabbitmqConfig | undefined;
    try {
      mqConfig = app.get<RabbitmqConfig>(rabbitmqConfig.KEY, { strict: false });
    } catch {
      mqConfig = undefined;
    }

    if (mqConfig?.url) {
      await ensureTestVhost(mqConfig.url);
    }

    await configureHttpApp(app, {
      isProduction: config.isProduction,
      corsOrigins: options.corsOrigins ?? resolveSurfaceCorsOrigins(rootModule.name, config),
    });

    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  } catch (error) {
    await app.close().catch(() => undefined);
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Không thể khởi tạo Test App cho ${rootModule.name} (Hãy đảm bảo Docker Desktop đang chạy và đã bật container qua "yarn docker:up"): ${reason}`,
      { cause: error },
    );
  }

  const databaseService = app.get(DatabaseService);
  const pool = app.get<Pool>(PG_POOL);
  const redis = app.get<Redis>(REDIS_CLIENT);
  let queueService: QueueService | undefined;
  try {
    queueService = app.get(QueueService, { strict: false });
  } catch {
    queueService = undefined;
  }

  return {
    app,
    httpServer: app.getHttpServer() as unknown as App,
    get db(): DrizzleClient {
      return databaseService.db;
    },
    pool,
    redis,
    queueService,
    close: async (): Promise<void> => {
      await app.close();
    },
  };
}
