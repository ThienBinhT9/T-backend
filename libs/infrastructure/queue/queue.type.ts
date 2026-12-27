import type { SupportedLocale } from '@libs/common';
import type { z } from 'zod';
import type { QUEUE_DEATH_REASONS } from './queue.constant';

export type ExchangeType = 'topic' | 'direct' | 'fanout';
export type QueueType = 'quorum' | 'classic';
export type QueueDeathReason = (typeof QUEUE_DEATH_REASONS)[keyof typeof QUEUE_DEATH_REASONS];

export interface ExchangeDefinition {
  readonly name: string;
  readonly type: ExchangeType;
  readonly durable?: boolean;
}

export interface QueueBindingDefinition {
  readonly exchange: string;
  readonly routingKeys: readonly string[];
}

export interface QueueTopologyDefinition {
  readonly queue: string;
  readonly queueType?: QueueType;
  readonly bindings?: readonly QueueBindingDefinition[];
  readonly enableDlq?: boolean;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
}

export interface PublishMessageOptions {
  readonly correlationId?: string;
  readonly locale?: SupportedLocale;
  readonly messageId?: string;
  readonly headers?: Readonly<Record<string, string | number | boolean>>;
}

export interface QueueMessageMetadata {
  readonly messageId: string;
  readonly correlationId: string;
  readonly locale: SupportedLocale;
  readonly exchange: string;
  readonly routingKey: string;
  readonly retryCount: number;
  readonly redelivered: boolean;
  readonly timestamp: number;
  readonly headers: Readonly<Record<string, unknown>>;
}

export interface ConsumeQueueOptions<TSchema extends z.ZodType> {
  readonly queue: string;
  readonly schema: TSchema;
  readonly topology?: QueueTopologyDefinition;
  readonly prefetch?: number;
  readonly maxRetries?: number;
  readonly handler: (payload: z.output<TSchema>, metadata: QueueMessageMetadata) => Promise<void>;
}

export interface ConsumerRegistrationResult {
  readonly consumerTag: string;
  readonly queue: string;
}
