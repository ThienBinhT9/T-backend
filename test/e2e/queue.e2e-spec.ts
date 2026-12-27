import { randomUUID } from 'node:crypto';
import {
  type AppClsStore,
  CLS_KEYS,
  ClsService,
  type DomainErrorDefinition,
  DomainException,
  ERROR_CATEGORIES,
  I18nService,
  type SupportedLocale,
  createAsyncContextEnvelope,
  runWithAsyncContext,
} from '@libs/common';
import { type RabbitmqConfig, rabbitmqConfig } from '@libs/config';
import {
  DatabaseService,
  INFRA_DLX_EXCHANGE,
  NonRetryableQueueError,
  QUEUE_DEATH_REASONS,
  QUEUE_ERROR_CODES,
  QUEUE_HEADERS,
  QueueInfrastructureError,
} from '@libs/infrastructure';
import * as amqp from 'amqplib';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { ClientApiModule } from '../../apps/client-api/src/client-api.module';
import { WorkerModule } from '../../apps/worker/src/worker.module';
import { runConcurrent } from '../helpers/concurrency';
import { type TestAppContext, createTestApp } from '../helpers/create-test-app';
import { type CleanableResources, cleanTestState } from '../helpers/db-cleaner';
import {
  type TestWorkerContext,
  createTestWorker,
  ensureTestVhost,
} from '../helpers/rabbitmq-test';

const ProbeOrderPlacedSchema = z.strictObject({
  orderId: z.uuid(),
  customerName: z.string().trim().min(1),
  amountCents: z.number().int().positive(),
});

const PROBE_ORDER_LOCKED_ERROR = {
  code: 'PROBE_ORDER_LOCKED',
  category: ERROR_CATEGORIES.CONFLICT,
  i18nKey: 'common:errors.CONFLICT',
  fallbackMessage: 'Order is currently locked for settlement',
} as const satisfies DomainErrorDefinition;

interface ConsumedDlqRecord {
  readonly rawBody: string;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly messageId: string | undefined;
  readonly correlationId: string | undefined;
}

async function readDlqMessages(
  amqpUrl: string,
  dlqName: string,
  expectedCount: number,
  timeoutMs = 3000,
): Promise<ConsumedDlqRecord[]> {
  const model = await amqp.connect(amqpUrl);
  const channel = await model.createChannel();
  const collected: ConsumedDlqRecord[] = [];

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Quá thời gian đọc ${expectedCount} message từ "${dlqName}" (mới nhận ${collected.length})`,
          ),
        );
      }, timeoutMs);

      void channel
        .consume(
          dlqName,
          (msg) => {
            if (msg === null) {
              return;
            }
            collected.push({
              rawBody: msg.content.toString('utf8'),
              headers: { ...(msg.properties.headers ?? {}) },
              messageId:
                typeof msg.properties.messageId === 'string' ? msg.properties.messageId : undefined,
              correlationId:
                typeof msg.properties.correlationId === 'string'
                  ? msg.properties.correlationId
                  : undefined,
            });
            channel.ack(msg);

            if (collected.length >= expectedCount) {
              clearTimeout(timer);
              resolve();
            }
          },
          { noAck: false },
        )
        .catch((err: unknown) => {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });

    return collected;
  } finally {
    await channel.close().catch(() => undefined);
    await model.close().catch(() => undefined);
  }
}

async function getBrokerQueueInfo(
  amqpUrl: string,
  queueName: string,
): Promise<{ readonly messageCount: number; readonly consumerCount: number }> {
  const model = await amqp.connect(amqpUrl);
  const channel = await model.createChannel();
  try {
    const info = await channel.checkQueue(queueName);
    return {
      messageCount: info.messageCount,
      consumerCount: info.consumerCount,
    };
  } finally {
    await channel.close().catch(() => undefined);
    await model.close().catch(() => undefined);
  }
}

async function getBrokerQueueMessageCount(amqpUrl: string, queueName: string): Promise<number> {
  const info = await getBrokerQueueInfo(amqpUrl, queueName);
  return info.messageCount;
}

describe('Queue Foundation — Cross-Process Messaging, Adversarial DLQ/Retry, Tx Guard & Shutdown (Behavioral E2E)', () => {
  let clientCtx: TestAppContext;
  let workerCtx: TestWorkerContext;
  let testAmqpUrl: string;

  beforeAll(async () => {
    clientCtx = await createTestApp(ClientApiModule);
    workerCtx = await createTestWorker(WorkerModule);
    testAmqpUrl = workerCtx.moduleRef.get<RabbitmqConfig>(rabbitmqConfig.KEY).url;
  });

  beforeEach(async () => {
    await cleanTestState(workerCtx);
    if (clientCtx.queueService) {
      await clientCtx.queueService.purgeRegisteredQueues();
    }
  });

  afterAll(async () => {
    await Promise.all([clientCtx?.close(), workerCtx?.close()]);
  });

  describe('Nhóm 1 — Giao tiếp Liên Tiến Trình (ClientApiModule Producer -> WorkerModule Consumer), Vhost & Safety Lock', () => {
    it('kích hoạt vhost cô lập "trendify_test" trên cả ClientApiModule lẫn WorkerModule, ping() trả true khi mở và trả false sau khi shutdown()', async () => {
      expect(clientCtx.queueService).toBeDefined();
      expect(clientCtx.queueService!.getConnectedVhost()).toBe('trendify_test');
      expect(workerCtx.queueService.getConnectedVhost()).toBe('trendify_test');

      await expect(clientCtx.queueService!.ping()).resolves.toBe(true);
      await expect(workerCtx.queueService.ping()).resolves.toBe(true);

      const isolatedWorker = await createTestWorker(WorkerModule);
      await expect(isolatedWorker.queueService.ping()).resolves.toBe(true);
      await isolatedWorker.close();
      await expect(isolatedWorker.queueService.ping()).resolves.toBe(false);
    });

    it('bắn message từ ngữ cảnh CLS của ClientApiModule ({ correlationId, locale: "en", messageId }) -> WorkerModule nhận payload chuẩn Zod v4, giữ nguyên CLS & dịch đúng I18nService + chạy Drizzle Tx trên trendify_test', async () => {
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.xproc.${runTag}.events`;
      const queueName = `test.xproc.${runTag}.order-placed`;
      const routingKey = 'order.placed';

      await clientCtx.queueService!.assertExchange({
        name: exchangeName,
        type: 'topic',
      });

      const expectedOrderId = randomUUID();
      const expectedCorrelationId = `corr-client-to-worker-${randomUUID()}`;
      const expectedMessageId = `msg-${randomUUID()}`;

      const clientCls = clientCtx.app.get<ClsService<AppClsStore>>(ClsService);
      const workerCls = workerCtx.moduleRef.get<ClsService<AppClsStore>>(ClsService);
      const workerI18n = workerCtx.moduleRef.get(I18nService);
      const workerDbService = workerCtx.moduleRef.get(DatabaseService);

      let resolveConsumed!: (observed: {
        payload: z.output<typeof ProbeOrderPlacedSchema>;
        clsCorrelationId: string | undefined;
        clsLocale: string;
        translatedUnauthorized: string;
        dbNameInTx: string;
        metadataMessageId: string;
        metadataCorrelationId: string;
        metadataLocale: string;
        metadataExchange: string;
        metadataRoutingKey: string;
        metadataRetryCount: number;
      }) => void;

      const consumedPromise = new Promise<{
        payload: z.output<typeof ProbeOrderPlacedSchema>;
        clsCorrelationId: string | undefined;
        clsLocale: string;
        translatedUnauthorized: string;
        dbNameInTx: string;
        metadataMessageId: string;
        metadataCorrelationId: string;
        metadataLocale: string;
        metadataExchange: string;
        metadataRoutingKey: string;
        metadataRetryCount: number;
      }>((resolve) => {
        resolveConsumed = resolve;
      });

      await workerCtx.queueService.consume({
        queue: queueName,
        schema: ProbeOrderPlacedSchema,
        topology: {
          queue: queueName,
          bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
          maxRetries: 2,
          retryDelayMs: 250,
        },
        handler: async (payload, metadata) => {
          const dbNameInTx = await workerDbService.transaction(async () => {
            const res = await workerDbService.db.execute<{ db_name: string }>(
              sql`SELECT current_database() AS db_name`,
            );
            return res.rows[0]?.db_name ?? '';
          });

          resolveConsumed({
            payload,
            clsCorrelationId: workerCls.get(CLS_KEYS.CORRELATION_ID),
            clsLocale: workerI18n.getLocale(),
            translatedUnauthorized: workerI18n.t('common:errors.UNAUTHORIZED'),
            dbNameInTx,
            metadataMessageId: metadata.messageId,
            metadataCorrelationId: metadata.correlationId,
            metadataLocale: metadata.locale,
            metadataExchange: metadata.exchange,
            metadataRoutingKey: metadata.routingKey,
            metadataRetryCount: metadata.retryCount,
          });
        },
      });

      const httpLikeEnvelope = createAsyncContextEnvelope(
        { source: 'client-api' },
        { correlationId: expectedCorrelationId, locale: 'en' },
      );

      await runWithAsyncContext(clientCls, httpLikeEnvelope, async () => {
        await clientCtx.queueService!.publish(
          exchangeName,
          routingKey,
          {
            orderId: expectedOrderId,
            customerName: '  Alice CrossProcess  ',
            amountCents: 499000,
          },
          {
            messageId: expectedMessageId,
          },
        );
      });

      const observed = await consumedPromise;
      expect(observed.payload).toEqual({
        orderId: expectedOrderId,
        customerName: 'Alice CrossProcess',
        amountCents: 499000,
      });
      expect(observed.clsCorrelationId).toBe(expectedCorrelationId);
      expect(observed.metadataCorrelationId).toBe(expectedCorrelationId);
      expect(observed.metadataMessageId).toBe(expectedMessageId);
      expect(observed.clsLocale).toBe('en');
      expect(observed.metadataLocale).toBe('en');
      expect(observed.metadataExchange).toBe(exchangeName);
      expect(observed.metadataRoutingKey).toBe(routingKey);
      expect(observed.metadataRetryCount).toBe(0);
      expect(observed.translatedUnauthorized).toBe('Authentication is required to continue');
      expect(observed.dbNameInTx).toBe('trendify_test');
    });

    it('Double Safety Lock chặn ĐỎ tức thì trên cleanTestState & ensureTestVhost, kiểm tra INVALID_TOPOLOGY và đối chiếu cấu hình Quorum Queue thật trên Broker', async () => {
      for (const unsafeVhost of ['/', 'trendify_dev', 'test_vhost']) {
        let purgeCalled = false;
        const unsafeResources: CleanableResources = {
          pool: workerCtx.pool,
          redis: workerCtx.redis,
          queueService: {
            getConnectedVhost: () => unsafeVhost,
            purgeRegisteredQueues: async () => {
              purgeCalled = true;
              await Promise.resolve();
            },
          },
        };

        await expect(cleanTestState(unsafeResources)).rejects.toThrow(/\[SafetyLock\]/);
        expect(purgeCalled).toBe(false);
      }

      for (const unsafeUrl of [
        'amqp://trendify:trendify@localhost:5672',
        'amqp://trendify:trendify@localhost:5672/',
        'amqp://trendify:trendify@localhost:5672/%2F',
        'amqp://trendify:trendify@localhost:5672/trendify_dev',
        'amqp://trendify:trendify@localhost:5672/test_vhost',
      ]) {
        await expect(ensureTestVhost(unsafeUrl)).rejects.toThrow(/\[SafetyLock\]/);
      }

      for (const badQueueName of ['', '  spaced  ', 'orders.retry', 'orders.dlq']) {
        await expect(
          workerCtx.queueService.assertQueueTopology({
            queue: badQueueName,
          }),
        ).rejects.toMatchObject({
          name: QueueInfrastructureError.name,
          code: QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        });
      }

      const runTag = randomUUID().slice(0, 8);
      const verifiedQueue = `test.broker-inspect.${runTag}.jobs`;
      await workerCtx.queueService.assertQueueTopology({
        queue: verifiedQueue,
        maxRetries: 2,
        retryDelayMs: 350,
      });

      const authHeader = `Basic ${Buffer.from('trendify:trendify', 'utf8').toString('base64')}`;
      const fetchQueueInfo = async (qName: string) => {
        const res = await fetch(
          `http://localhost:15672/api/queues/${encodeURIComponent('trendify_test')}/${encodeURIComponent(qName)}`,
          {
            headers: { Authorization: authHeader },
          },
        );
        expect(res.status).toBe(200);
        return (await res.json()) as {
          type: string;
          durable: boolean;
          arguments: Record<string, unknown>;
        };
      };

      const mainInfo = await fetchQueueInfo(verifiedQueue);
      expect(mainInfo.type).toBe('quorum');
      expect(mainInfo.durable).toBe(true);
      expect(mainInfo.arguments).toMatchObject({
        'x-queue-type': 'quorum',
        'x-dead-letter-exchange': INFRA_DLX_EXCHANGE,
        'x-dead-letter-routing-key': `${verifiedQueue}.dlq`,
        'x-delivery-limit': 6,
      });

      const retryInfo = await fetchQueueInfo(`${verifiedQueue}.retry`);
      expect(retryInfo.type).toBe('quorum');
      expect(retryInfo.durable).toBe(true);
      expect(retryInfo.arguments).toMatchObject({
        'x-queue-type': 'quorum',
        'x-message-ttl': 350,
        'x-dead-letter-exchange': INFRA_DLX_EXCHANGE,
        'x-dead-letter-routing-key': verifiedQueue,
      });

      const dlqInfo = await fetchQueueInfo(`${verifiedQueue}.dlq`);
      expect(dlqInfo.type).toBe('quorum');
      expect(dlqInfo.durable).toBe(true);
    });
  });

  describe('Nhóm 2 — Poison Message & Sai Lược Đồ Zod v4 (0 Retry -> Thẳng <queue>.dlq)', () => {
    it('chuyển thẳng JSON vỡ, JSON thiếu khóa payload và payload vi phạm z.strictObject sang <queue>.dlq với 0 lần gọi handler và đúng x-death-reason', async () => {
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.poison.${runTag}.events`;
      const queueName = `test.poison.${runTag}.orders`;
      const routingKey = 'order.poison';

      await workerCtx.queueService.assertExchange({
        name: exchangeName,
        type: 'direct',
      });

      let handlerCallCount = 0;
      await workerCtx.queueService.consume({
        queue: queueName,
        schema: ProbeOrderPlacedSchema,
        topology: {
          queue: queueName,
          bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
          maxRetries: 3,
          retryDelayMs: 150,
        },
        handler: async () => {
          await Promise.resolve();
          handlerCallCount += 1;
        },
      });

      const rawConn = await amqp.connect(testAmqpUrl);
      const rawConfirm = await rawConn.createConfirmChannel();

      try {
        // 1. JSON vỡ
        rawConfirm.publish(exchangeName, routingKey, Buffer.from('{broken', 'utf8'), {
          persistent: true,
          messageId: 'poison-1',
        });

        // 2. Thiếu trường payload của AsyncContextEnvelope
        rawConfirm.publish(
          exchangeName,
          routingKey,
          Buffer.from(JSON.stringify({ correlationId: 'corr-no-payload', locale: 'vi' }), 'utf8'),
          {
            persistent: true,
            messageId: 'poison-2',
          },
        );

        // 3. Payload vi phạm z.strictObject (thừa trường nhạy cảm isSuperAdmin & sai UUID)
        rawConfirm.publish(
          exchangeName,
          routingKey,
          Buffer.from(
            JSON.stringify({
              correlationId: 'corr-bad-zod',
              locale: 'en',
              payload: {
                orderId: 'not-a-valid-uuid',
                customerName: 'Attacker',
                amountCents: 1000,
                isSuperAdmin: true,
              },
            }),
            'utf8',
          ),
          {
            persistent: true,
            messageId: 'poison-3',
          },
        );

        await rawConfirm.waitForConfirms();
      } finally {
        await rawConfirm.close().catch(() => undefined);
        await rawConn.close().catch(() => undefined);
      }

      const dlqRecords = await readDlqMessages(testAmqpUrl, `${queueName}.dlq`, 3);
      expect(handlerCallCount).toBe(0);

      const reasonsByMsgId = new Map(
        dlqRecords.map((item) => [item.messageId, item.headers[QUEUE_HEADERS.DEATH_REASON]]),
      );
      expect(reasonsByMsgId.get('poison-1')).toBe(QUEUE_DEATH_REASONS.INVALID_JSON);
      expect(reasonsByMsgId.get('poison-2')).toBe(QUEUE_DEATH_REASONS.INVALID_ENVELOPE);
      expect(reasonsByMsgId.get('poison-3')).toBe(QUEUE_DEATH_REASONS.VALIDATION_FAILED);

      for (const record of dlqRecords) {
        expect(record.headers[QUEUE_HEADERS.RETRY_COUNT]).toBe(0);
        expect(record.headers[QUEUE_HEADERS.ORIGINAL_EXCHANGE]).toBe(exchangeName);
        expect(record.headers[QUEUE_HEADERS.ORIGINAL_ROUTING_KEY]).toBe(routingKey);
      }

      await expect(getBrokerQueueMessageCount(testAmqpUrl, `${queueName}.retry`)).resolves.toBe(0);
    });
  });

  describe('Nhóm 3 — Phân Luồng Lỗi Nghiệp Vụ vs Lỗi Tạm Thời & Chốt Chặn Bảo Vệ (CLS Tx Guard, Fail-Fast)', () => {
    it('DomainException & NonRetryableQueueError thực thi đúng 1 lần (0 retry) rồi bay thẳng vào <queue>.dlq kèm mã lỗi gốc', async () => {
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.perm.${runTag}.events`;
      const queueName = `test.perm.${runTag}.orders`;
      const routingKey = 'order.permanent-fail';

      await clientCtx.queueService!.assertExchange({
        name: exchangeName,
        type: 'direct',
      });

      const domainOrderId = randomUUID();
      const nonRetryableOrderId = randomUUID();
      const attemptsByOrderId = new Map<string, number>();

      await workerCtx.queueService.consume({
        queue: queueName,
        schema: ProbeOrderPlacedSchema,
        topology: {
          queue: queueName,
          bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
          maxRetries: 3,
          retryDelayMs: 120,
        },
        handler: async (payload) => {
          await Promise.resolve();
          attemptsByOrderId.set(payload.orderId, (attemptsByOrderId.get(payload.orderId) ?? 0) + 1);

          if (payload.orderId === domainOrderId) {
            throw new DomainException(PROBE_ORDER_LOCKED_ERROR);
          }

          throw new NonRetryableQueueError('Unsupported legacy payload version', {
            code: 'PROBE_LEGACY_UNSUPPORTED',
          });
        },
      });

      await clientCtx.queueService!.publish(
        exchangeName,
        routingKey,
        {
          orderId: domainOrderId,
          customerName: 'Domain Error Order',
          amountCents: 120000,
        },
        { messageId: 'perm-domain-1' },
      );

      await clientCtx.queueService!.publish(
        exchangeName,
        routingKey,
        {
          orderId: nonRetryableOrderId,
          customerName: 'NonRetryable Error Order',
          amountCents: 130000,
        },
        { messageId: 'perm-nonretry-1' },
      );

      const dlqRecords = await readDlqMessages(testAmqpUrl, `${queueName}.dlq`, 2);
      expect(attemptsByOrderId.get(domainOrderId)).toBe(1);
      expect(attemptsByOrderId.get(nonRetryableOrderId)).toBe(1);

      const domainDlq = dlqRecords.find((item) => item.messageId === 'perm-domain-1');
      expect(domainDlq?.headers[QUEUE_HEADERS.DEATH_REASON]).toBe(
        QUEUE_DEATH_REASONS.DOMAIN_EXCEPTION,
      );
      expect(domainDlq?.headers[QUEUE_HEADERS.ERROR_CODE]).toBe('PROBE_ORDER_LOCKED');
      expect(domainDlq?.headers[QUEUE_HEADERS.RETRY_COUNT]).toBe(0);

      const nonRetryDlq = dlqRecords.find((item) => item.messageId === 'perm-nonretry-1');
      expect(nonRetryDlq?.headers[QUEUE_HEADERS.DEATH_REASON]).toBe(
        QUEUE_DEATH_REASONS.NON_RETRYABLE_ERROR,
      );
      expect(nonRetryDlq?.headers[QUEUE_HEADERS.ERROR_CODE]).toBe('PROBE_LEGACY_UNSUPPORTED');
      expect(nonRetryDlq?.headers[QUEUE_HEADERS.RETRY_COUNT]).toBe(0);
    });

    it('lỗi tạm thời hồi phục sau 1 nhịp Retry qua <queue>.retry (retryDelayMs: 180) với khoảng trễ >= 150ms, retryCount === 1 và <queue>.dlq rỗng', async () => {
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.retry-ok.${runTag}.events`;
      const queueName = `test.retry-ok.${runTag}.orders`;
      const routingKey = 'order.transient-recover';

      await clientCtx.queueService!.assertExchange({
        name: exchangeName,
        type: 'direct',
      });

      const callTimestamps: number[] = [];
      const observedRetryCounts: number[] = [];
      let resolveRecovered!: () => void;
      const recoveredPromise = new Promise<void>((resolve) => {
        resolveRecovered = resolve;
      });

      await workerCtx.queueService.consume({
        queue: queueName,
        schema: ProbeOrderPlacedSchema,
        topology: {
          queue: queueName,
          bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
          maxRetries: 3,
          retryDelayMs: 180,
        },
        handler: async (_payload, metadata) => {
          await Promise.resolve();
          callTimestamps.push(Date.now());
          observedRetryCounts.push(metadata.retryCount);

          if (callTimestamps.length === 1) {
            throw new Error('Temporary PG spike');
          }

          expect(metadata.exchange).toBe(exchangeName);
          expect(metadata.routingKey).toBe(routingKey);
          resolveRecovered();
        },
      });

      await clientCtx.queueService!.publish(exchangeName, routingKey, {
        orderId: randomUUID(),
        customerName: 'Transient Recover User',
        amountCents: 210000,
      });

      await recoveredPromise;

      expect(callTimestamps).toHaveLength(2);
      expect(observedRetryCounts).toEqual([0, 1]);
      const elapsedBetweenAttemptsMs = (callTimestamps[1] ?? 0) - (callTimestamps[0] ?? 0);
      expect(elapsedBetweenAttemptsMs).toBeGreaterThanOrEqual(150);

      await expect(getBrokerQueueMessageCount(testAmqpUrl, `${queueName}.dlq`)).resolves.toBe(0);
    });

    it('lỗi tạm thời vượt trần maxRetries: 2 (retryDelayMs: 120) chạy tổng cộng đúng 3 lần rồi chuyển dứt điểm sang <queue>.dlq với MAX_RETRIES_EXCEEDED', async () => {
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.retry-cap.${runTag}.events`;
      const queueName = `test.retry-cap.${runTag}.orders`;
      const routingKey = 'order.transient-exhausted';

      await clientCtx.queueService!.assertExchange({
        name: exchangeName,
        type: 'direct',
      });

      const observedRetryCounts: number[] = [];

      await workerCtx.queueService.consume({
        queue: queueName,
        schema: ProbeOrderPlacedSchema,
        topology: {
          queue: queueName,
          bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
          maxRetries: 2,
          retryDelayMs: 120,
        },
        handler: async (_payload, metadata) => {
          await Promise.resolve();
          observedRetryCounts.push(metadata.retryCount);
          throw new Error(`Downstream timeout #${metadata.retryCount}`);
        },
      });

      await clientCtx.queueService!.publish(
        exchangeName,
        routingKey,
        {
          orderId: randomUUID(),
          customerName: 'Exhausted Retry User',
          amountCents: 88000,
        },
        { messageId: 'exhausted-msg-1' },
      );

      const dlqRecords = await readDlqMessages(testAmqpUrl, `${queueName}.dlq`, 1, 5000);
      expect(observedRetryCounts).toEqual([0, 1, 2]);
      expect(dlqRecords[0]?.messageId).toBe('exhausted-msg-1');
      expect(dlqRecords[0]?.headers[QUEUE_HEADERS.DEATH_REASON]).toBe(
        QUEUE_DEATH_REASONS.MAX_RETRIES_EXCEEDED,
      );
      expect(dlqRecords[0]?.headers[QUEUE_HEADERS.RETRY_COUNT]).toBe(2);
      expect(dlqRecords[0]?.headers[QUEUE_HEADERS.ORIGINAL_EXCHANGE]).toBe(exchangeName);
      expect(dlqRecords[0]?.headers[QUEUE_HEADERS.ORIGINAL_ROUTING_KEY]).toBe(routingKey);
    });

    it('chốt chặn CLS Transaction Guard ném QUEUE_PUBLISH_IN_TRANSACTION ở cả Outer Transaction lẫn Savepoint cấp 2 (0 message lọt lên RabbitMQ) và Fail-Fast sau khi shutdown', async () => {
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.txguard.${runTag}.events`;
      const queueName = `test.txguard.${runTag}.orders`;
      const routingKey = 'order.tx-guarded';

      await clientCtx.queueService!.assertExchange({
        name: exchangeName,
        type: 'direct',
      });
      await clientCtx.queueService!.assertQueueTopology({
        queue: queueName,
        bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
      });

      const clientDbService = clientCtx.app.get(DatabaseService);

      // 1. Chặn ngay trong Outer Transaction
      await expect(
        clientDbService.transaction(async () => {
          await clientDbService.db.execute(sql`SELECT 1`);
          await clientCtx.queueService!.publish(exchangeName, routingKey, {
            orderId: randomUUID(),
            customerName: 'Dirty Outer Tx',
            amountCents: 50000,
          });
        }),
      ).rejects.toMatchObject({
        name: QueueInfrastructureError.name,
        code: QUEUE_ERROR_CODES.PUBLISH_IN_TRANSACTION,
      });

      // 2. Chặn ngay trong Nested Savepoint cấp 2
      await expect(
        clientDbService.transaction(async () => {
          await clientDbService.db.execute(sql`SELECT 1`);
          await clientDbService.transaction(async () => {
            await clientCtx.queueService!.publish(exchangeName, routingKey, {
              orderId: randomUUID(),
              customerName: 'Dirty Savepoint Tx',
              amountCents: 60000,
            });
          });
        }),
      ).rejects.toMatchObject({
        name: QueueInfrastructureError.name,
        code: QUEUE_ERROR_CODES.PUBLISH_IN_TRANSACTION,
      });

      await expect(getBrokerQueueMessageCount(testAmqpUrl, queueName)).resolves.toBe(0);

      // 3. Fail-Fast 0ms không gom RAM sau khi kết nối đóng
      const isolatedWorker = await createTestWorker(WorkerModule);
      await isolatedWorker.close();

      const startMs = Date.now();
      await expect(
        isolatedWorker.queueService.publish(exchangeName, routingKey, {
          orderId: randomUUID(),
          customerName: 'After Shutdown',
          amountCents: 10000,
        }),
      ).rejects.toMatchObject({
        name: QueueInfrastructureError.name,
        code: QUEUE_ERROR_CODES.SHUTTING_DOWN,
      });
      expect(Date.now() - startMs).toBeLessThan(100);
    });
  });

  describe('Nhóm 4 — Tải Đồng Thời (CLS Isolation), Tự Phục Hồi Channel & Graceful Shutdown 2 Pha', () => {
    it('runConcurrent(20) đan xen locale vi/en vào WorkerModule với prefetch: 5 hoàn tất đủ 20/20 messages, 0 nhiễm chéo correlationId/locale và 0 cảnh báo MaxListenersExceededWarning', async () => {
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.conc.${runTag}.events`;
      const queueName = `test.conc.${runTag}.jobs`;
      const routingKey = 'job.concurrent';

      await clientCtx.queueService!.assertExchange({
        name: exchangeName,
        type: 'direct',
      });

      const workerCls = workerCtx.moduleRef.get<ClsService<AppClsStore>>(ClsService);
      const workerI18n = workerCtx.moduleRef.get(I18nService);
      const clientCls = clientCtx.app.get<ClsService<AppClsStore>>(ClsService);

      interface JobObservation {
        readonly orderId: string;
        readonly observedCorrelationId: string | undefined;
        readonly observedLocale: SupportedLocale;
        readonly translatedUnauthorized: string;
      }

      const observations = new Map<string, JobObservation>();
      let resolveAllConsumed!: () => void;
      const allConsumedPromise = new Promise<void>((resolve) => {
        resolveAllConsumed = resolve;
      });

      await workerCtx.queueService.consume({
        queue: queueName,
        schema: ProbeOrderPlacedSchema,
        prefetch: 5,
        topology: {
          queue: queueName,
          bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
        },
        handler: async (payload) => {
          const jitterDelayMs = 5 + (payload.amountCents % 5) * 5;
          await new Promise((resolve) => setTimeout(resolve, jitterDelayMs));

          observations.set(payload.orderId, {
            orderId: payload.orderId,
            observedCorrelationId: workerCls.get(CLS_KEYS.CORRELATION_ID),
            observedLocale: workerI18n.getLocale(),
            translatedUnauthorized: workerI18n.t('common:errors.UNAUTHORIZED'),
          });

          if (observations.size === 20) {
            resolveAllConsumed();
          }
        },
      });

      const warnings: Error[] = [];
      const onWarning = (warning: Error): void => {
        if (warning.name === 'MaxListenersExceededWarning') {
          warnings.push(warning);
        }
      };
      process.on('warning', onWarning);

      const expectedInputs = Array.from(
        { length: 20 },
        (
          _,
          idx,
        ): {
          readonly idx: number;
          readonly orderId: string;
          readonly correlationId: string;
          readonly locale: SupportedLocale;
        } => ({
          idx,
          orderId: randomUUID(),
          correlationId: `conc-corr-${idx}-${randomUUID().slice(0, 8)}`,
          locale: idx % 2 === 0 ? 'vi' : 'en',
        }),
      );

      try {
        const { fulfilled, rejected } = await runConcurrent(20, async (idx) => {
          const item = expectedInputs[idx];
          const env = createAsyncContextEnvelope(
            { idx },
            { correlationId: item.correlationId, locale: item.locale },
          );
          await runWithAsyncContext(clientCls, env, async () => {
            await clientCtx.queueService!.publish(exchangeName, routingKey, {
              orderId: item.orderId,
              customerName: `Concurrent Buyer ${idx}`,
              amountCents: 1000 + idx,
            });
          });
          return idx;
        });

        expect(rejected).toHaveLength(0);
        expect(fulfilled).toHaveLength(20);

        await allConsumedPromise;
        expect(warnings).toHaveLength(0);
      } finally {
        process.removeListener('warning', onWarning);
      }

      expect(observations.size).toBe(20);
      for (const expected of expectedInputs) {
        const actual = observations.get(expected.orderId);
        expect(actual).toBeDefined();
        expect(actual?.observedCorrelationId).toBe(expected.correlationId);
        expect(actual?.observedLocale).toBe(expected.locale);
        expect(actual?.translatedUnauthorized).toBe(
          expected.locale === 'vi'
            ? 'Vui lòng đăng nhập để tiếp tục'
            : 'Authentication is required to continue',
        );
      }
    });

    it('tự động dựng lại Consumer Channel & gắn lại consumer Singleflight khi channel bị đóng cưỡng bức lúc runtime, tiêu thụ đủ 100% message tiếp theo', async () => {
      const recoveryWorker = await createTestWorker(WorkerModule);
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.recover.${runTag}.events`;
      const queueName = `test.recover.${runTag}.jobs`;
      const routingKey = 'job.channel-recovery';

      try {
        await clientCtx.queueService!.assertExchange({
          name: exchangeName,
          type: 'direct',
        });

        const consumedOrderIds: string[] = [];
        const expectedSet = new Set<string>();
        let resolveBatch!: () => void;
        let batchPromise = new Promise<void>((resolve) => {
          resolveBatch = resolve;
        });

        const registration = await recoveryWorker.queueService.consume({
          queue: queueName,
          schema: ProbeOrderPlacedSchema,
          topology: {
            queue: queueName,
            bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
          },
          handler: async (payload) => {
            await Promise.resolve();
            consumedOrderIds.push(payload.orderId);
            expectedSet.delete(payload.orderId);
            if (expectedSet.size === 0) {
              resolveBatch();
            }
          },
        });

        const firstOrderId = randomUUID();
        expectedSet.add(firstOrderId);
        await clientCtx.queueService!.publish(exchangeName, routingKey, {
          orderId: firstOrderId,
          customerName: 'Before Channel Crash',
          amountCents: 15000,
        });
        await batchPromise;
        // Nhường 1 nhịp I/O để frame Basic.Ack của firstOrderId kịp ghi xong xuống socket trước khi đóng cưỡng bức channel
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(consumedOrderIds).toEqual([firstOrderId]);

        // Đóng cưỡng bức Consumer Channel đang hoạt động dưới lớp kết nối khi tiến trình chưa shutdown
        const internalService = recoveryWorker.queueService as unknown as {
          readonly consumerRegistry: Map<
            string,
            { readonly channel: { close(): Promise<void> } | null }
          >;
        };
        const registeredEntry = internalService.consumerRegistry.get(registration.consumerTag);
        expect(registeredEntry?.channel).not.toBeNull();
        await registeredEntry!.channel!.close();

        // Chuẩn bị chờ thêm 4 message phát sau khi channel bị đóng đột ngột
        const postCrashOrderIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
        for (const id of postCrashOrderIds) {
          expectedSet.add(id);
        }
        batchPromise = new Promise<void>((resolve) => {
          resolveBatch = resolve;
        });

        for (const orderId of postCrashOrderIds) {
          await clientCtx.queueService!.publish(exchangeName, routingKey, {
            orderId,
            customerName: 'After Channel Auto-Recovery',
            amountCents: 25000,
          });
        }

        await batchPromise;
        expect(consumedOrderIds).toEqual([firstOrderId, ...postCrashOrderIds]);
      } finally {
        await recoveryWorker.close();
      }
    });

    it('Graceful Shutdown 2 Pha: chờ handler in-flight kéo dài 180ms truy vấn DB và gửi ACK xong xuôi mới đóng kết nối, 0 message bị kẹt hay redeliver', async () => {
      const drainWorker = await createTestWorker(WorkerModule);
      const drainDbService = drainWorker.moduleRef.get(DatabaseService);
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.drain.${runTag}.events`;
      const queueName = `test.drain.${runTag}.jobs`;
      const routingKey = 'job.graceful-drain';

      await clientCtx.queueService!.assertExchange({
        name: exchangeName,
        type: 'direct',
      });

      let resolveEnteredInFlight!: () => void;
      const enteredInFlightPromise = new Promise<void>((resolve) => {
        resolveEnteredInFlight = resolve;
      });

      let handlerCompletedDbAndFinished = false;
      const inFlightOrderId = randomUUID();

      await drainWorker.queueService.consume({
        queue: queueName,
        schema: ProbeOrderPlacedSchema,
        topology: {
          queue: queueName,
          bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
        },
        handler: async () => {
          resolveEnteredInFlight();
          await new Promise((resolve) => setTimeout(resolve, 180));

          const dbCheck = await drainDbService.db.execute<{ ok: number }>(sql`SELECT 1 AS ok`);
          expect(Number(dbCheck.rows[0]?.ok)).toBe(1);
          handlerCompletedDbAndFinished = true;
        },
      });

      await clientCtx.queueService!.publish(exchangeName, routingKey, {
        orderId: inFlightOrderId,
        customerName: 'In-Flight During SIGTERM',
        amountCents: 99900,
      });

      await enteredInFlightPromise;

      const shutdownStartMs = Date.now();
      await drainWorker.close();
      const shutdownElapsedMs = Date.now() - shutdownStartMs;

      expect(handlerCompletedDbAndFinished).toBe(true);
      expect(shutdownElapsedMs).toBeGreaterThanOrEqual(140);

      // Đối chiếu trực tiếp hàng đợi trên RabbitMQ: 0 message bị kẹt hoặc redeliver lặp lại, .dlq cũng trống 0 message
      await expect(getBrokerQueueMessageCount(testAmqpUrl, queueName)).resolves.toBe(0);
      await expect(getBrokerQueueMessageCount(testAmqpUrl, `${queueName}.dlq`)).resolves.toBe(0);
    });

    it('ConfirmChannel bị Broker đóng đột ngột (404 NOT_FOUND) giữa lúc chờ confirm: reject nhanh QUEUE_NOT_CONNECTED không treo timeout và tự khôi phục Singleflight (Tử huyệt #2)', async () => {
      const confirmRecoveryWorker = await createTestWorker(WorkerModule);
      const runTag = randomUUID().slice(0, 8);
      const missingExchange = `test.non-existent.${runTag}.events`;
      const validExchange = `test.confirm-recovered.${runTag}.events`;
      const validQueue = `test.confirm-recovered.${runTag}.jobs`;

      try {
        const publishStartMs = Date.now();
        await expect(
          confirmRecoveryWorker.queueService.publish(missingExchange, 'order.missing', {
            orderId: randomUUID(),
            customerName: 'Missing Exchange Trigger',
            amountCents: 12000,
          }),
        ).rejects.toMatchObject({
          name: QueueInfrastructureError.name,
          code: QUEUE_ERROR_CODES.NOT_CONNECTED,
        });
        // Reject ngay khi Broker đóng channel (~vài chục ms), không bị treo tới publishTimeoutMs (5000ms)
        expect(Date.now() - publishStartMs).toBeLessThan(1500);

        // Chờ ConfirmChannel tự khôi phục Singleflight
        const waitStart = Date.now();
        while (!(await confirmRecoveryWorker.queueService.ping())) {
          if (Date.now() - waitStart > 3000) {
            throw new Error('ConfirmChannel không tự khôi phục trong 3000ms');
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }

        await confirmRecoveryWorker.queueService.assertExchange({
          name: validExchange,
          type: 'direct',
        });

        const recoveredOrderId = randomUUID();
        let resolveConsumed!: (id: string) => void;
        const consumedPromise = new Promise<string>((resolve) => {
          resolveConsumed = resolve;
        });

        await confirmRecoveryWorker.queueService.consume({
          queue: validQueue,
          schema: ProbeOrderPlacedSchema,
          topology: {
            queue: validQueue,
            bindings: [{ exchange: validExchange, routingKeys: ['order.ok'] }],
          },
          handler: async (payload) => {
            await Promise.resolve();
            resolveConsumed(payload.orderId);
          },
        });

        await confirmRecoveryWorker.queueService.publish(validExchange, 'order.ok', {
          orderId: recoveredOrderId,
          customerName: 'After ConfirmChannel Recovery',
          amountCents: 45000,
        });

        await expect(consumedPromise).resolves.toBe(recoveredOrderId);
      } finally {
        await confirmRecoveryWorker.close();
      }
    });

    it('đứt kết nối TCP connection lúc runtime: ping() trả false & publish() Fail-fast QUEUE_NOT_CONNECTED, tự kết nối lại khôi phục consumer với đúng consumerCount === 1 (0 nhân đôi channel mồ côi — Tử huyệt #2 & #5)', async () => {
      const tcpWorker = await createTestWorker(WorkerModule);
      const runTag = randomUUID().slice(0, 8);
      const exchangeName = `test.tcprecover.${runTag}.events`;
      const queueName = `test.tcprecover.${runTag}.jobs`;
      const routingKey = 'job.tcp-reconnect';

      try {
        await tcpWorker.queueService.assertExchange({
          name: exchangeName,
          type: 'direct',
        });

        const consumedIds: string[] = [];
        const pendingIds = new Set<string>();
        let resolveBatch!: () => void;
        let batchPromise = new Promise<void>((resolve) => {
          resolveBatch = resolve;
        });

        await tcpWorker.queueService.consume({
          queue: queueName,
          schema: ProbeOrderPlacedSchema,
          topology: {
            queue: queueName,
            bindings: [{ exchange: exchangeName, routingKeys: [routingKey] }],
          },
          handler: async (payload) => {
            await Promise.resolve();
            consumedIds.push(payload.orderId);
            pendingIds.delete(payload.orderId);
            if (pendingIds.size === 0) {
              resolveBatch();
            }
          },
        });

        const initialId = randomUUID();
        pendingIds.add(initialId);
        await tcpWorker.queueService.publish(exchangeName, routingKey, {
          orderId: initialId,
          customerName: 'Before TCP Drop',
          amountCents: 30000,
        });
        await batchPromise;
        await new Promise((resolve) => setTimeout(resolve, 25));

        // Đóng cưỡng bức TCP connection dưới lớp QueueService khi tiến trình chưa shutdown
        const internalService = tcpWorker.queueService as unknown as {
          readonly connection: { close(): Promise<void> } | null;
        };
        expect(internalService.connection).not.toBeNull();
        await internalService.connection!.close();

        // Ngay khi đang mất kết nối: ping() trả false và publish() Fail-fast ném QUEUE_NOT_CONNECTED tức thì
        await expect(tcpWorker.queueService.ping()).resolves.toBe(false);
        const failFastStart = Date.now();
        await expect(
          tcpWorker.queueService.publish(exchangeName, routingKey, {
            orderId: randomUUID(),
            customerName: 'While Disconnected',
            amountCents: 10000,
          }),
        ).rejects.toMatchObject({
          name: QueueInfrastructureError.name,
          code: QUEUE_ERROR_CODES.NOT_CONNECTED,
        });
        expect(Date.now() - failFastStart).toBeLessThan(100);

        // Chờ vòng lặp performReconnect() khôi phục kết nối, topology và consumer
        const reconnectWaitStart = Date.now();
        while (!(await tcpWorker.queueService.ping())) {
          if (Date.now() - reconnectWaitStart > 4500) {
            throw new Error('QueueService không tự kết nối lại TCP trong 4500ms');
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        // Chờ thêm một nhịp ngắn để hoàn tất bước bindConsumerOnFreshChannel sau khi mở ConfirmChannel
        const consumerWaitStart = Date.now();
        while ((await getBrokerQueueInfo(testAmqpUrl, queueName)).consumerCount === 0) {
          if (Date.now() - consumerWaitStart > 2000) {
            throw new Error('Consumer không được gắn lại lên queue sau khi reconnect TCP');
          }
          await new Promise((resolve) => setTimeout(resolve, 30));
        }

        // Xác nhận đúng 1 consumer duy nhất trên Broker (0 channel mồ côi bị nhân đôi giữa recoverSingleConsumer và performReconnect)
        const brokerInfo = await getBrokerQueueInfo(testAmqpUrl, queueName);
        expect(brokerInfo.consumerCount).toBe(1);

        const postReconnectIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
        for (const id of postReconnectIds) {
          pendingIds.add(id);
        }
        batchPromise = new Promise<void>((resolve) => {
          resolveBatch = resolve;
        });

        for (const id of postReconnectIds) {
          await tcpWorker.queueService.publish(exchangeName, routingKey, {
            orderId: id,
            customerName: 'After TCP Reconnect',
            amountCents: 55000,
          });
        }

        await batchPromise;
        expect(consumedIds).toEqual([initialId, ...postReconnectIds]);
      } finally {
        await tcpWorker.close();
      }
    });
  });
});
