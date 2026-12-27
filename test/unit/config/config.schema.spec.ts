import { appConfig, rabbitmqConfig, validateEnv } from '@libs/config';

const BASE_REQUIRED_ENV = {
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/trendify_test',
  REDIS_URL: 'redis://localhost:6379/1',
  RABBITMQ_URL: 'amqp://trendify:trendify@localhost:5672',
};

const MANAGED_ENV_KEYS = [
  'CLIENT_API_PORT',
  'ADMIN_API_PORT',
  'SELLER_API_PORT',
  'CLIENT_CORS_ORIGINS',
  'ADMIN_CORS_ORIGINS',
  'SELLER_CORS_ORIGINS',
  'RABBITMQ_URL',
  'RABBITMQ_CONNECT_TIMEOUT_MS',
  'RABBITMQ_HEARTBEAT_SECONDS',
  'RABBITMQ_PREFETCH_COUNT',
  'RABBITMQ_PUBLISH_TIMEOUT_MS',
  'RABBITMQ_SHUTDOWN_TIMEOUT_MS',
  'RABBITMQ_RECONNECT_INITIAL_DELAY_MS',
  'RABBITMQ_RECONNECT_MAX_DELAY_MS',
] as const;

describe('validateEnv, appConfig & rabbitmqConfig — Environment Schema & Defaults (Pure Unit)', () => {
  const savedEnv: Partial<Record<(typeof MANAGED_ENV_KEYS)[number], string | undefined>> = {};

  beforeEach(() => {
    for (const key of MANAGED_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of MANAGED_ENV_KEYS) {
      const original = savedEnv[key];
      if (original === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original;
      }
    }
  });

  it('đồng bộ 1-1 cổng và CORS mặc định giữa validateEnv và appConfig() cho cả 3 bề mặt HTTP khi biến env vắng mặt', () => {
    const parsed = validateEnv({ ...BASE_REQUIRED_ENV });
    const resolvedApp = appConfig();

    expect(parsed.CLIENT_API_PORT).toBe(3000);
    expect(parsed.ADMIN_API_PORT).toBe(3001);
    expect(parsed.SELLER_API_PORT).toBe(3002);
    expect(resolvedApp.clientApiPort).toBe(parsed.CLIENT_API_PORT);
    expect(resolvedApp.adminApiPort).toBe(parsed.ADMIN_API_PORT);
    expect(resolvedApp.sellerApiPort).toBe(parsed.SELLER_API_PORT);

    expect(parsed.CLIENT_CORS_ORIGINS).toBe('http://localhost:5173');
    expect(parsed.ADMIN_CORS_ORIGINS).toBe('http://localhost:5174');
    expect(parsed.SELLER_CORS_ORIGINS).toBe('http://localhost:5175');
    expect(resolvedApp.clientCorsOrigins).toEqual([parsed.CLIENT_CORS_ORIGINS]);
    expect(resolvedApp.adminCorsOrigins).toEqual([parsed.ADMIN_CORS_ORIGINS]);
    expect(resolvedApp.sellerCorsOrigins).toEqual([parsed.SELLER_CORS_ORIGINS]);
  });

  it('phân tách chính xác danh sách đa tên miền SELLER_CORS_ORIGINS và chặn ĐỎ cổng SELLER_API_PORT sai biên hoặc phi số nguyên', () => {
    process.env.SELLER_API_PORT = '4002';
    process.env.SELLER_CORS_ORIGINS = ' https://seller.trendify.vn , https://shop.trendify.vn , ';

    const validCustom = validateEnv({
      ...BASE_REQUIRED_ENV,
      SELLER_API_PORT: process.env.SELLER_API_PORT,
      SELLER_CORS_ORIGINS: process.env.SELLER_CORS_ORIGINS,
    });
    const resolvedCustomApp = appConfig();

    expect(validCustom.SELLER_API_PORT).toBe(4002);
    expect(resolvedCustomApp.sellerApiPort).toBe(4002);
    expect(resolvedCustomApp.sellerCorsOrigins).toEqual([
      'https://seller.trendify.vn',
      'https://shop.trendify.vn',
    ]);

    for (const invalidPort of ['0', '70000', '3002.5', 'abc']) {
      expect(() =>
        validateEnv({
          ...BASE_REQUIRED_ENV,
          SELLER_API_PORT: invalidPort,
        }),
      ).toThrow(/Invalid environment variables/);
    }
  });

  it('đồng bộ 1-1 toàn bộ giá trị mặc định nhóm RABBITMQ_* giữa validateEnv và rabbitmqConfig() kèm phân giải vhost mặc định "/"', () => {
    process.env.RABBITMQ_URL = BASE_REQUIRED_ENV.RABBITMQ_URL;

    const parsed = validateEnv({ ...BASE_REQUIRED_ENV });
    const resolvedMq = rabbitmqConfig();

    expect(parsed.RABBITMQ_URL).toBe(BASE_REQUIRED_ENV.RABBITMQ_URL);
    expect(parsed.RABBITMQ_CONNECT_TIMEOUT_MS).toBe(5000);
    expect(parsed.RABBITMQ_HEARTBEAT_SECONDS).toBe(30);
    expect(parsed.RABBITMQ_PREFETCH_COUNT).toBe(10);
    expect(parsed.RABBITMQ_PUBLISH_TIMEOUT_MS).toBe(5000);
    expect(parsed.RABBITMQ_SHUTDOWN_TIMEOUT_MS).toBe(10000);
    expect(parsed.RABBITMQ_RECONNECT_INITIAL_DELAY_MS).toBe(1000);
    expect(parsed.RABBITMQ_RECONNECT_MAX_DELAY_MS).toBe(30000);

    expect(resolvedMq).toEqual({
      url: parsed.RABBITMQ_URL,
      vhost: '/',
      connectTimeoutMs: parsed.RABBITMQ_CONNECT_TIMEOUT_MS,
      heartbeatSeconds: parsed.RABBITMQ_HEARTBEAT_SECONDS,
      prefetchCount: parsed.RABBITMQ_PREFETCH_COUNT,
      publishTimeoutMs: parsed.RABBITMQ_PUBLISH_TIMEOUT_MS,
      shutdownTimeoutMs: parsed.RABBITMQ_SHUTDOWN_TIMEOUT_MS,
      reconnectInitialDelayMs: parsed.RABBITMQ_RECONNECT_INITIAL_DELAY_MS,
      reconnectMaxDelayMs: parsed.RABBITMQ_RECONNECT_MAX_DELAY_MS,
    });
  });

  it('phân giải chuẩn xác các biến thể vhost trong rabbitmqConfig() (amqps://, /trendify_test, /%2F, /%2Ftrendify_test) và nhận cấu hình tinh chỉnh', () => {
    const customEnv = {
      ...BASE_REQUIRED_ENV,
      RABBITMQ_URL: 'amqps://trendify:secret@mq.trendify.vn:5671/trendify_test?heartbeat=45',
      RABBITMQ_CONNECT_TIMEOUT_MS: '8000',
      RABBITMQ_HEARTBEAT_SECONDS: '45',
      RABBITMQ_PREFETCH_COUNT: '25',
      RABBITMQ_PUBLISH_TIMEOUT_MS: '6000',
      RABBITMQ_SHUTDOWN_TIMEOUT_MS: '15000',
      RABBITMQ_RECONNECT_INITIAL_DELAY_MS: '500',
      RABBITMQ_RECONNECT_MAX_DELAY_MS: '60000',
    };

    Object.assign(process.env, customEnv);
    const parsed = validateEnv(customEnv);
    const resolvedMq = rabbitmqConfig();

    expect(resolvedMq).toEqual({
      url: customEnv.RABBITMQ_URL,
      vhost: 'trendify_test',
      connectTimeoutMs: parsed.RABBITMQ_CONNECT_TIMEOUT_MS,
      heartbeatSeconds: parsed.RABBITMQ_HEARTBEAT_SECONDS,
      prefetchCount: parsed.RABBITMQ_PREFETCH_COUNT,
      publishTimeoutMs: parsed.RABBITMQ_PUBLISH_TIMEOUT_MS,
      shutdownTimeoutMs: parsed.RABBITMQ_SHUTDOWN_TIMEOUT_MS,
      reconnectInitialDelayMs: parsed.RABBITMQ_RECONNECT_INITIAL_DELAY_MS,
      reconnectMaxDelayMs: parsed.RABBITMQ_RECONNECT_MAX_DELAY_MS,
    });

    process.env.RABBITMQ_URL = 'amqp://trendify:trendify@localhost:5672/%2F';
    expect(rabbitmqConfig()).toMatchObject({ vhost: '/' });

    process.env.RABBITMQ_URL = 'amqp://trendify:trendify@localhost:5672/%2Ftrendify_test';
    expect(rabbitmqConfig()).toMatchObject({ vhost: '/trendify_test' });
  });

  it('từ chối RABBITMQ_URL sai giao thức/rỗng/thiếu hostname/dính #fragment/lỗi mã hóa % và từ chối tham số RABBITMQ_* vượt biên hoặc chuỗi rỗng', () => {
    const invalidUrls = [
      '',
      'not-a-url',
      'http://localhost:5672',
      'https://localhost:5672',
      'redis://localhost:6379',
      'amqp:///trendify_test',
      'amqp://trendify:trendify@localhost:5672/%2_test',
      'amqp://trendify:trendify@localhost:5672/my#vhost_test',
    ];

    for (const invalidUrl of invalidUrls) {
      expect(() =>
        validateEnv({
          ...BASE_REQUIRED_ENV,
          RABBITMQ_URL: invalidUrl,
        }),
      ).toThrow(/Invalid environment variables/);
    }

    const invalidNumericCases: ReadonlyArray<Record<string, string>> = [
      { RABBITMQ_CONNECT_TIMEOUT_MS: '999' },
      { RABBITMQ_CONNECT_TIMEOUT_MS: '60001' },
      { RABBITMQ_CONNECT_TIMEOUT_MS: '' },
      { RABBITMQ_CONNECT_TIMEOUT_MS: '   ' },
      { RABBITMQ_CONNECT_TIMEOUT_MS: '5000.5' },
      { RABBITMQ_CONNECT_TIMEOUT_MS: 'abc' },
      { RABBITMQ_HEARTBEAT_SECONDS: '2' },
      { RABBITMQ_HEARTBEAT_SECONDS: '301' },
      { RABBITMQ_HEARTBEAT_SECONDS: '' },
      { RABBITMQ_PREFETCH_COUNT: '0' },
      { RABBITMQ_PREFETCH_COUNT: '1001' },
      { RABBITMQ_PREFETCH_COUNT: '15.5' },
      { RABBITMQ_PREFETCH_COUNT: '   ' },
      { RABBITMQ_PUBLISH_TIMEOUT_MS: '999' },
      { RABBITMQ_PUBLISH_TIMEOUT_MS: '60001' },
      { RABBITMQ_SHUTDOWN_TIMEOUT_MS: '999' },
      { RABBITMQ_SHUTDOWN_TIMEOUT_MS: '120001' },
      { RABBITMQ_RECONNECT_INITIAL_DELAY_MS: '99' },
      { RABBITMQ_RECONNECT_INITIAL_DELAY_MS: '30001' },
      { RABBITMQ_RECONNECT_MAX_DELAY_MS: '999' },
      { RABBITMQ_RECONNECT_MAX_DELAY_MS: '120001' },
    ];

    for (const invalidOverride of invalidNumericCases) {
      expect(() =>
        validateEnv({
          ...BASE_REQUIRED_ENV,
          ...invalidOverride,
        }),
      ).toThrow(/Invalid environment variables/);
    }

    // Xác nhận rabbitmqConfig() fallback về mặc định an toàn thay vì ép Number("") === 0 khi env mang chuỗi rỗng/khoảng trắng
    process.env.RABBITMQ_URL = BASE_REQUIRED_ENV.RABBITMQ_URL;
    process.env.RABBITMQ_CONNECT_TIMEOUT_MS = '';
    process.env.RABBITMQ_HEARTBEAT_SECONDS = '   ';
    process.env.RABBITMQ_PREFETCH_COUNT = 'abc';

    expect(rabbitmqConfig()).toMatchObject({
      connectTimeoutMs: 5000,
      heartbeatSeconds: 30,
      prefetchCount: 10,
    });
  });
});
