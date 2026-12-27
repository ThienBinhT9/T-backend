import {
  AppClsModule,
  type AppClsStore,
  CLS_KEYS,
  ClsService,
  createAsyncContextEnvelope,
  runWithAsyncContext,
} from '@libs/common';
import { Test } from '@nestjs/testing';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('CLS Async Context Utilities — createAsyncContextEnvelope & runWithAsyncContext (Pure Unit)', () => {
  let cls: ClsService<AppClsStore>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppClsModule.forWorker()],
    }).compile();

    cls = moduleRef.get<ClsService<AppClsStore>>(ClsService);
  });

  describe('createAsyncContextEnvelope', () => {
    it('tự động trích xuất correlationId và locale từ CLS đang hoạt động và cho phép ghi đè locale người nhận', async () => {
      await runWithAsyncContext(
        cls,
        {
          correlationId: 'corr-http-req-001',
          locale: 'en',
        },
        () => {
          const inheritedEnvelope = createAsyncContextEnvelope({
            orderId: 'ord-123',
          });

          expect(inheritedEnvelope).toEqual({
            correlationId: 'corr-http-req-001',
            locale: 'en',
            payload: { orderId: 'ord-123' },
          });

          const recipientOverrideEnvelope = createAsyncContextEnvelope(
            { userId: 'usr-999' },
            { locale: 'vi' },
          );

          expect(recipientOverrideEnvelope).toEqual({
            correlationId: 'corr-http-req-001',
            locale: 'vi',
            payload: { userId: 'usr-999' },
          });
        },
      );
    });

    it('tự sinh correlationId UUID mới và hạ cấp về vi khi gọi ngoài CLS context hoặc options truyền chuỗi rỗng', () => {
      const fallbackEnvelope = createAsyncContextEnvelope(
        { job: 'nightly-sync' },
        { correlationId: '   ' },
      );

      expect(fallbackEnvelope.correlationId).toMatch(UUID_V4_REGEX);
      expect(fallbackEnvelope.locale).toBe('vi');
      expect(fallbackEnvelope.payload).toEqual({ job: 'nightly-sync' });
    });
  });

  describe('runWithAsyncContext', () => {
    it('chuẩn hóa hoặc hạ cấp dữ liệu metadata bẩn (fr, EN_gb, null, khoảng trắng) trước khi nạp vào CLS', async () => {
      const normalized = await runWithAsyncContext(
        cls,
        {
          correlationId: '  corr-worker-trimmed  ',
          locale: 'EN_gb',
        },
        () => ({
          correlationId: cls.get(CLS_KEYS.CORRELATION_ID),
          locale: cls.get(CLS_KEYS.LOCALE),
        }),
      );

      expect(normalized).toEqual({
        correlationId: 'corr-worker-trimmed',
        locale: 'en',
      });

      const degraded = await runWithAsyncContext(
        cls,
        {
          correlationId: '   ',
          locale: 'fr-FR',
        },
        () => ({
          correlationId: cls.get(CLS_KEYS.CORRELATION_ID),
          locale: cls.get(CLS_KEYS.LOCALE),
        }),
      );

      expect(degraded.correlationId).toMatch(UUID_V4_REGEX);
      expect(degraded.locale).toBe('vi');

      const nullDegraded = await runWithAsyncContext(
        cls,
        {
          correlationId: null,
          locale: null,
        },
        () => ({
          correlationId: cls.get(CLS_KEYS.CORRELATION_ID),
          locale: cls.get(CLS_KEYS.LOCALE),
        }),
      );

      expect(nullDegraded.correlationId).toMatch(UUID_V4_REGEX);
      expect(nullDegraded.locale).toBe('vi');
    });

    it('giữ cô lập từng cặp { correlationId, locale } khi chạy nhiều job bất đồng bộ song song', async () => {
      const jobs = [
        { correlationId: 'job-vi-1', locale: 'vi', delayMs: 15 },
        { correlationId: 'job-en-2', locale: 'en-US', delayMs: 5 },
        { correlationId: 'job-fallback-3', locale: 'ja-JP', delayMs: 10 },
        { correlationId: 'job-en-4', locale: 'EN_gb', delayMs: 2 },
      ] as const;

      const observed = await Promise.all(
        jobs.map((job) =>
          runWithAsyncContext(
            cls,
            {
              correlationId: job.correlationId,
              locale: job.locale,
            },
            async () => {
              await new Promise((resolve) => setTimeout(resolve, job.delayMs));
              return {
                correlationId: cls.get(CLS_KEYS.CORRELATION_ID),
                locale: cls.get(CLS_KEYS.LOCALE),
              };
            },
          ),
        ),
      );

      expect(observed).toEqual([
        { correlationId: 'job-vi-1', locale: 'vi' },
        { correlationId: 'job-en-2', locale: 'en' },
        { correlationId: 'job-fallback-3', locale: 'vi' },
        { correlationId: 'job-en-4', locale: 'en' },
      ]);
    });
  });
});
