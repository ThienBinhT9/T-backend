import { URL } from 'node:url';
import { type RabbitmqConfig, rabbitmqConfig } from '@libs/config';
import {
  DatabaseService,
  type DrizzleClient,
  PG_POOL,
  QueueService,
  REDIS_CLIENT,
  extractRabbitmqVhost,
  isSafeTestVhost,
} from '@libs/infrastructure';
import type { Type } from '@nestjs/common';
import { Test, type TestingModule, type TestingModuleBuilder } from '@nestjs/testing';
import * as amqp from 'amqplib';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';

export interface EnsureTestVhostOptions {
  readonly managementPort?: number;
}

export interface CreateTestWorkerOptions {
  readonly enableLogs?: boolean;
  readonly overrideThirdPartyProviders?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}

export interface TestWorkerContext {
  readonly moduleRef: TestingModule;
  readonly db: DrizzleClient;
  readonly pool: Pool;
  readonly redis: Redis;
  readonly queueService: QueueService;
  readonly close: () => Promise<void>;
}

const ensuredVhosts = new Map<string, Promise<void>>();

async function provisionTestVhostInternal(
  amqpUrl: string,
  options?: EnsureTestVhostOptions,
): Promise<void> {
  const vhost = extractRabbitmqVhost(amqpUrl);
  const parsed = new URL(amqpUrl);
  const hostname = parsed.hostname;
  const managementPort =
    options?.managementPort ?? Number(process.env.RABBITMQ_MANAGEMENT_PORT || 15672);
  const username = parsed.username ? decodeURIComponent(parsed.username) : 'guest';
  const password = parsed.password ? decodeURIComponent(parsed.password) : 'guest';

  const authHeader = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
  const encodedVhost = encodeURIComponent(vhost);
  const encodedUser = encodeURIComponent(username);
  const baseApiUrl = `http://${hostname}:${managementPort}/api`;

  try {
    const createVhostRes = await fetch(`${baseApiUrl}/vhosts/${encodedVhost}`, {
      method: 'PUT',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ description: 'Trendify isolated E2E test virtual host' }),
      signal: AbortSignal.timeout(5000),
    });

    if (!createVhostRes.ok) {
      throw new Error(
        `PUT /api/vhosts/${encodedVhost} returned HTTP ${createVhostRes.status} ${createVhostRes.statusText}`,
      );
    }

    const grantPermRes = await fetch(`${baseApiUrl}/permissions/${encodedVhost}/${encodedUser}`, {
      method: 'PUT',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        configure: '.*',
        write: '.*',
        read: '.*',
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!grantPermRes.ok) {
      throw new Error(
        `PUT /api/permissions/${encodedVhost}/${encodedUser} returned HTTP ${grantPermRes.status} ${grantPermRes.statusText}`,
      );
    }
  } catch (managementError) {
    // Fallback cho môi trường CI không mở cổng Management HTTP :15672 nhưng đã cấp sẵn vhost
    try {
      const probeModel = await amqp.connect(amqpUrl, { timeout: 3000 });
      await probeModel.close();
    } catch {
      const reason =
        managementError instanceof Error ? managementError.message : String(managementError);
      throw new Error(
        `Không thể khởi tạo vhost RabbitMQ "${vhost}" qua cổng Management :${managementPort} và kết nối AMQP trực tiếp cũng thất bại: ${reason}`,
        { cause: managementError },
      );
    }
  }
}

/**
 * Khởi tạo lũy đẳng virtual host kiểm thử (VD: `trendify_test`) qua RabbitMQ Management HTTP API `:15672`
 * ngay trên container đang chạy mà không cần xóa Docker volume `rabbitmq_data`.
 */
export async function ensureTestVhost(
  amqpUrl: string,
  options?: EnsureTestVhostOptions,
): Promise<void> {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      `[SafetyLock] ensureTestVhost bị chặn vì NODE_ENV="${String(process.env.NODE_ENV)}" (bắt buộc là "test").`,
    );
  }

  const vhost = extractRabbitmqVhost(amqpUrl);
  if (!isSafeTestVhost(vhost)) {
    throw new Error(
      `[SafetyLock] Từ chối khởi tạo vhost RabbitMQ "${vhost}" vì không kết thúc bằng hậu tố "_test".`,
    );
  }

  const parsed = new URL(amqpUrl);
  const cacheKey = `${parsed.hostname}:${parsed.port || '5672'}/${vhost}`;
  const existing = ensuredVhosts.get(cacheKey);
  if (existing !== undefined) {
    return existing;
  }

  const task = provisionTestVhostInternal(amqpUrl, options).catch((error: unknown) => {
    ensuredVhosts.delete(cacheKey);
    throw error;
  });
  ensuredVhosts.set(cacheKey, task);
  return task;
}

/**
 * Khởi tạo ngữ cảnh Worker không HTTP cho kiểm thử tích hợp / E2E trên môi trường `test`.
 */
export async function createTestWorker(
  rootModule: Type<unknown>,
  options: CreateTestWorkerOptions = {},
): Promise<TestWorkerContext> {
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
  moduleRef.useLogger(options.enableLogs ? ['log', 'warn', 'error'] : ['error']);

  let databaseService: DatabaseService;
  let pool: Pool;
  let redis: Redis;
  let queueService: QueueService;

  try {
    const mqConfig = moduleRef.get<RabbitmqConfig>(rabbitmqConfig.KEY, { strict: false });
    if (mqConfig?.url) {
      await ensureTestVhost(mqConfig.url);
    }

    moduleRef.enableShutdownHooks();
    await moduleRef.init();

    databaseService = moduleRef.get(DatabaseService);
    pool = moduleRef.get<Pool>(PG_POOL);
    redis = moduleRef.get<Redis>(REDIS_CLIENT);
    queueService = moduleRef.get(QueueService);
  } catch (error) {
    await moduleRef.close().catch(() => undefined);
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Không thể khởi tạo Test Worker cho ${rootModule.name} (Hãy đảm bảo Docker Desktop đang chạy qua "yarn docker:up"): ${reason}`,
      { cause: error },
    );
  }

  return {
    moduleRef,
    get db(): DrizzleClient {
      return databaseService.db;
    },
    pool,
    redis,
    queueService,
    close: async (): Promise<void> => {
      await moduleRef.close();
    },
  };
}
