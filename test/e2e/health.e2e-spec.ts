import { COMMON_ERROR_CODES, HTTP_HEADERS } from '@libs/common';
import { type AppConfig, appConfig } from '@libs/config';
import request from 'supertest';
import { AdminApiModule } from '../../apps/admin-api/src/admin-api.module';
import { ClientApiModule } from '../../apps/client-api/src/client-api.module';
import { SellerApiModule } from '../../apps/seller-api/src/seller-api.module';
import { countByStatus, runConcurrent } from '../helpers/concurrency';
import { type TestAppContext, createTestApp } from '../helpers/create-test-app';
import { cleanTestState } from '../helpers/db-cleaner';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('Health & HTTP Foundation (Behavioral E2E)', () => {
  let clientCtx: TestAppContext;
  let sellerCtx: TestAppContext;
  let adminCtx: TestAppContext;

  beforeAll(async () => {
    clientCtx = await createTestApp(ClientApiModule);
    sellerCtx = await createTestApp(SellerApiModule);
    adminCtx = await createTestApp(AdminApiModule);
  });

  beforeEach(async () => {
    await cleanTestState(clientCtx);
  });

  afterAll(async () => {
    await Promise.all([clientCtx?.close(), sellerCtx?.close(), adminCtx?.close()]);
  });

  describe('Client API — GET /v1/health', () => {
    it('trả 200 kèm trạng thái kết nối thật của PostgreSQL, Redis & RabbitMQ trong envelope chuẩn và gắn x-correlation-id', async () => {
      const response = await request(clientCtx.httpServer).get('/v1/health').expect(200);

      expect(response.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
      expect(response.body).toEqual({
        success: true,
        data: {
          status: 'ok',
          service: 'client-api',
          timestamp: expect.any(String) as string,
          checks: {
            database: 'up',
            redis: 'up',
            rabbitmq: 'up',
          },
        },
      });
    });

    it('cô lập CLS context chuẩn xác khi xử lý 10 request đồng thời (mỗi response nhận x-correlation-id riêng và checks.rabbitmq === "up")', async () => {
      const { fulfilled, rejected } = await runConcurrent(10, () =>
        request(clientCtx.httpServer).get('/v1/health'),
      );

      expect(rejected).toHaveLength(0);
      expect(countByStatus(fulfilled)).toEqual({ 200: 10 });

      const correlationIds = new Set(
        fulfilled.map((res) => res.headers[HTTP_HEADERS.CORRELATION_ID]),
      );
      expect(correlationIds.size).toBe(10);

      for (const res of fulfilled) {
        expect(res.body).toMatchObject({
          success: true,
          data: {
            status: 'ok',
            checks: {
              database: 'up',
              redis: 'up',
              rabbitmq: 'up',
            },
          },
        });
      }
    });

    it('trả 404 ROUTE_NOT_FOUND theo đúng chuẩn lỗi đối xứng khi gọi đường dẫn không tồn tại', async () => {
      const response = await request(clientCtx.httpServer)
        .get('/v1/route-khong-ton-tai')
        .expect(404);

      expect(response.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
      expect(response.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');
      expect(response.body).toEqual({
        success: false,
        error: {
          code: COMMON_ERROR_CODES.ROUTE_NOT_FOUND,
          message: 'Đường dẫn yêu cầu không tồn tại',
        },
      });
    });
  });

  describe('Seller API — GET /v1/health & CORS Isolation', () => {
    it('trả 200 độc lập trên cổng Seller API với định danh service là seller-api (checks.rabbitmq === "up") và cô lập CORS riêng khỏi Client API', async () => {
      const config = sellerCtx.app.get<AppConfig>(appConfig.KEY);
      const sellerOrigin = config.sellerCorsOrigins[0] ?? 'http://localhost:5175';
      const buyerOrigin = config.clientCorsOrigins[0] ?? 'http://localhost:5173';

      const allowedRes = await request(sellerCtx.httpServer)
        .get('/v1/health')
        .set('Origin', sellerOrigin)
        .expect(200);

      expect(allowedRes.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
      expect(allowedRes.headers[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('vi');
      expect(allowedRes.headers['access-control-allow-origin']).toBe(sellerOrigin);
      expect(allowedRes.body).toEqual({
        success: true,
        data: {
          status: 'ok',
          service: 'seller-api',
          timestamp: expect.any(String) as string,
          checks: {
            database: 'up',
            redis: 'up',
            rabbitmq: 'up',
          },
        },
      });

      const rejectedCrossSurfaceRes = await request(sellerCtx.httpServer)
        .get('/v1/health')
        .set('Origin', buyerOrigin)
        .expect(200);
      expect(rejectedCrossSurfaceRes.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('Admin API — GET /v1/health', () => {
    it('trả 200 độc lập trên cổng Admin API với định danh service là admin-api và checks.rabbitmq === "up"', async () => {
      const response = await request(adminCtx.httpServer).get('/v1/health').expect(200);

      expect(response.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
      expect(response.body).toEqual({
        success: true,
        data: {
          status: 'ok',
          service: 'admin-api',
          timestamp: expect.any(String) as string,
          checks: {
            database: 'up',
            redis: 'up',
            rabbitmq: 'up',
          },
        },
      });
    });
  });
});

describe('Health Degraded Readiness — RabbitMQ Disconnected (Behavioral E2E)', () => {
  let isolatedCtx: TestAppContext;

  beforeAll(async () => {
    isolatedCtx = await createTestApp(ClientApiModule);
  });

  afterAll(async () => {
    await isolatedCtx?.close();
  });

  it('trả 503 Service Unavailable với status "degraded" và checks.rabbitmq === "down" khi kết nối RabbitMQ của instance bị ngắt', async () => {
    expect(isolatedCtx.queueService).toBeDefined();
    await isolatedCtx.queueService!.shutdown();

    const response = await request(isolatedCtx.httpServer).get('/v1/health').expect(503);

    expect(response.headers[HTTP_HEADERS.CORRELATION_ID]).toMatch(UUID_V4_REGEX);
    expect(response.body).toEqual({
      success: true,
      data: {
        status: 'degraded',
        service: 'client-api',
        timestamp: expect.any(String) as string,
        checks: {
          database: 'up',
          redis: 'up',
          rabbitmq: 'down',
        },
      },
    });
  });
});
