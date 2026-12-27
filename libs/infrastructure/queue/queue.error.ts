import { QUEUE_DEATH_REASONS, type QUEUE_ERROR_CODES } from './queue.constant';

export type QueueErrorCode = (typeof QUEUE_ERROR_CODES)[keyof typeof QUEUE_ERROR_CODES];

export interface QueueInfrastructureErrorOptions {
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

export class QueueInfrastructureError extends Error {
  public readonly code: QueueErrorCode;
  public readonly metadata?: Readonly<Record<string, unknown>>;

  constructor(code: QueueErrorCode, message: string, options?: QueueInfrastructureErrorOptions) {
    super(message, { cause: options?.cause });
    this.name = QueueInfrastructureError.name;
    this.code = code;
    this.metadata = options?.metadata;
  }
}

export interface NonRetryableQueueErrorOptions {
  readonly code?: string;
  readonly cause?: unknown;
}

export class NonRetryableQueueError extends Error {
  public readonly code: string;

  constructor(message: string, options?: NonRetryableQueueErrorOptions) {
    super(message, { cause: options?.cause });
    this.name = NonRetryableQueueError.name;
    this.code = options?.code ?? QUEUE_DEATH_REASONS.NON_RETRYABLE_ERROR;
  }
}
