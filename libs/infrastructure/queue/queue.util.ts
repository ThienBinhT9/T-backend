import { randomUUID } from 'node:crypto';
import { URL } from 'node:url';
import { type AsyncContextEnvelope, DomainException, ensureSupportedLocale } from '@libs/common';
import { z } from 'zod';
import {
  DEFAULT_RECONNECT_JITTER_RATIO,
  QUEUE_DEATH_REASONS,
  QUEUE_HEADERS,
} from './queue.constant';
import { NonRetryableQueueError, QueueInfrastructureError } from './queue.error';
import type { QueueDeathReason } from './queue.type';

export type ParsedEnvelopeResult<TPayload> =
  | {
      readonly ok: true;
      readonly envelope: AsyncContextEnvelope<TPayload>;
    }
  | {
      readonly ok: false;
      readonly deathReason: Extract<
        QueueDeathReason,
        'INVALID_JSON' | 'INVALID_ENVELOPE' | 'VALIDATION_FAILED'
      >;
      readonly errorCode: string;
      readonly errorMessage: string;
    };

export type ClassifiedConsumerError =
  | {
      readonly category: 'PERMANENT';
      readonly deathReason: Extract<QueueDeathReason, 'DOMAIN_EXCEPTION' | 'NON_RETRYABLE_ERROR'>;
      readonly errorCode: string;
      readonly errorMessage: string;
    }
  | {
      readonly category: 'TRANSIENT';
      readonly errorCode: string;
      readonly errorMessage: string;
    };

function safeErrorToString(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  try {
    return String(error);
  } catch {
    return '[unserializable-error]';
  }
}

export function extractRabbitmqVhost(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.pathname === '' || parsed.pathname === '/') {
    return '/';
  }

  const rawSegment = parsed.pathname.slice(1);
  const decoded = decodeURIComponent(rawSegment);
  return decoded.length === 0 ? '/' : decoded;
}

export function isSafeTestVhost(vhost: string): boolean {
  const trimmed = vhost.trim();
  return trimmed.length > 0 && trimmed !== '/' && trimmed.endsWith('_test');
}

export function applyHeartbeatToAmqpUrl(rawUrl: string, heartbeatSeconds: number): string {
  const parsed = new URL(rawUrl);
  if (!parsed.searchParams.has('heartbeat')) {
    parsed.searchParams.set('heartbeat', String(heartbeatSeconds));
  }
  return parsed.toString();
}

export function redactAmqpUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (
      (parsed.protocol !== 'amqp:' && parsed.protocol !== 'amqps:') ||
      parsed.hostname.trim().length === 0
    ) {
      return '[invalid-amqp-url]';
    }
    if (parsed.password.length > 0) {
      parsed.password = '***';
    }
    return parsed.toString();
  } catch {
    return '[invalid-amqp-url]';
  }
}

export function computeReconnectDelayMs(
  attempt: number,
  initialDelayMs: number,
  maxDelayMs: number,
  jitterRatio = DEFAULT_RECONNECT_JITTER_RATIO,
  randomFn: () => number = Math.random,
): number {
  const safeInitial =
    Number.isFinite(initialDelayMs) && initialDelayMs > 0 ? Math.floor(initialDelayMs) : 1000;
  const safeMaxCandidate =
    Number.isFinite(maxDelayMs) && maxDelayMs > 0 ? Math.floor(maxDelayMs) : safeInitial;
  const cappedMax = Math.max(safeInitial, safeMaxCandidate);
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.min(30, Math.floor(attempt))) : 0;
  const safeJitterRatio = Number.isFinite(jitterRatio)
    ? Math.min(1, Math.max(0, jitterRatio))
    : DEFAULT_RECONNECT_JITTER_RATIO;
  const rawRandom = randomFn();
  const safeRandom = Number.isFinite(rawRandom) ? Math.min(1, Math.max(0, rawRandom)) : 0.5;

  const base = Math.min(cappedMax, safeInitial * 2 ** safeAttempt);
  const jittered = base * (1 + (safeRandom * 2 - 1) * safeJitterRatio);
  return Math.min(cappedMax, Math.max(safeInitial, Math.round(jittered)));
}

export function extractRetryCount(headers?: Readonly<Record<string, unknown>>): number {
  const rawValue = headers?.[QUEUE_HEADERS.RETRY_COUNT];

  if (typeof rawValue === 'number') {
    return Number.isSafeInteger(rawValue) && rawValue >= 0 ? rawValue : 0;
  }

  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!/^\d+$/.test(trimmed)) {
      return 0;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  }

  return 0;
}

export function parseAndValidateEnvelopeBuffer<TSchema extends z.ZodType>(
  content: Buffer,
  schema: TSchema,
): ParsedEnvelopeResult<z.output<TSchema>> {
  let raw: unknown;
  try {
    raw = JSON.parse(content.toString('utf8'));
  } catch (error) {
    return {
      ok: false,
      deathReason: QUEUE_DEATH_REASONS.INVALID_JSON,
      errorCode: 'QUEUE_INVALID_JSON',
      errorMessage: error instanceof Error ? error.message : 'Invalid UTF-8 JSON message payload',
    };
  }

  if (
    raw === null ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !Object.hasOwn(raw, 'payload')
  ) {
    return {
      ok: false,
      deathReason: QUEUE_DEATH_REASONS.INVALID_ENVELOPE,
      errorCode: 'QUEUE_INVALID_ENVELOPE',
      errorMessage:
        'Message body must be an AsyncContextEnvelope plain object containing "payload"',
    };
  }

  const envelopeRecord = raw as Record<string, unknown>;
  const parsed = schema.safeParse(envelopeRecord.payload);
  if (!parsed.success) {
    return {
      ok: false,
      deathReason: QUEUE_DEATH_REASONS.VALIDATION_FAILED,
      errorCode: 'VALIDATION_FAILED',
      errorMessage: z.prettifyError(parsed.error),
    };
  }

  const rawCorrelationId = envelopeRecord.correlationId;
  const correlationId =
    typeof rawCorrelationId === 'string' && rawCorrelationId.trim().length > 0
      ? rawCorrelationId.trim()
      : randomUUID();

  return {
    ok: true,
    envelope: {
      correlationId,
      locale: ensureSupportedLocale(envelopeRecord.locale),
      payload: parsed.data,
    },
  };
}

export function classifyConsumerError(error: unknown): ClassifiedConsumerError {
  if (error instanceof DomainException) {
    return {
      category: 'PERMANENT',
      deathReason: QUEUE_DEATH_REASONS.DOMAIN_EXCEPTION,
      errorCode: error.code,
      errorMessage: error.message,
    };
  }

  if (error instanceof NonRetryableQueueError) {
    return {
      category: 'PERMANENT',
      deathReason: QUEUE_DEATH_REASONS.NON_RETRYABLE_ERROR,
      errorCode: error.code,
      errorMessage: error.message,
    };
  }

  return {
    category: 'TRANSIENT',
    errorCode: error instanceof QueueInfrastructureError ? error.code : 'TRANSIENT_EXECUTION_ERROR',
    errorMessage: safeErrorToString(error),
  };
}
