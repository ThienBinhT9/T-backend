import { DomainException, ERROR_CATEGORIES } from '@libs/common';
import { z } from 'zod';
import {
  QUEUE_DEATH_REASONS,
  QUEUE_ERROR_CODES,
  QUEUE_HEADERS,
} from '../../../libs/infrastructure/queue/queue.constant';
import {
  NonRetryableQueueError,
  QueueInfrastructureError,
} from '../../../libs/infrastructure/queue/queue.error';
import {
  applyHeartbeatToAmqpUrl,
  classifyConsumerError,
  computeReconnectDelayMs,
  extractRabbitmqVhost,
  extractRetryCount,
  isSafeTestVhost,
  parseAndValidateEnvelopeBuffer,
  redactAmqpUrl,
} from '../../../libs/infrastructure/queue/queue.util';

const SAMPLE_ORDER_SCHEMA = z.strictObject({
  orderId: z.uuid(),
  totalCents: z.number().int().positive(),
});

const PROBE_DOMAIN_ERROR = {
  code: 'ORDER_ALREADY_CANCELLED',
  category: ERROR_CATEGORIES.CONFLICT,
  i18nKey: 'order:errors.alreadyCancelled',
  fallbackMessage: 'Order was already cancelled',
} as const;

describe('queue.util & queue.error — Pure Infrastructure Queue Utilities (Pure Unit)', () => {
  describe('extractRabbitmqVhost & isSafeTestVhost (Tử huyệt #1 — URL Vhost & Double Safety Lock)', () => {
    it('giải mã chính xác toàn bộ biến thể vhost trong RABBITMQ_URL (thiếu path, "/", "/%2F", "/trendify_test?...", "/%2Ftrendify_test")', () => {
      expect(extractRabbitmqVhost('amqp://trendify:trendify@localhost:5672')).toBe('/');
      expect(extractRabbitmqVhost('amqp://trendify:trendify@localhost:5672/')).toBe('/');
      expect(extractRabbitmqVhost('amqp://trendify:trendify@localhost:5672/%2F')).toBe('/');
      expect(extractRabbitmqVhost('amqp://trendify:trendify@localhost:5672/%2f')).toBe('/');
      expect(
        extractRabbitmqVhost('amqp://trendify:trendify@localhost:5672/trendify_test?heartbeat=30'),
      ).toBe('trendify_test');
      expect(extractRabbitmqVhost('amqp://trendify:trendify@localhost:5672/%2Ftrendify_test')).toBe(
        '/trendify_test',
      );
      expect(extractRabbitmqVhost('amqps://user:pass@mq.trendify.vn:5671/prod_vhost')).toBe(
        'prod_vhost',
      );
    });

    it('isSafeTestVhost chặn sạch "/", rỗng, "trendify_dev", "test_vhost" và chỉ mở khóa khi kết thúc bằng hậu tố "_test"', () => {
      expect(isSafeTestVhost('/')).toBe(false);
      expect(isSafeTestVhost('')).toBe(false);
      expect(isSafeTestVhost('   ')).toBe(false);
      expect(isSafeTestVhost('trendify_dev')).toBe(false);
      expect(isSafeTestVhost('test_vhost')).toBe(false);
      expect(isSafeTestVhost('trendify_test_prod')).toBe(false);

      expect(isSafeTestVhost('trendify_test')).toBe(true);
      expect(isSafeTestVhost('/trendify_test')).toBe(true);
      expect(isSafeTestVhost('  trendify_test  ')).toBe(true);
      expect(isSafeTestVhost('ci_runner_test')).toBe(true);
    });
  });

  describe('applyHeartbeatToAmqpUrl & redactAmqpUrl (Credential Hygiene)', () => {
    it('gắn tham số heartbeat khi URL chưa có, giữ nguyên khi đã khai báo sẵn và bảo toàn nguyên vẹn pathname đã URL-encode "%2F"', () => {
      const noPathUrl = applyHeartbeatToAmqpUrl('amqp://trendify:secret@localhost:5672', 30);
      expect(noPathUrl).toBe('amqp://trendify:secret@localhost:5672?heartbeat=30');
      expect(extractRabbitmqVhost(noPathUrl)).toBe('/');

      const encodedRootUrl = applyHeartbeatToAmqpUrl(
        'amqp://trendify:secret@localhost:5672/%2F',
        30,
      );
      expect(encodedRootUrl).toContain('/%2F?heartbeat=30');
      expect(extractRabbitmqVhost(encodedRootUrl)).toBe('/');

      const encodedTestVhostUrl = applyHeartbeatToAmqpUrl(
        'amqp://trendify:secret@localhost:5672/%2Ftrendify_test?frameMax=8192',
        45,
      );
      expect(encodedTestVhostUrl).toContain('/%2Ftrendify_test?');
      expect(encodedTestVhostUrl).toContain('frameMax=8192');
      expect(encodedTestVhostUrl).toContain('heartbeat=45');
      expect(extractRabbitmqVhost(encodedTestVhostUrl)).toBe('/trendify_test');

      expect(
        applyHeartbeatToAmqpUrl(
          'amqp://trendify:secret@localhost:5672/trendify_test?heartbeat=15',
          30,
        ),
      ).toBe('amqp://trendify:secret@localhost:5672/trendify_test?heartbeat=15');
    });

    it('che sạch mật khẩu trong AMQP URL và trả "[invalid-amqp-url]" khi chuỗi lỗi cú pháp, sai giao thức hoặc thiếu hostname để không bao giờ rò rỉ thông tin nhạy cảm', () => {
      expect(redactAmqpUrl('amqp://trendify:my_super_secret@localhost:5672/trendify_test')).toBe(
        'amqp://trendify:***@localhost:5672/trendify_test',
      );
      expect(redactAmqpUrl('amqps://trendify:p%40ss%3Aword@mq.trendify.vn:5671/%2F')).toBe(
        'amqps://trendify:***@mq.trendify.vn:5671/%2F',
      );
      expect(redactAmqpUrl('amqp://:only_secret@localhost:5672/trendify_test')).toBe(
        'amqp://:***@localhost:5672/trendify_test',
      );
      expect(redactAmqpUrl('amqp://localhost:5672/trendify_test')).toBe(
        'amqp://localhost:5672/trendify_test',
      );
      expect(redactAmqpUrl('amqp://trendify@localhost:5672/trendify_test')).toBe(
        'amqp://trendify@localhost:5672/trendify_test',
      );

      for (const unsafeUrl of [
        'not-a-valid-url-trendify:leaked_password',
        'http://trendify:leaked_password@localhost:5672/trendify_test',
        'amqp:///trendify_test',
      ]) {
        const redacted = redactAmqpUrl(unsafeUrl);
        expect(redacted).toBe('[invalid-amqp-url]');
        expect(redacted).not.toContain('leaked_password');
      }
    });
  });

  describe('computeReconnectDelayMs & extractRetryCount', () => {
    it('tính toán backoff lũy thừa có jitter, luôn kẹp chặt trong đoạn [initialDelayMs, cappedMax] và miễn nhiễm hoàn toàn với NaN / Infinity', () => {
      // Không jitter (randomFn = 0.5 -> hệ số 1.0)
      expect(computeReconnectDelayMs(0, 1000, 30000, 0.2, () => 0.5)).toBe(1000);
      expect(computeReconnectDelayMs(1, 1000, 30000, 0.2, () => 0.5)).toBe(2000);
      expect(computeReconnectDelayMs(2, 1000, 30000, 0.2, () => 0.5)).toBe(4000);
      expect(computeReconnectDelayMs(5, 1000, 30000, 0.2, () => 0.5)).toBe(30000);

      // Jitter biên dưới (-20%) và biên trên (+20%)
      expect(computeReconnectDelayMs(2, 1000, 30000, 0.2, () => 0)).toBe(3200);
      expect(computeReconnectDelayMs(2, 1000, 30000, 0.2, () => 1)).toBe(4800);

      // Chặn sàn ở attempt 0 khi jitter âm và chặn trần ở attempt cao khi jitter dương
      expect(computeReconnectDelayMs(0, 1000, 30000, 0.2, () => 0)).toBe(1000);
      expect(computeReconnectDelayMs(10, 1000, 30000, 0.2, () => 1)).toBe(30000);

      // Chịu được attempt âm, attempt cực lớn, NaN/Infinity và jitterRatio vượt [0, 1] không bao giờ sinh NaN
      expect(computeReconnectDelayMs(-5, 1000, 30000, 0.2, () => 0.5)).toBe(1000);
      expect(computeReconnectDelayMs(999, 1000, 30000, 0.2, () => 0.5)).toBe(30000);
      expect(computeReconnectDelayMs(3, 5000, 2000, 0.2, () => 0.5)).toBe(5000);
      expect(computeReconnectDelayMs(Number.NaN, 1000, 30000, 0.2, () => 0.5)).toBe(1000);
      expect(computeReconnectDelayMs(2, 1000, 30000, Number.POSITIVE_INFINITY, () => 0.5)).toBe(
        4000,
      );
      expect(computeReconnectDelayMs(2, 1000, 30000, -0.5, () => 0)).toBe(4000);
      expect(computeReconnectDelayMs(2, 1000, 30000, 5, () => 1)).toBe(8000);
      expect(computeReconnectDelayMs(2, 1000, 30000, 0.2, () => Number.NaN)).toBe(4000);
    });

    it('đọc chính xác x-retry-count kiểu số hoặc chuỗi số nguyên an toàn >= 0 và trả 0 cho mọi dữ liệu rác hoặc vượt MAX_SAFE_INTEGER', () => {
      expect(extractRetryCount(undefined)).toBe(0);
      expect(extractRetryCount({})).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: 0 })).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: 3 })).toBe(3);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: '2' })).toBe(2);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: '  4  ' })).toBe(4);

      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: Number.MAX_SAFE_INTEGER + 1 })).toBe(
        0,
      );
      expect(
        extractRetryCount({
          [QUEUE_HEADERS.RETRY_COUNT]: String(Number.MAX_SAFE_INTEGER + 1),
        }),
      ).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: -1 })).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: '-2' })).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: 1.5 })).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: '1.5' })).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: 'abc' })).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: '' })).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: null })).toBe(0);
      expect(extractRetryCount({ [QUEUE_HEADERS.RETRY_COUNT]: Number.POSITIVE_INFINITY })).toBe(0);
    });
  });

  describe('parseAndValidateEnvelopeBuffer & classifyConsumerError (Tử huyệt #4 — Poison Message & Error Classification)', () => {
    it('chặn JSON vỡ/Buffer rỗng/UTF-8 lỗi với INVALID_JSON và chặn mảng/primitive/object thiếu own-property payload (kể cả __proto__) với INVALID_ENVELOPE', () => {
      for (const malformedBuffer of [
        Buffer.from('{broken-json', 'utf8'),
        Buffer.alloc(0),
        Buffer.from([0xff, 0xfe, 0xfd]),
      ]) {
        const brokenJson = parseAndValidateEnvelopeBuffer(malformedBuffer, SAMPLE_ORDER_SCHEMA);
        expect(brokenJson.ok).toBe(false);
        if (!brokenJson.ok) {
          expect(brokenJson.deathReason).toBe(QUEUE_DEATH_REASONS.INVALID_JSON);
          expect(brokenJson.errorCode).toBe('QUEUE_INVALID_JSON');
          expect(brokenJson.errorMessage.length).toBeGreaterThan(0);
        }
      }

      for (const nonEnvelopeJson of [
        '[]',
        'null',
        '42',
        '"hello"',
        '{"correlationId":"c-1","locale":"vi"}',
        '{"__proto":{"payload":{"orderId":"0195f2c0-7a10-7000-8000-000000000001","totalCents":100}}}',
        '{"__proto__":{"payload":{"orderId":"0195f2c0-7a10-7000-8000-000000000001","totalCents":100}}}',
      ]) {
        const invalidEnvelope = parseAndValidateEnvelopeBuffer(
          Buffer.from(nonEnvelopeJson, 'utf8'),
          SAMPLE_ORDER_SCHEMA,
        );
        expect(invalidEnvelope.ok).toBe(false);
        if (!invalidEnvelope.ok) {
          expect(invalidEnvelope.deathReason).toBe(QUEUE_DEATH_REASONS.INVALID_ENVELOPE);
          expect(invalidEnvelope.errorCode).toBe('QUEUE_INVALID_ENVELOPE');
          expect(invalidEnvelope.errorMessage.length).toBeGreaterThan(0);
        }
      }
    });

    it('chặn payload vi phạm z.strictObject (nhét trường lạ hoặc sai UUID) với VALIDATION_FAILED', () => {
      const extraFieldBuffer = Buffer.from(
        JSON.stringify({
          correlationId: 'corr-001',
          locale: 'vi',
          payload: {
            orderId: '0195f2c0-7a10-7000-8000-000000000001',
            totalCents: 150000,
            isAdminBypass: true,
          },
        }),
        'utf8',
      );

      const extraFieldResult = parseAndValidateEnvelopeBuffer(
        extraFieldBuffer,
        SAMPLE_ORDER_SCHEMA,
      );
      expect(extraFieldResult.ok).toBe(false);
      if (!extraFieldResult.ok) {
        expect(extraFieldResult.deathReason).toBe(QUEUE_DEATH_REASONS.VALIDATION_FAILED);
        expect(extraFieldResult.errorCode).toBe('VALIDATION_FAILED');
        expect(extraFieldResult.errorMessage).toContain('isAdminBypass');
      }

      const badUuidBuffer = Buffer.from(
        JSON.stringify({
          correlationId: 'corr-002',
          locale: 'en',
          payload: {
            orderId: 'not-a-uuid',
            totalCents: -10,
          },
        }),
        'utf8',
      );

      const badUuidResult = parseAndValidateEnvelopeBuffer(badUuidBuffer, SAMPLE_ORDER_SCHEMA);
      expect(badUuidResult.ok).toBe(false);
      if (!badUuidResult.ok) {
        expect(badUuidResult.deathReason).toBe(QUEUE_DEATH_REASONS.VALIDATION_FAILED);
        expect(badUuidResult.errorCode).toBe('VALIDATION_FAILED');
      }
    });

    it('chuẩn hóa thành công AsyncContextEnvelope hợp lệ, tự cấp UUID khi thiếu correlationId và hạ cấp locale lạ về "vi"', () => {
      const validOrderId = '0195f2c0-7a10-7000-8000-000000000099';
      const validResult = parseAndValidateEnvelopeBuffer(
        Buffer.from(
          JSON.stringify({
            correlationId: '  corr-explicit-01  ',
            locale: 'en-US',
            payload: { orderId: validOrderId, totalCents: 250000 },
          }),
          'utf8',
        ),
        SAMPLE_ORDER_SCHEMA,
      );

      expect(validResult).toEqual({
        ok: true,
        envelope: {
          correlationId: 'corr-explicit-01',
          locale: 'en',
          payload: { orderId: validOrderId, totalCents: 250000 },
        },
      });

      const fallbackResult = parseAndValidateEnvelopeBuffer(
        Buffer.from(
          JSON.stringify({
            correlationId: '   ',
            locale: 'fr',
            payload: { orderId: validOrderId, totalCents: 99000 },
          }),
          'utf8',
        ),
        SAMPLE_ORDER_SCHEMA,
      );

      expect(fallbackResult.ok).toBe(true);
      if (fallbackResult.ok) {
        expect(fallbackResult.envelope.correlationId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );
        expect(fallbackResult.envelope.locale).toBe('vi');
        expect(fallbackResult.envelope.payload).toEqual({
          orderId: validOrderId,
          totalCents: 99000,
        });
      }
    });

    it('phân loại rạch ròi DomainException / NonRetryableQueueError (PERMANENT) với QueueInfrastructureError / Error thường (TRANSIENT)', () => {
      const domainErr = new DomainException(PROBE_DOMAIN_ERROR);
      expect(classifyConsumerError(domainErr)).toEqual({
        category: 'PERMANENT',
        deathReason: QUEUE_DEATH_REASONS.DOMAIN_EXCEPTION,
        errorCode: 'ORDER_ALREADY_CANCELLED',
        errorMessage: 'Order was already cancelled',
      });

      const defaultNonRetryable = new NonRetryableQueueError('Payload business invariant broken');
      expect(defaultNonRetryable.name).toBe('NonRetryableQueueError');
      expect(classifyConsumerError(defaultNonRetryable)).toEqual({
        category: 'PERMANENT',
        deathReason: QUEUE_DEATH_REASONS.NON_RETRYABLE_ERROR,
        errorCode: QUEUE_DEATH_REASONS.NON_RETRYABLE_ERROR,
        errorMessage: 'Payload business invariant broken',
      });

      const customNonRetryable = new NonRetryableQueueError('Legacy format unsupported', {
        code: 'LEGACY_EVENT_UNSUPPORTED',
      });
      expect(classifyConsumerError(customNonRetryable)).toEqual({
        category: 'PERMANENT',
        deathReason: QUEUE_DEATH_REASONS.NON_RETRYABLE_ERROR,
        errorCode: 'LEGACY_EVENT_UNSUPPORTED',
        errorMessage: 'Legacy format unsupported',
      });

      const rootCause = new Error('Socket closed');
      const infraErr = new QueueInfrastructureError(
        QUEUE_ERROR_CODES.PUBLISH_TIMEOUT,
        'Broker confirm timed out',
        { metadata: { exchange: 'orders' }, cause: rootCause },
      );
      expect(infraErr.name).toBe('QueueInfrastructureError');
      expect(infraErr.metadata).toEqual({ exchange: 'orders' });
      expect(infraErr.cause).toBe(rootCause);
      expect(classifyConsumerError(infraErr)).toEqual({
        category: 'TRANSIENT',
        errorCode: QUEUE_ERROR_CODES.PUBLISH_TIMEOUT,
        errorMessage: 'Broker confirm timed out',
      });

      expect(classifyConsumerError(new Error('deadlock detected'))).toEqual({
        category: 'TRANSIENT',
        errorCode: 'TRANSIENT_EXECUTION_ERROR',
        errorMessage: 'deadlock detected',
      });

      expect(classifyConsumerError('raw string error')).toEqual({
        category: 'TRANSIENT',
        errorCode: 'TRANSIENT_EXECUTION_ERROR',
        errorMessage: 'raw string error',
      });

      const nullProtoError: unknown = Object.create(null);
      expect(classifyConsumerError(nullProtoError)).toEqual({
        category: 'TRANSIENT',
        errorCode: 'TRANSIENT_EXECUTION_ERROR',
        errorMessage: '[unserializable-error]',
      });

      expect(classifyConsumerError(null)).toEqual({
        category: 'TRANSIENT',
        errorCode: 'TRANSIENT_EXECUTION_ERROR',
        errorMessage: 'null',
      });

      expect(classifyConsumerError(undefined)).toEqual({
        category: 'TRANSIENT',
        errorCode: 'TRANSIENT_EXECUTION_ERROR',
        errorMessage: 'undefined',
      });

      expect(classifyConsumerError(Symbol('boom'))).toEqual({
        category: 'TRANSIENT',
        errorCode: 'TRANSIENT_EXECUTION_ERROR',
        errorMessage: 'Symbol(boom)',
      });
    });
  });
});
