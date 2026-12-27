import {
  type ApiErrorResponse,
  type AppClsStore,
  AppI18nModule,
  CLS_KEYS,
  COMMON_ERROR_CODES,
  ClsService,
  type DomainErrorDefinition,
  DomainException,
  ERROR_CATEGORIES,
  HTTP_HEADERS,
  I18nService,
  type SupportedLocale,
  ZodValidationPipe,
  createAsyncContextEnvelope,
  createZodDto,
  runWithAsyncContext,
} from '@libs/common';
import { type AppConfig, appConfig } from '@libs/config';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  type INestApplicationContext,
  Module,
  Param,
  Post,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { z } from 'zod';
import { AdminApiModule } from '../../apps/admin-api/src/admin-api.module';
import { ClientApiModule } from '../../apps/client-api/src/client-api.module';
import { SellerApiModule } from '../../apps/seller-api/src/seller-api.module';
import { WorkerModule } from '../../apps/worker/src/worker.module';
import { countByStatus, runConcurrent } from '../helpers/concurrency';
import { type TestAppContext, createTestApp } from '../helpers/create-test-app';
import { cleanTestState } from '../helpers/db-cleaner';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ProbeCreateShopSchema = z.strictObject({
  email: z.email(),
  name: z.string().trim().min(3),
  slug: z
    .string()
    .min(3)
    .refine((val) => val !== 'admin', {
      params: {
        i18nKey: 'probe:validation.reservedSlug',
        i18nArgs: { slug: 'admin' },
      },
    }),
});

class ProbeCreateShopDto extends createZodDto(ProbeCreateShopSchema) {}

const PROBE_ERRORS = {
  QUOTA_EXCEEDED: {
    code: 'PROBE_SHOP_QUOTA_EXCEEDED',
    category: ERROR_CATEGORIES.BUSINESS_RULE,
    i18nKey: 'probe:errors.quotaExceeded',
    fallbackMessage: 'Shop branch quota exceeded',
  },
} as const satisfies Record<string, DomainErrorDefinition>;

@Controller('i18n-probe')
class I18nProbeController {
  constructor(private readonly i18nService: I18nService) {}

  @Post('shops')
  createShop(@Body() body: ProbeCreateShopDto) {
    return {
      locale: this.i18nService.getLocale(),
      welcome: this.i18nService.t('probe:messages.welcome', {
        args: { name: body.name },
      }),
    };
  }

  @Get('shops/:id')
  getShop(@Param('id', new ZodValidationPipe(z.uuid())) id: string) {
    return {
      id,
      locale: this.i18nService.getLocale(),
    };
  }

  @Delete('shops/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteShop(@Param('id', new ZodValidationPipe(z.uuid())) id: string): void {
    void id;
  }

  @Post('quota-error')
  triggerQuotaError() {
    throw new DomainException(PROBE_ERRORS.QUOTA_EXCEEDED, {
      i18nArgs: {
        max: 5,
        label: "Shop's & Co / Official",
      },
      metadata: {
        internalSecret: 'hidden-db-shard-token',
      },
    });
  }
}

@Module({
  imports: [
    ClientApiModule,
    AppI18nModule.forFeature('probe', {
      vi: {
        messages: {
          welcome: 'Xin chào {{name}}',
        },
        validation: {
          reservedSlug: 'Đường dẫn "{{slug}}" đã được hệ thống đặt trước',
        },
        errors: {
          quotaExceeded: 'Cửa hàng "{{label}}" chỉ được tạo tối đa {{max}} chi nhánh',
        },
      },
      en: {
        messages: {
          welcome: 'Welcome {{name}}',
        },
        validation: {
          reservedSlug: 'Slug "{{slug}}" is reserved by the system',
        },
        errors: {
          quotaExceeded: 'Store "{{label}}" can create at most {{max}} branches',
        },
      },
    }),
  ],
  controllers: [I18nProbeController],
})
class I18nProbeClientAppModule {}

describe('i18n Foundation — Multi-Surface Fastify HTTP, CORS & Worker Concurrency (Behavioral E2E)', () => {
  let clientCtx: TestAppContext;
  let sellerCtx: TestAppContext;
  let adminCtx: TestAppContext;
  let workerApp: INestApplicationContext;

  beforeAll(async () => {
    clientCtx = await createTestApp(I18nProbeClientAppModule);
    sellerCtx = await createTestApp(SellerApiModule);
    adminCtx = await createTestApp(AdminApiModule);
    workerApp = await NestFactory.createApplicationContext(WorkerModule, {
      logger: ['error'],
    });
  });

  beforeEach(async () => {
    await cleanTestState(clientCtx);
  });

  afterAll(async () => {
    await Promise.all([
      clientCtx?.close(),
      sellerCtx?.close(),
      adminCtx?.close(),
      workerApp?.close(),
    ]);
  });

  describe('Nhóm 1 — Happy Path, Thứ tự Ưu tiên Header & CORS Preflight', () => {
    it('phân giải đúng thứ tự ưu tiên x-locale > Accept-Language (RFC 9110) > vi và luôn gắn Content-Language trên response 200/201', async () => {
      const defaultRes = await request(clientCtx.httpServer).get('/v1/health').expect(200);
      expect(defaultRes.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
      expect(defaultRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');

      const explicitEnRes = await request(clientCtx.httpServer)
        .post('/v1/i18n-probe/shops')
        .set(HTTP_HEADERS.LOCALE, 'en')
        .send({
          email: 'owner@trendify.vn',
          name: '  Trendify Mall  ',
          slug: 'trendify-mall',
        })
        .expect(201);

      expect(explicitEnRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');
      expect(explicitEnRes.body).toEqual({
        success: true,
        data: {
          locale: 'en',
          welcome: 'Welcome Trendify Mall',
        },
      });

      const acceptLangEnRes = await request(clientCtx.httpServer)
        .get('/v1/health')
        .set(HTTP_HEADERS.ACCEPT_LANGUAGE, 'en-US,en;q=0.9,vi;q=0.8')
        .expect(200);
      expect(acceptLangEnRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');

      const rejectEnQZeroRes = await request(clientCtx.httpServer)
        .get('/v1/health')
        .set(HTTP_HEADERS.ACCEPT_LANGUAGE, 'en;q=0,vi;q=0.8')
        .expect(200);
      expect(rejectEnQZeroRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');

      const xLocaleOverridesAcceptRes = await request(clientCtx.httpServer)
        .get('/v1/health')
        .set(HTTP_HEADERS.LOCALE, 'vi')
        .set(HTTP_HEADERS.ACCEPT_LANGUAGE, 'en-US,en;q=1.0')
        .expect(200);
      expect(xLocaleOverridesAcceptRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');

      const noContentEnRes = await request(clientCtx.httpServer)
        .delete('/v1/i18n-probe/shops/550e8400-e29b-41d4-a716-446655440000')
        .set(HTTP_HEADERS.LOCALE, 'en')
        .expect(204);
      expect(noContentEnRes.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
      expect(noContentEnRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');
      expect(noContentEnRes.text).toBe('');
    });

    it('mở đúng CORS allowedHeaders cho x-locale và exposedHeaders cho x-correlation-id + content-language', async () => {
      const config = clientCtx.app.get<AppConfig>(appConfig.KEY);
      const allowedOrigin = config.clientCorsOrigins[0] ?? 'http://localhost:3000';

      const preflightRes = await request(clientCtx.httpServer)
        .options('/v1/health')
        .set('Origin', allowedOrigin)
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', `${HTTP_HEADERS.LOCALE},content-type`)
        .expect(204);

      const allowHeaders = (
        preflightRes.headers['access-control-allow-headers'] ?? ''
      ).toLowerCase();
      expect(allowHeaders).toContain(HTTP_HEADERS.LOCALE);

      const corsGetRes = await request(clientCtx.httpServer)
        .get('/v1/health')
        .set('Origin', allowedOrigin)
        .expect(200);

      const exposeHeaders = (
        corsGetRes.headers['access-control-expose-headers'] ?? ''
      ).toLowerCase();
      expect(exposeHeaders).toContain(HTTP_HEADERS.CORRELATION_ID);
      expect(exposeHeaders).toContain(HTTP_HEADERS.CONTENT_LANGUAGE);
    });
  });

  describe('Nhóm 2 — Validation 400 VALIDATION_FAILED Đa ngôn ngữ (@Body DTO & Inline @Param)', () => {
    it('dịch chuẩn lỗi Zod v4 (@Body DTO + custom .refine) theo vi/en nhưng giữ bất biến 100% error.code, field và code', async () => {
      const badPayload = {
        email: 'invalid-email',
        name: 'AB',
        slug: 'admin',
        injectedAdmin: true,
      };

      const viRes = await request(clientCtx.httpServer)
        .post('/v1/i18n-probe/shops')
        .set(HTTP_HEADERS.LOCALE, 'vi')
        .send(badPayload)
        .expect(400);

      const enRes = await request(clientCtx.httpServer)
        .post('/v1/i18n-probe/shops')
        .set(HTTP_HEADERS.LOCALE, 'en')
        .send(badPayload)
        .expect(400);

      expect(viRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');
      expect(enRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');

      const viBody = viRes.body as ApiErrorResponse;
      const enBody = enRes.body as ApiErrorResponse;

      expect(viBody.error.code).toBe(COMMON_ERROR_CODES.VALIDATION_FAILED);
      expect(enBody.error.code).toBe(COMMON_ERROR_CODES.VALIDATION_FAILED);
      expect(viBody.error.message).toBe('Dữ liệu đầu vào không hợp lệ');
      expect(enBody.error.message).toBe('Invalid input data');

      const viErrors = viBody.error.errors ?? [];
      const enErrors = enBody.error.errors ?? [];

      expect(enErrors.map(({ field, code }) => ({ field, code }))).toEqual(
        viErrors.map(({ field, code }) => ({ field, code })),
      );

      expect(viErrors).toEqual(
        expect.arrayContaining([
          { field: 'email', code: 'invalid_format', message: 'Địa chỉ email không hợp lệ' },
          { field: 'name', code: 'too_small', message: 'Phải có ít nhất 3 ký tự' },
          {
            field: 'slug',
            code: 'custom',
            message: 'Đường dẫn "admin" đã được hệ thống đặt trước',
          },
          {
            field: 'injectedAdmin',
            code: 'unrecognized_keys',
            message: 'Trường dữ liệu không được phép: injectedAdmin',
          },
        ]),
      );

      expect(enErrors).toEqual(
        expect.arrayContaining([
          { field: 'email', code: 'invalid_format', message: 'Invalid email address' },
          { field: 'name', code: 'too_small', message: 'Must contain at least 3 characters' },
          {
            field: 'slug',
            code: 'custom',
            message: 'Slug "admin" is reserved by the system',
          },
          {
            field: 'injectedAdmin',
            code: 'unrecognized_keys',
            message: 'Unrecognized field is not allowed: injectedAdmin',
          },
        ]),
      );
    });

    it('dịch chuẩn Tiếng Anh cho inline @Param("id", new ZodValidationPipe(z.uuid())) khi gửi x-locale: en', async () => {
      const res = await request(clientCtx.httpServer)
        .get('/v1/i18n-probe/shops/not-a-uuid')
        .set(HTTP_HEADERS.LOCALE, 'en')
        .expect(400);

      expect(res.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');
      expect(res.body).toEqual({
        success: false,
        error: {
          code: COMMON_ERROR_CODES.VALIDATION_FAILED,
          message: 'Invalid input data',
          errors: [
            {
              field: 'id',
              code: 'invalid_format',
              message: 'Invalid UUID format',
            },
          ],
        },
      });
    });
  });

  describe('Nhóm 3 — DomainException, Lỗi 404 Đa Cổng & Hạ cấp Mã Lạ', () => {
    it("dịch DomainException 422 kèm i18nArgs chứa ký tự đặc biệt (' & /) không bị HTML-escape và không rò rỉ metadata/i18nArgs", async () => {
      const viRes = await request(clientCtx.httpServer)
        .post('/v1/i18n-probe/quota-error')
        .set(HTTP_HEADERS.LOCALE, 'vi')
        .expect(422);

      const enRes = await request(clientCtx.httpServer)
        .post('/v1/i18n-probe/quota-error')
        .set(HTTP_HEADERS.LOCALE, 'en')
        .expect(422);

      expect(viRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');
      expect(viRes.body).toEqual({
        success: false,
        error: {
          code: 'PROBE_SHOP_QUOTA_EXCEEDED',
          message: 'Cửa hàng "Shop\'s & Co / Official" chỉ được tạo tối đa 5 chi nhánh',
        },
      });

      expect(enRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');
      expect(enRes.body).toEqual({
        success: false,
        error: {
          code: 'PROBE_SHOP_QUOTA_EXCEEDED',
          message: 'Store "Shop\'s & Co / Official" can create at most 5 branches',
        },
      });

      const viErrorObj = (viRes.body as ApiErrorResponse).error;
      const enErrorObj = (enRes.body as ApiErrorResponse).error;
      expect('metadata' in viErrorObj).toBe(false);
      expect('i18nArgs' in viErrorObj).toBe(false);
      expect('metadata' in enErrorObj).toBe(false);
      expect('i18nArgs' in enErrorObj).toBe(false);
    });

    it('đính kèm x-correlation-id + content-language trên 200 GET /v1/health và dịch lỗi 404 ROUTE_NOT_FOUND đồng nhất trên cả 3 cổng Client, Seller, Admin (hạ cấp fr về vi)', async () => {
      for (const ctx of [clientCtx, sellerCtx, adminCtx]) {
        const enHealth = await request(ctx.httpServer)
          .get('/v1/health')
          .set(HTTP_HEADERS.LOCALE, 'en')
          .expect(200);
        expect(enHealth.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
        expect(enHealth.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');

        const vi404 = await request(ctx.httpServer)
          .get('/v1/khong-ton-tai')
          .set(HTTP_HEADERS.LOCALE, 'vi')
          .expect(404);
        expect(vi404.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
        expect(vi404.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');
        expect((vi404.body as ApiErrorResponse).error).toEqual({
          code: COMMON_ERROR_CODES.ROUTE_NOT_FOUND,
          message: 'Đường dẫn yêu cầu không tồn tại',
        });

        const en404 = await request(ctx.httpServer)
          .get('/v1/khong-ton-tai')
          .set(HTTP_HEADERS.LOCALE, 'en')
          .expect(404);
        expect(en404.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
        expect(en404.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');
        expect((en404.body as ApiErrorResponse).error).toEqual({
          code: COMMON_ERROR_CODES.ROUTE_NOT_FOUND,
          message: 'The requested route was not found',
        });
      }

      const fallbackFrHealth = await request(clientCtx.httpServer)
        .get('/v1/health')
        .set(HTTP_HEADERS.LOCALE, 'fr')
        .expect(200);
      expect(fallbackFrHealth.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');

      const fallbackFrError = await request(clientCtx.httpServer)
        .post('/v1/i18n-probe/quota-error')
        .set(HTTP_HEADERS.LOCALE, 'fr')
        .expect(422);
      expect(fallbackFrError.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');
      expect((fallbackFrError.body as ApiErrorResponse).error.message).toBe(
        'Cửa hàng "Shop\'s & Co / Official" chỉ được tạo tối đa 5 chi nhánh',
      );
    });
  });

  describe('Nhóm 4 — Xung đột Tải Đồng thời (CLS Isolation) trên HTTP & WorkerModule', () => {
    it('bắn đồng thời 20 HTTP requests đan xen 10 vi (chẵn) + 10 en (lẻ): 0 nhiễm chéo ngôn ngữ và 20 x-correlation-id độc lập', async () => {
      const { fulfilled, rejected } = await runConcurrent(20, async (index) => {
        const requestedLocale: SupportedLocale = index % 2 === 0 ? 'vi' : 'en';
        const response = await request(clientCtx.httpServer)
          .post('/v1/i18n-probe/quota-error')
          .set(HTTP_HEADERS.LOCALE, requestedLocale);
        return { index, requestedLocale, response };
      });

      expect(rejected).toHaveLength(0);
      expect(countByStatus(fulfilled.map((item) => item.response))).toEqual({ 422: 20 });

      const correlationIds = new Set(
        fulfilled.map((item) => item.response.headers[HTTP_HEADERS.CORRELATION_ID]),
      );
      expect(correlationIds.size).toBe(20);

      for (const { requestedLocale, response } of fulfilled) {
        const body = response.body as ApiErrorResponse;
        expect(response.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe(requestedLocale);
        expect(body.error.code).toBe('PROBE_SHOP_QUOTA_EXCEEDED');
        expect(body.error.message).toBe(
          requestedLocale === 'vi'
            ? 'Cửa hàng "Shop\'s & Co / Official" chỉ được tạo tối đa 5 chi nhánh'
            : 'Store "Shop\'s & Co / Official" can create at most 5 branches',
        );
      }
    });

    it('chạy đồng thời 20 background jobs qua runWithAsyncContext trên WorkerModule thật đan xen vi, en và mã lạ fr mà không nhiễm chéo CLS', async () => {
      const workerCls = workerApp.get<ClsService<AppClsStore>>(ClsService);
      const workerI18n = workerApp.get(I18nService);

      const jobResults = await Promise.all(
        Array.from({ length: 20 }, (_, idx) => {
          const rawLocale =
            idx % 3 === 0 ? 'vi' : idx % 3 === 1 ? 'en' : ('fr' as unknown as SupportedLocale);
          const expectedLocale: SupportedLocale = idx % 3 === 1 ? 'en' : 'vi';

          const envelope = createAsyncContextEnvelope(
            { jobIndex: idx },
            {
              correlationId: `worker-job-${idx}`,
              locale: rawLocale,
            },
          );

          return runWithAsyncContext(workerCls, envelope, async () => {
            await new Promise((resolve) => setTimeout(resolve, (idx % 5) * 4));
            return {
              idx,
              expectedLocale,
              observedCorrelationId: workerCls.get(CLS_KEYS.CORRELATION_ID),
              observedLocale: workerI18n.getLocale(),
              translatedMessage: workerI18n.t('common:errors.UNAUTHORIZED'),
            };
          });
        }),
      );

      for (const res of jobResults) {
        expect(res.observedCorrelationId).toBe(`worker-job-${res.idx}`);
        expect(res.observedLocale).toBe(res.expectedLocale);
        expect(res.translatedMessage).toBe(
          res.expectedLocale === 'vi'
            ? 'Vui lòng đăng nhập để tiếp tục'
            : 'Authentication is required to continue',
        );
      }
    });
  });
});
