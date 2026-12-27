import { randomUUID } from 'node:crypto';
import {
  type AppClsStore,
  ClsService,
  createAsyncContextEnvelope,
  runWithAsyncContext,
} from '@libs/common';
import { type RabbitmqConfig, rabbitmqConfig } from '@libs/config';
import { Inject, Injectable, Logger } from '@nestjs/common';
import * as amqp from 'amqplib';
import type { Channel, ChannelModel, ConfirmChannel, ConsumeMessage, Options } from 'amqplib';
import type { z } from 'zod';
import { DATABASE_TX_CLS_KEY } from '../database/database.constant';
import {
  AMQP_PING_EXCHANGE,
  DEFAULT_QUEUE_MAX_RETRIES,
  DEFAULT_QUEUE_RETRY_DELAY_MS,
  DEFAULT_QUEUE_TYPE,
  INFRA_DLX_EXCHANGE,
  QUEUE_DEATH_REASONS,
  QUEUE_ERROR_CODES,
  QUEUE_HEADERS,
} from './queue.constant';
import { QueueInfrastructureError } from './queue.error';
import type {
  ConsumeQueueOptions,
  ConsumerRegistrationResult,
  ExchangeDefinition,
  PublishMessageOptions,
  QueueDeathReason,
  QueueMessageMetadata,
  QueueTopologyDefinition,
} from './queue.type';
import {
  applyHeartbeatToAmqpUrl,
  classifyConsumerError,
  computeReconnectDelayMs,
  extractRetryCount,
  isSafeTestVhost,
  parseAndValidateEnvelopeBuffer,
  redactAmqpUrl,
} from './queue.util';

const MAX_DIAGNOSTIC_HEADER_LENGTH = 1024;

function truncateHeaderString(raw: string): string {
  return raw.length <= MAX_DIAGNOSTIC_HEADER_LENGTH
    ? raw
    : `${raw.slice(0, MAX_DIAGNOSTIC_HEADER_LENGTH - 3)}...`;
}

interface NormalizedQueueTopology {
  readonly queue: string;
  readonly queueType: 'quorum' | 'classic';
  readonly bindings: ReadonlyArray<{
    readonly exchange: string;
    readonly routingKeys: readonly string[];
  }>;
  readonly enableDlq: boolean;
  readonly maxRetries: number;
  readonly retryDelayMs: number;
}

interface RegisteredConsumerEntry {
  readonly consumerTag: string;
  readonly queue: string;
  readonly prefetch: number;
  readonly maxRetriesOverride?: number;
  readonly schema: z.ZodType;
  readonly handler: (payload: unknown, metadata: QueueMessageMetadata) => Promise<void>;
  channel: Channel | null;
  cancelled: boolean;
  recoveryPromise: Promise<void> | null;
}

@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name);

  private connection: ChannelModel | null = null;
  private confirmChannel: ConfirmChannel | null = null;
  private connectInFlight: Promise<void> | null = null;
  private confirmRecoveryInFlight: Promise<void> | null = null;
  private shutdownInFlight: Promise<void> | null = null;

  private isShuttingDown = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectInFlight = false;
  private reconnectPromise: Promise<void> | null = null;
  private reconnectAttempt = 0;

  private inFlightHandlers = 0;
  private pendingPublishes = 0;
  private readonly drainWaiters = new Set<() => void>();
  private readonly pendingCloseChannels = new Set<Channel>();

  private readonly exchangeRegistry = new Map<string, ExchangeDefinition>();
  private readonly topologyRegistry = new Map<string, NormalizedQueueTopology>();
  private readonly consumerRegistry = new Map<string, RegisteredConsumerEntry>();

  constructor(
    @Inject(rabbitmqConfig.KEY) private readonly config: RabbitmqConfig,
    private readonly cls: ClsService<AppClsStore>,
  ) {}

  async connect(): Promise<void> {
    if (this.connection !== null && this.confirmChannel !== null && !this.isShuttingDown) {
      return;
    }

    if (this.connectInFlight !== null) {
      return this.connectInFlight;
    }

    this.isShuttingDown = false;
    this.shutdownInFlight = null;

    this.connectInFlight = this.establishConnectionAndChannels().finally(() => {
      this.connectInFlight = null;
    });

    return this.connectInFlight;
  }

  async shutdown(): Promise<void> {
    if (this.shutdownInFlight !== null) {
      return this.shutdownInFlight;
    }

    this.shutdownInFlight = this.performGracefulShutdown();
    return this.shutdownInFlight;
  }

  async assertExchange(definition: ExchangeDefinition): Promise<void> {
    const exchangeName = definition.name.trim();
    if (exchangeName.length === 0 || exchangeName !== definition.name) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        `Tên Exchange không hợp lệ: "${definition.name}"`,
        { metadata: { exchange: definition.name } },
      );
    }

    const model = this.requireActiveConnection();
    const normalized: ExchangeDefinition = {
      name: exchangeName,
      type: definition.type,
      durable: definition.durable ?? true,
    };

    await this.withControlChannel(model, async (channel) => {
      await channel.assertExchange(normalized.name, normalized.type, {
        durable: normalized.durable,
      });
    });

    this.exchangeRegistry.set(normalized.name, normalized);
  }

  async assertQueueTopology(definition: QueueTopologyDefinition): Promise<void> {
    const normalized = this.validateAndNormalizeTopology(definition);
    const model = this.requireActiveConnection();

    await this.withControlChannel(model, async (channel) => {
      await this.declareTopologyOnChannel(channel, normalized);
    });

    this.topologyRegistry.set(normalized.queue, normalized);
  }

  async publish<TPayload>(
    exchange: string,
    routingKey: string,
    payload: TPayload,
    options?: PublishMessageOptions,
  ): Promise<void> {
    if (this.cls.get(DATABASE_TX_CLS_KEY) !== undefined) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.PUBLISH_IN_TRANSACTION,
        'Cấm gọi QueueService.publish() bên trong DatabaseService.transaction() chưa COMMIT (BR-02)',
        { metadata: { exchange, routingKey } },
      );
    }

    if (this.isShuttingDown) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.SHUTTING_DOWN,
        'QueueService đang trong quá trình tắt tiến trình, từ chối nhận lệnh publish mới',
        { metadata: { exchange, routingKey } },
      );
    }

    const channel = this.confirmChannel;
    if (this.connection === null || channel === null) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.NOT_CONNECTED,
        'RabbitMQ hiện không có kết nối sẵn sàng (Fail-fast 0 offline RAM buffer)',
        { metadata: { exchange, routingKey } },
      );
    }

    const envelope = createAsyncContextEnvelope(payload, {
      correlationId: options?.correlationId,
      locale: options?.locale,
    });
    const messageId =
      options?.messageId !== undefined && options.messageId.trim().length > 0
        ? options.messageId.trim()
        : randomUUID();
    const timestamp = Date.now();
    const content = Buffer.from(JSON.stringify(envelope), 'utf8');

    const headers: Record<string, unknown> = {
      ...options?.headers,
      [QUEUE_HEADERS.CORRELATION_ID]: envelope.correlationId,
      [QUEUE_HEADERS.LOCALE]: envelope.locale,
    };

    this.pendingPublishes += 1;
    try {
      await this.publishBufferWithConfirm(channel, exchange, routingKey, content, {
        persistent: true,
        contentType: 'application/json',
        messageId,
        correlationId: envelope.correlationId,
        timestamp,
        headers,
      });
    } finally {
      this.pendingPublishes -= 1;
      this.notifyDrainWaitersIfIdle();
    }
  }

  async consume<TSchema extends z.ZodType>(
    options: ConsumeQueueOptions<TSchema>,
  ): Promise<ConsumerRegistrationResult> {
    const queueName = options.queue.trim();
    if (queueName.length === 0 || queueName !== options.queue) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        `Tên hàng đợi consume không hợp lệ: "${options.queue}"`,
        { metadata: { queue: options.queue } },
      );
    }

    if (options.topology !== undefined && options.topology.queue !== queueName) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        `Tên queue trong consume ("${queueName}") không khớp topology.queue ("${options.topology.queue}")`,
        { metadata: { queue: queueName, topologyQueue: options.topology.queue } },
      );
    }

    const prefetch = options.prefetch ?? this.config.prefetchCount;
    if (!Number.isInteger(prefetch) || prefetch < 1) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        `Giá trị prefetch không hợp lệ: ${String(prefetch)}`,
        { metadata: { queue: queueName, prefetch } },
      );
    }

    if (
      options.maxRetries !== undefined &&
      (!Number.isInteger(options.maxRetries) || options.maxRetries < 0)
    ) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        `Giá trị maxRetries không hợp lệ: ${String(options.maxRetries)}`,
        { metadata: { queue: queueName, maxRetries: options.maxRetries } },
      );
    }

    this.requireActiveConnection();

    if (options.topology !== undefined) {
      await this.assertQueueTopology(options.topology);
    }

    const consumerTag = `ctag-${randomUUID()}`;
    const entry: RegisteredConsumerEntry = {
      consumerTag,
      queue: queueName,
      prefetch,
      maxRetriesOverride: options.maxRetries,
      schema: options.schema,
      handler: options.handler as (
        payload: unknown,
        metadata: QueueMessageMetadata,
      ) => Promise<void>,
      channel: null,
      cancelled: false,
      recoveryPromise: null,
    };

    await this.bindConsumerOnFreshChannel(entry);
    if (this.isShuttingDown) {
      entry.cancelled = true;
      const orphanChannel = entry.channel;
      entry.channel = null;
      await orphanChannel?.close().catch(() => undefined);
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.SHUTTING_DOWN,
        `QueueService đã bước vào pha tắt tiến trình trước khi đăng ký xong consumer "${consumerTag}"`,
        { metadata: { queue: queueName, consumerTag } },
      );
    }

    this.consumerRegistry.set(consumerTag, entry);

    return {
      consumerTag,
      queue: queueName,
    };
  }

  async ping(): Promise<boolean> {
    if (this.isShuttingDown || this.connection === null || this.confirmChannel === null) {
      return false;
    }

    const activeConfirmChannel = this.confirmChannel;
    const timeoutMs = Math.min(this.config.connectTimeoutMs, 2000);
    let timeoutHandle: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        activeConfirmChannel.checkExchange(AMQP_PING_EXCHANGE),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(new Error(`RabbitMQ ping timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
      return !this.isShuttingDown && this.connection !== null && this.confirmChannel !== null;
    } catch {
      return false;
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  getConnectedVhost(): string {
    return this.config.vhost;
  }

  async purgeRegisteredQueues(): Promise<void> {
    if (process.env.NODE_ENV !== 'test') {
      throw new Error(
        `[SafetyLock] purgeRegisteredQueues bị chặn vì NODE_ENV="${String(process.env.NODE_ENV)}" (bắt buộc là "test").`,
      );
    }

    if (!isSafeTestVhost(this.config.vhost)) {
      throw new Error(
        `[SafetyLock] Từ chối purge RabbitMQ vì vhost hiện tại là "${this.config.vhost}" (bắt buộc kết thúc bằng "_test").`,
      );
    }

    if (this.isShuttingDown || this.connection === null || this.topologyRegistry.size === 0) {
      return;
    }

    const model = this.connection;
    await this.withControlChannel(model, async (channel) => {
      for (const topology of this.topologyRegistry.values()) {
        await channel.purgeQueue(topology.queue);

        if (topology.enableDlq && topology.maxRetries > 0) {
          await channel.purgeQueue(`${topology.queue}.retry`);
        }

        if (topology.enableDlq) {
          await channel.purgeQueue(`${topology.queue}.dlq`);
        }
      }
    });
  }

  private requireActiveConnection(): ChannelModel {
    if (this.isShuttingDown) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.SHUTTING_DOWN,
        'QueueService đang trong quá trình tắt tiến trình',
      );
    }

    if (this.connection === null) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.NOT_CONNECTED,
        'RabbitMQ chưa được kết nối hoặc đang mất kết nối',
      );
    }

    return this.connection;
  }

  private validateAndNormalizeTopology(
    definition: QueueTopologyDefinition,
  ): NormalizedQueueTopology {
    const queueName = definition.queue.trim();
    if (
      queueName.length === 0 ||
      queueName !== definition.queue ||
      queueName.endsWith('.retry') ||
      queueName.endsWith('.dlq')
    ) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        `Tên hàng đợi không hợp lệ hoặc trùng hậu tố hệ thống (.retry / .dlq): "${definition.queue}"`,
        { metadata: { queue: definition.queue } },
      );
    }

    const maxRetries = definition.maxRetries ?? DEFAULT_QUEUE_MAX_RETRIES;
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        `maxRetries phải là số nguyên >= 0 (nhận: ${String(maxRetries)})`,
        { metadata: { queue: queueName, maxRetries } },
      );
    }

    const retryDelayMs = definition.retryDelayMs ?? DEFAULT_QUEUE_RETRY_DELAY_MS;
    if (!Number.isInteger(retryDelayMs) || retryDelayMs <= 0) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
        `retryDelayMs phải là số nguyên > 0 (nhận: ${String(retryDelayMs)})`,
        { metadata: { queue: queueName, retryDelayMs } },
      );
    }

    const bindings = (definition.bindings ?? []).map((binding) => {
      const exchange = binding.exchange.trim();
      if (exchange.length === 0 || binding.routingKeys.length === 0) {
        throw new QueueInfrastructureError(
          QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
          `Cấu hình binding không hợp lệ cho hàng đợi "${queueName}"`,
          { metadata: { queue: queueName, exchange: binding.exchange } },
        );
      }

      const routingKeys = binding.routingKeys.map((rk) => {
        if (rk.trim().length === 0 && rk.length > 0) {
          throw new QueueInfrastructureError(
            QUEUE_ERROR_CODES.INVALID_TOPOLOGY,
            `Routing key toàn khoảng trắng không hợp lệ cho hàng đợi "${queueName}"`,
            { metadata: { queue: queueName, exchange } },
          );
        }
        return rk;
      });

      return { exchange, routingKeys };
    });

    return {
      queue: queueName,
      queueType: definition.queueType ?? DEFAULT_QUEUE_TYPE,
      bindings,
      enableDlq: definition.enableDlq ?? true,
      maxRetries,
      retryDelayMs,
    };
  }

  private async declareTopologyOnChannel(
    channel: Channel,
    topology: NormalizedQueueTopology,
  ): Promise<void> {
    if (!topology.enableDlq) {
      await channel.assertQueue(topology.queue, {
        durable: true,
        arguments: {
          'x-queue-type': topology.queueType,
        },
      });

      for (const binding of topology.bindings) {
        for (const routingKey of binding.routingKeys) {
          await channel.bindQueue(topology.queue, binding.exchange, routingKey);
        }
      }
      return;
    }

    const dlqName = `${topology.queue}.dlq`;
    const retryQueueName = `${topology.queue}.retry`;

    await channel.assertExchange(INFRA_DLX_EXCHANGE, 'direct', { durable: true });

    await channel.assertQueue(dlqName, {
      durable: true,
      arguments: {
        'x-queue-type': topology.queueType,
      },
    });
    await channel.bindQueue(dlqName, INFRA_DLX_EXCHANGE, dlqName);

    const mainArguments: Record<string, unknown> = {
      'x-queue-type': topology.queueType,
      'x-dead-letter-exchange': INFRA_DLX_EXCHANGE,
      'x-dead-letter-routing-key': dlqName,
    };
    if (topology.queueType === 'quorum') {
      mainArguments['x-delivery-limit'] = Math.max(topology.maxRetries * 2 + 2, 5);
    }

    await channel.assertQueue(topology.queue, {
      durable: true,
      arguments: mainArguments,
    });
    await channel.bindQueue(topology.queue, INFRA_DLX_EXCHANGE, topology.queue);

    for (const binding of topology.bindings) {
      for (const routingKey of binding.routingKeys) {
        await channel.bindQueue(topology.queue, binding.exchange, routingKey);
      }
    }

    if (topology.maxRetries > 0) {
      await channel.assertQueue(retryQueueName, {
        durable: true,
        arguments: {
          'x-queue-type': topology.queueType,
          'x-message-ttl': topology.retryDelayMs,
          'x-dead-letter-exchange': INFRA_DLX_EXCHANGE,
          'x-dead-letter-routing-key': topology.queue,
        },
      });
      await channel.bindQueue(retryQueueName, INFRA_DLX_EXCHANGE, retryQueueName);
    }
  }

  private async withControlChannel<TResult>(
    model: ChannelModel,
    work: (channel: Channel) => Promise<TResult>,
  ): Promise<TResult> {
    const controlChannel = await model.createChannel();
    controlChannel.on('error', () => undefined);

    try {
      return await work(controlChannel);
    } finally {
      await controlChannel.close().catch(() => undefined);
    }
  }

  private async establishConnectionAndChannels(): Promise<void> {
    const redactedUrl = redactAmqpUrl(this.config.url);
    const connectUrl = applyHeartbeatToAmqpUrl(this.config.url, this.config.heartbeatSeconds);
    let timeoutHandle: NodeJS.Timeout | undefined;
    let timedOut = false;

    const rawConnectPromise = amqp.connect(connectUrl, {
      timeout: this.config.connectTimeoutMs,
    });

    rawConnectPromise.then(
      (lateModel) => {
        if (timedOut || this.isShuttingDown) {
          void lateModel.close().catch(() => undefined);
        }
      },
      () => undefined,
    );

    let model: ChannelModel;
    try {
      model = await Promise.race([
        rawConnectPromise,
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            reject(
              new QueueInfrastructureError(
                QUEUE_ERROR_CODES.NOT_CONNECTED,
                `Quá thời gian kết nối tới RabbitMQ (${this.config.connectTimeoutMs}ms) tại ${redactedUrl}`,
              ),
            );
          }, this.config.connectTimeoutMs);
        }),
      ]);
    } catch (error) {
      if (error instanceof QueueInfrastructureError) {
        throw error;
      }
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.NOT_CONNECTED,
        `Không thể kết nối tới RabbitMQ tại ${redactedUrl}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }

    if (this.isShuttingDown) {
      await model.close().catch(() => undefined);
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.SHUTTING_DOWN,
        'QueueService đã bước vào pha tắt tiến trình trong lúc đang mở kết nối RabbitMQ',
      );
    }

    this.attachConnectionListeners(model, redactedUrl);
    this.connection = model;

    try {
      await this.openAndAttachConfirmChannel(model);
    } catch (error) {
      this.connection = null;
      await model.close().catch(() => undefined);
      throw error;
    }
  }

  private attachConnectionListeners(model: ChannelModel, redactedUrl: string): void {
    model.on('error', (error) => {
      if (!this.isShuttingDown) {
        this.logger.error(`RabbitMQ connection error (${redactedUrl}): ${error.message}`);
      }
    });

    model.on('blocked', (reason) => {
      this.logger.warn(`RabbitMQ connection blocked (${redactedUrl}): ${reason}`);
    });

    model.on('unblocked', () => {
      this.logger.log(`RabbitMQ connection unblocked (${redactedUrl})`);
    });

    model.on('close', (error) => {
      if (this.connection !== model) {
        return;
      }

      this.connection = null;
      this.confirmChannel = null;
      for (const entry of this.consumerRegistry.values()) {
        entry.channel = null;
      }

      if (!this.isShuttingDown) {
        this.logger.warn(
          `RabbitMQ connection closed unexpectedly (${redactedUrl})${error ? `: ${error.message}` : ''}. Scheduling reconnect...`,
        );
        this.scheduleReconnect();
      }
    });
  }

  private async openAndAttachConfirmChannel(model: ChannelModel): Promise<void> {
    const channel = await model.createConfirmChannel();
    if (this.isShuttingDown || this.connection !== model) {
      await channel.close().catch(() => undefined);
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.SHUTTING_DOWN,
        'QueueService đã ngừng hoạt động hoặc đổi kết nối trước khi mở xong ConfirmChannel',
      );
    }

    channel.setMaxListeners(0);

    channel.on('error', (error) => {
      if (!this.isShuttingDown) {
        this.logger.error(`RabbitMQ ConfirmChannel error: ${error.message}`);
      }
    });

    channel.on('close', () => {
      if (this.confirmChannel === channel) {
        this.confirmChannel = null;
      }

      if (!this.isShuttingDown && this.connection === model) {
        void this.recoverConfirmChannel(model);
      }
    });

    this.confirmChannel = channel;
  }

  private async recoverConfirmChannel(model: ChannelModel): Promise<void> {
    if (this.confirmRecoveryInFlight !== null) {
      return this.confirmRecoveryInFlight;
    }

    this.confirmRecoveryInFlight = (async () => {
      let attempt = 0;
      while (!this.isShuttingDown && this.connection === model && this.confirmChannel === null) {
        try {
          await this.openAndAttachConfirmChannel(model);
          return;
        } catch (error) {
          if (this.isShuttingDown || this.connection !== model) {
            return;
          }
          const delayMs = computeReconnectDelayMs(
            attempt,
            this.config.reconnectInitialDelayMs,
            this.config.reconnectMaxDelayMs,
          );
          attempt += 1;
          this.logger.warn(
            `Khôi phục ConfirmChannel thất bại (${error instanceof Error ? error.message : String(error)}), thử lại sau ${delayMs}ms`,
          );
          await this.sleepInterruptible(delayMs);
        }
      }
    })().finally(() => {
      this.confirmRecoveryInFlight = null;
    });

    return this.confirmRecoveryInFlight;
  }

  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.reconnectTimer !== null || this.reconnectInFlight) {
      return;
    }

    const delayMs = computeReconnectDelayMs(
      this.reconnectAttempt,
      this.config.reconnectInitialDelayMs,
      this.config.reconnectMaxDelayMs,
    );
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.performReconnect();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async performReconnect(): Promise<void> {
    if (this.isShuttingDown || this.reconnectInFlight) {
      return this.reconnectPromise ?? Promise.resolve();
    }

    this.reconnectInFlight = true;
    this.reconnectPromise = (async () => {
      try {
        await this.establishConnectionAndChannels();
        const model = this.requireActiveConnection();

        await this.withControlChannel(model, async (controlChannel) => {
          for (const exchangeDef of this.exchangeRegistry.values()) {
            await controlChannel.assertExchange(exchangeDef.name, exchangeDef.type, {
              durable: exchangeDef.durable ?? true,
            });
          }

          for (const topology of this.topologyRegistry.values()) {
            await this.declareTopologyOnChannel(controlChannel, topology);
          }
        });

        for (const entry of this.consumerRegistry.values()) {
          if (!entry.cancelled && !this.isShuttingDown && entry.channel === null) {
            await this.bindConsumerOnFreshChannel(entry, model);
          }
        }

        this.reconnectAttempt = 0;
        this.logger.log(
          `RabbitMQ reconnected and restored ${this.topologyRegistry.size} queue topologies & ${this.consumerRegistry.size} consumers`,
        );
      } catch (error) {
        if (!this.isShuttingDown) {
          this.logger.error(
            `RabbitMQ reconnect attempt failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      } finally {
        this.reconnectInFlight = false;
        this.reconnectPromise = null;
        if (!this.isShuttingDown && this.connection === null) {
          this.scheduleReconnect();
        }
      }
    })();

    return this.reconnectPromise;
  }

  private async bindConsumerOnFreshChannel(
    entry: RegisteredConsumerEntry,
    expectedModel?: ChannelModel,
  ): Promise<void> {
    const model = this.requireActiveConnection();
    if (expectedModel !== undefined && model !== expectedModel) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.NOT_CONNECTED,
        `Kết nối RabbitMQ đã thay đổi trong lúc phục hồi consumer "${entry.consumerTag}"`,
        { metadata: { queue: entry.queue, consumerTag: entry.consumerTag } },
      );
    }

    if (entry.cancelled) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.SHUTTING_DOWN,
        `Consumer "${entry.consumerTag}" đã bị hủy trước khi mở channel`,
        { metadata: { queue: entry.queue, consumerTag: entry.consumerTag } },
      );
    }

    const channel = await model.createChannel();
    if (this.isShuttingDown || entry.cancelled || this.connection !== model) {
      await channel.close().catch(() => undefined);
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.SHUTTING_DOWN,
        `Consumer "${entry.consumerTag}" ngừng khởi tạo do tiến trình đang tắt hoặc kết nối đã đổi`,
        { metadata: { queue: entry.queue, consumerTag: entry.consumerTag } },
      );
    }

    channel.on('error', (error) => {
      if (!this.isShuttingDown && !entry.cancelled) {
        this.logger.error(
          `Consumer channel error (queue="${entry.queue}", consumerTag="${entry.consumerTag}"): ${error.message}`,
        );
      }
    });

    channel.on('close', () => {
      if (entry.channel === channel) {
        entry.channel = null;
      }

      if (
        !this.isShuttingDown &&
        !entry.cancelled &&
        this.connection === model &&
        !this.reconnectInFlight
      ) {
        void this.recoverSingleConsumer(entry, model);
      }
    });

    let deferredToPhaseTwoClose = false;
    try {
      await channel.prefetch(entry.prefetch);
      if (this.isShuttingDown || entry.cancelled || this.connection !== model) {
        throw new QueueInfrastructureError(
          QUEUE_ERROR_CODES.SHUTTING_DOWN,
          `Consumer "${entry.consumerTag}" hủy đăng ký consume do tiến trình đang tắt`,
          { metadata: { queue: entry.queue, consumerTag: entry.consumerTag } },
        );
      }

      await channel.consume(
        entry.queue,
        (msg) => {
          if (msg === null) {
            if (!this.isShuttingDown && !entry.cancelled) {
              this.logger.warn(
                `Broker cancelled consumer "${entry.consumerTag}" on queue "${entry.queue}", recovering channel...`,
              );
              if (entry.channel === channel) {
                entry.channel = null;
              }
              void channel.close().catch(() => undefined);
              if (this.connection === model && !this.reconnectInFlight) {
                void this.recoverSingleConsumer(entry, model);
              }
            }
            return;
          }

          void this.handleIncomingMessage(channel, entry, msg);
        },
        {
          noAck: false,
          consumerTag: entry.consumerTag,
        },
      );

      if (this.isShuttingDown || entry.cancelled || this.connection !== model) {
        await channel.cancel(entry.consumerTag).catch(() => undefined);
        if (this.isShuttingDown && this.inFlightHandlers > 0) {
          deferredToPhaseTwoClose = true;
          this.pendingCloseChannels.add(channel);
        }
        throw new QueueInfrastructureError(
          QUEUE_ERROR_CODES.SHUTTING_DOWN,
          `Consumer "${entry.consumerTag}" bị thu hồi ngay sau khi đăng ký vì tiến trình đang tắt`,
          { metadata: { queue: entry.queue, consumerTag: entry.consumerTag } },
        );
      }

      const previousChannel = entry.channel;
      entry.channel = channel;
      if (previousChannel !== null && previousChannel !== channel) {
        void previousChannel.close().catch(() => undefined);
      }
    } catch (error) {
      if (!deferredToPhaseTwoClose) {
        await channel.close().catch(() => undefined);
      }
      throw error;
    }
  }

  private async recoverSingleConsumer(
    entry: RegisteredConsumerEntry,
    model: ChannelModel,
  ): Promise<void> {
    if (entry.recoveryPromise !== null) {
      return entry.recoveryPromise;
    }

    entry.recoveryPromise = (async () => {
      let attempt = 0;
      while (
        !this.isShuttingDown &&
        !entry.cancelled &&
        this.connection === model &&
        !this.reconnectInFlight &&
        entry.channel === null
      ) {
        try {
          await this.bindConsumerOnFreshChannel(entry, model);
          this.logger.log(
            `Consumer channel auto-recovered (queue="${entry.queue}", consumerTag="${entry.consumerTag}")`,
          );
          return;
        } catch (error) {
          if (
            this.isShuttingDown ||
            entry.cancelled ||
            this.connection !== model ||
            this.reconnectInFlight
          ) {
            return;
          }
          const delayMs = computeReconnectDelayMs(
            attempt,
            Math.min(this.config.reconnectInitialDelayMs, 200),
            this.config.reconnectMaxDelayMs,
          );
          attempt += 1;
          this.logger.warn(
            `Auto-recovery consumer "${entry.consumerTag}" trên "${entry.queue}" thất bại (${error instanceof Error ? error.message : String(error)}), thử lại sau ${delayMs}ms`,
          );
          await this.sleepInterruptible(delayMs);
        }
      }
    })().finally(() => {
      entry.recoveryPromise = null;
    });

    return entry.recoveryPromise;
  }

  private async handleIncomingMessage(
    channel: Channel,
    entry: RegisteredConsumerEntry,
    msg: ConsumeMessage,
  ): Promise<void> {
    this.inFlightHandlers += 1;

    try {
      const rawHeaders: Record<string, unknown> = msg.properties.headers
        ? { ...msg.properties.headers }
        : {};
      const retryCount = extractRetryCount(rawHeaders);
      const headerOrigExchange = rawHeaders[QUEUE_HEADERS.ORIGINAL_EXCHANGE];
      const originalExchange =
        typeof headerOrigExchange === 'string' ? headerOrigExchange : msg.fields.exchange;
      const headerOrigRoutingKey = rawHeaders[QUEUE_HEADERS.ORIGINAL_ROUTING_KEY];
      const originalRoutingKey =
        typeof headerOrigRoutingKey === 'string' ? headerOrigRoutingKey : msg.fields.routingKey;

      const topology = this.topologyRegistry.get(entry.queue);
      const enableDlq = topology?.enableDlq ?? true;
      const topologyMaxRetries = topology?.maxRetries ?? DEFAULT_QUEUE_MAX_RETRIES;
      const effectiveMaxRetries = entry.maxRetriesOverride ?? topologyMaxRetries;
      const hasRetryQueue = enableDlq && topologyMaxRetries > 0 && effectiveMaxRetries > 0;

      const parsed = parseAndValidateEnvelopeBuffer(msg.content, entry.schema);
      if (!parsed.ok) {
        await this.routeToDlqConfirmBeforeAck(channel, msg, {
          queue: entry.queue,
          enableDlq,
          rawHeaders,
          originalExchange,
          originalRoutingKey,
          retryCount,
          deathReason: parsed.deathReason,
          errorCode: parsed.errorCode,
          errorMessage: parsed.errorMessage,
        });
        return;
      }

      const messageId =
        typeof msg.properties.messageId === 'string' && msg.properties.messageId.trim().length > 0
          ? msg.properties.messageId
          : randomUUID();
      const timestamp =
        typeof msg.properties.timestamp === 'number' && Number.isFinite(msg.properties.timestamp)
          ? msg.properties.timestamp
          : Date.now();

      const metadata: QueueMessageMetadata = {
        messageId,
        correlationId: parsed.envelope.correlationId,
        locale: parsed.envelope.locale,
        exchange: originalExchange,
        routingKey: originalRoutingKey,
        retryCount,
        redelivered: Boolean(msg.fields.redelivered),
        timestamp,
        headers: Object.freeze({ ...rawHeaders }),
      };

      try {
        await runWithAsyncContext(this.cls, parsed.envelope, () =>
          entry.handler(parsed.envelope.payload, metadata),
        );
        this.safeAck(channel, msg);
      } catch (handlerError) {
        const classified = classifyConsumerError(handlerError);

        if (
          classified.category === 'TRANSIENT' &&
          hasRetryQueue &&
          retryCount < effectiveMaxRetries
        ) {
          await this.routeToRetryConfirmBeforeAck(channel, msg, {
            queue: entry.queue,
            rawHeaders,
            correlationId: parsed.envelope.correlationId,
            locale: parsed.envelope.locale,
            messageId,
            timestamp,
            originalExchange,
            originalRoutingKey,
            nextRetryCount: retryCount + 1,
            errorMessage: classified.errorMessage,
          });
          return;
        }

        const deathReason: QueueDeathReason =
          classified.category === 'PERMANENT'
            ? classified.deathReason
            : QUEUE_DEATH_REASONS.MAX_RETRIES_EXCEEDED;

        await this.routeToDlqConfirmBeforeAck(channel, msg, {
          queue: entry.queue,
          enableDlq,
          rawHeaders: {
            ...rawHeaders,
            [QUEUE_HEADERS.CORRELATION_ID]: parsed.envelope.correlationId,
            [QUEUE_HEADERS.LOCALE]: parsed.envelope.locale,
          },
          correlationId: parsed.envelope.correlationId,
          messageId,
          timestamp,
          originalExchange,
          originalRoutingKey,
          retryCount,
          deathReason,
          errorCode: classified.errorCode,
          errorMessage: classified.errorMessage,
        });
      }
    } finally {
      this.inFlightHandlers -= 1;
      this.notifyDrainWaitersIfIdle();
    }
  }

  private async routeToRetryConfirmBeforeAck(
    consumerChannel: Channel,
    originalMsg: ConsumeMessage,
    params: {
      readonly queue: string;
      readonly rawHeaders: Record<string, unknown>;
      readonly correlationId: string;
      readonly locale: string;
      readonly messageId: string;
      readonly timestamp: number;
      readonly originalExchange: string;
      readonly originalRoutingKey: string;
      readonly nextRetryCount: number;
      readonly errorMessage: string;
    },
  ): Promise<void> {
    const retryRoutingKey = `${params.queue}.retry`;
    const headers: Record<string, unknown> = {
      ...params.rawHeaders,
      [QUEUE_HEADERS.CORRELATION_ID]: params.correlationId,
      [QUEUE_HEADERS.LOCALE]: params.locale,
      [QUEUE_HEADERS.RETRY_COUNT]: params.nextRetryCount,
      [QUEUE_HEADERS.LAST_ERROR_MESSAGE]: truncateHeaderString(params.errorMessage),
      [QUEUE_HEADERS.LAST_FAILED_AT]: new Date().toISOString(),
      [QUEUE_HEADERS.ORIGINAL_EXCHANGE]: params.originalExchange,
      [QUEUE_HEADERS.ORIGINAL_ROUTING_KEY]: params.originalRoutingKey,
    };

    try {
      await this.publishInternalConfirmed(
        INFRA_DLX_EXCHANGE,
        retryRoutingKey,
        originalMsg.content,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: params.messageId,
          correlationId: params.correlationId,
          timestamp: params.timestamp,
          headers,
        },
      );
      this.safeAck(consumerChannel, originalMsg);
    } catch (forwardError) {
      this.logger.error(
        `Chuyển tiếp message sang "${retryRoutingKey}" thất bại (${forwardError instanceof Error ? forwardError.message : String(forwardError)}), fallback nack(requeue=true) để bảo toàn dữ liệu`,
      );
      this.safeNack(consumerChannel, originalMsg, true);
    }
  }

  private async routeToDlqConfirmBeforeAck(
    consumerChannel: Channel,
    originalMsg: ConsumeMessage,
    params: {
      readonly queue: string;
      readonly enableDlq: boolean;
      readonly rawHeaders: Record<string, unknown>;
      readonly correlationId?: string;
      readonly messageId?: string;
      readonly timestamp?: number;
      readonly originalExchange: string;
      readonly originalRoutingKey: string;
      readonly retryCount: number;
      readonly deathReason: QueueDeathReason;
      readonly errorCode: string;
      readonly errorMessage: string;
    },
  ): Promise<void> {
    if (!params.enableDlq) {
      this.safeNack(consumerChannel, originalMsg, false);
      return;
    }

    const dlqRoutingKey = `${params.queue}.dlq`;
    const headers: Record<string, unknown> = {
      ...params.rawHeaders,
      [QUEUE_HEADERS.RETRY_COUNT]: params.retryCount,
      [QUEUE_HEADERS.DEATH_REASON]: params.deathReason,
      [QUEUE_HEADERS.ERROR_CODE]: params.errorCode,
      [QUEUE_HEADERS.ERROR_MESSAGE]: truncateHeaderString(params.errorMessage),
      [QUEUE_HEADERS.FAILED_AT]: new Date().toISOString(),
      [QUEUE_HEADERS.ORIGINAL_EXCHANGE]: params.originalExchange,
      [QUEUE_HEADERS.ORIGINAL_ROUTING_KEY]: params.originalRoutingKey,
    };

    try {
      await this.publishInternalConfirmed(INFRA_DLX_EXCHANGE, dlqRoutingKey, originalMsg.content, {
        persistent: true,
        contentType:
          typeof originalMsg.properties.contentType === 'string'
            ? originalMsg.properties.contentType
            : 'application/json',
        messageId:
          params.messageId ??
          (typeof originalMsg.properties.messageId === 'string'
            ? originalMsg.properties.messageId
            : randomUUID()),
        correlationId:
          params.correlationId ??
          (typeof originalMsg.properties.correlationId === 'string'
            ? originalMsg.properties.correlationId
            : undefined),
        timestamp: params.timestamp ?? Date.now(),
        headers,
      });
      this.safeAck(consumerChannel, originalMsg);
    } catch (forwardError) {
      this.logger.error(
        `Chuyển tiếp message sang "${dlqRoutingKey}" thất bại (${forwardError instanceof Error ? forwardError.message : String(forwardError)}), fallback nack(requeue=false)`,
      );
      this.safeNack(consumerChannel, originalMsg, false);
    }
  }

  private async publishInternalConfirmed(
    exchange: string,
    routingKey: string,
    content: Buffer,
    publishOptions: Options.Publish,
  ): Promise<void> {
    const channel = this.confirmChannel;
    if (this.connection === null || channel === null) {
      throw new QueueInfrastructureError(
        QUEUE_ERROR_CODES.NOT_CONNECTED,
        'ConfirmChannel không sẵn sàng để chuyển tiếp nội bộ Retry/DLQ',
        { metadata: { exchange, routingKey } },
      );
    }

    this.pendingPublishes += 1;
    try {
      await this.publishBufferWithConfirm(channel, exchange, routingKey, content, publishOptions);
    } finally {
      this.pendingPublishes -= 1;
      this.notifyDrainWaitersIfIdle();
    }
  }

  private publishBufferWithConfirm(
    channel: ConfirmChannel,
    exchange: string,
    routingKey: string,
    content: Buffer,
    publishOptions: Options.Publish,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let confirmDone = false;
      let drainDone = true;

      const cleanup = (): void => {
        clearTimeout(timeoutHandle);
        channel.removeListener('close', onChannelClose);
        channel.removeListener('error', onChannelError);
        channel.removeListener('drain', onDrain);
      };

      const tryResolve = (): void => {
        if (!settled && confirmDone && drainDone) {
          settled = true;
          cleanup();
          resolve();
        }
      };

      const settleReject = (err: QueueInfrastructureError): void => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      };

      const onChannelClose = (): void => {
        settleReject(
          new QueueInfrastructureError(
            QUEUE_ERROR_CODES.NOT_CONNECTED,
            `ConfirmChannel bị đóng trước khi nhận xác nhận từ RabbitMQ (exchange="${exchange}", routingKey="${routingKey}")`,
            { metadata: { exchange, routingKey } },
          ),
        );
      };

      const onChannelError = (err: Error): void => {
        settleReject(
          new QueueInfrastructureError(
            QUEUE_ERROR_CODES.NOT_CONNECTED,
            `ConfirmChannel gặp lỗi khi chờ xác nhận từ RabbitMQ: ${err.message}`,
            { metadata: { exchange, routingKey }, cause: err },
          ),
        );
      };

      const onDrain = (): void => {
        drainDone = true;
        tryResolve();
      };

      const timeoutHandle = setTimeout(() => {
        settleReject(
          new QueueInfrastructureError(
            QUEUE_ERROR_CODES.PUBLISH_TIMEOUT,
            `Quá thời gian chờ xác nhận publish từ RabbitMQ (${this.config.publishTimeoutMs}ms)`,
            { metadata: { exchange, routingKey, timeoutMs: this.config.publishTimeoutMs } },
          ),
        );
      }, this.config.publishTimeoutMs);

      channel.once('close', onChannelClose);
      channel.once('error', onChannelError);

      try {
        const writeAccepted = channel.publish(
          exchange,
          routingKey,
          content,
          publishOptions,
          (err) => {
            if (err !== null && err !== undefined) {
              const errMessage = err instanceof Error ? err.message : String(err);
              const isChannelClosed =
                this.confirmChannel !== channel || /channel closed|channel ended/i.test(errMessage);

              settleReject(
                new QueueInfrastructureError(
                  isChannelClosed
                    ? QUEUE_ERROR_CODES.NOT_CONNECTED
                    : QUEUE_ERROR_CODES.PUBLISH_NACKED,
                  isChannelClosed
                    ? `ConfirmChannel bị đóng trước khi nhận xác nhận từ RabbitMQ: ${errMessage}`
                    : `RabbitMQ từ chối (NACK) bản tin publish tới "${exchange}" / "${routingKey}"`,
                  {
                    metadata: { exchange, routingKey },
                    cause: err instanceof Error ? err : new Error(errMessage),
                  },
                ),
              );
              return;
            }

            confirmDone = true;
            tryResolve();
          },
        );

        if (!writeAccepted) {
          drainDone = false;
          channel.once('drain', onDrain);
        }
      } catch (error) {
        settleReject(
          new QueueInfrastructureError(
            QUEUE_ERROR_CODES.NOT_CONNECTED,
            `Không thể ghi frame publish lên ConfirmChannel: ${error instanceof Error ? error.message : String(error)}`,
            { metadata: { exchange, routingKey }, cause: error },
          ),
        );
      }
    });
  }

  private safeAck(channel: Channel, msg: ConsumeMessage): void {
    try {
      channel.ack(msg);
    } catch (error) {
      this.logger.warn(
        `Không thể gửi ACK cho message "${String(msg.properties.messageId ?? '')}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private safeNack(channel: Channel, msg: ConsumeMessage, requeue: boolean): void {
    try {
      channel.nack(msg, false, requeue);
    } catch (error) {
      this.logger.warn(
        `Không thể gửi NACK(requeue=${String(requeue)}) cho message "${String(msg.properties.messageId ?? '')}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private notifyDrainWaitersIfIdle(): void {
    if (this.inFlightHandlers === 0 && this.pendingPublishes === 0 && this.drainWaiters.size > 0) {
      for (const resolve of [...this.drainWaiters]) {
        this.drainWaiters.delete(resolve);
        resolve();
      }
    }
  }

  private waitForInFlightDrain(timeoutMs: number): Promise<void> {
    if (this.inFlightHandlers === 0 && this.pendingPublishes === 0) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      const onDrained = (): void => {
        clearTimeout(timer);
        this.drainWaiters.delete(onDrained);
        resolve();
      };

      const timer = setTimeout(() => {
        this.drainWaiters.delete(onDrained);
        this.logger.warn(
          `Quá thời gian chờ xả việc đang chạy (${timeoutMs}ms): còn inFlightHandlers=${this.inFlightHandlers}, pendingPublishes=${this.pendingPublishes}`,
        );
        resolve();
      }, timeoutMs);

      this.drainWaiters.add(onDrained);
      if (this.inFlightHandlers === 0 && this.pendingPublishes === 0) {
        onDrained();
      }
    });
  }

  private sleepInterruptible(delayMs: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, delayMs);
      timer.unref?.();
    });
  }

  private async performGracefulShutdown(): Promise<void> {
    this.isShuttingDown = true;

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    for (const entry of this.consumerRegistry.values()) {
      entry.cancelled = true;
    }

    // Chờ các tác vụ kết nối / phục hồi đang dở tay dừng lại an toàn trước khi chốt danh sách kênh cần cancel
    const pendingSetupTasks: Array<Promise<unknown>> = [];
    if (this.connectInFlight !== null) {
      pendingSetupTasks.push(this.connectInFlight);
    }
    if (this.reconnectPromise !== null) {
      pendingSetupTasks.push(this.reconnectPromise);
    }
    if (this.confirmRecoveryInFlight !== null) {
      pendingSetupTasks.push(this.confirmRecoveryInFlight);
    }
    for (const entry of this.consumerRegistry.values()) {
      if (entry.recoveryPromise !== null) {
        pendingSetupTasks.push(entry.recoveryPromise);
      }
    }
    if (pendingSetupTasks.length > 0) {
      await Promise.allSettled(pendingSetupTasks);
    }

    // Pha 1: Ngừng nhận message mới bằng basic.cancel trên mọi Consumer Channel đang mở
    const cancelTasks: Array<Promise<unknown>> = [];
    for (const entry of this.consumerRegistry.values()) {
      if (entry.channel !== null) {
        cancelTasks.push(entry.channel.cancel(entry.consumerTag).catch(() => undefined));
      }
    }
    await Promise.allSettled(cancelTasks);

    // Chờ toàn bộ handler in-flight hoàn tất ACK / Retry / DLQ và các lệnh publish đang chờ confirm rút cạn
    await this.waitForInFlightDrain(this.config.shutdownTimeoutMs);

    // Pha 2: Đóng tuần tự toàn bộ Consumer Channels (bao gồm kênh bàn giao muộn) -> ConfirmChannel -> TCP Connection
    const consumerCloseTasks: Array<Promise<unknown>> = [];
    for (const entry of this.consumerRegistry.values()) {
      const ch = entry.channel;
      entry.channel = null;
      if (ch !== null) {
        consumerCloseTasks.push(ch.close().catch(() => undefined));
      }
    }
    for (const deferredChannel of this.pendingCloseChannels) {
      consumerCloseTasks.push(deferredChannel.close().catch(() => undefined));
    }
    this.pendingCloseChannels.clear();
    await Promise.allSettled(consumerCloseTasks);
    this.consumerRegistry.clear();

    const activeConfirmChannel = this.confirmChannel;
    this.confirmChannel = null;
    if (activeConfirmChannel !== null) {
      await activeConfirmChannel.close().catch(() => undefined);
    }

    const activeConnection = this.connection;
    this.connection = null;
    if (activeConnection !== null) {
      await activeConnection.close().catch(() => undefined);
    }
  }
}
