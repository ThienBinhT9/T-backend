import { URL } from 'node:url';
import { z } from 'zod';

function isValidAmqpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (
      (parsed.protocol !== 'amqp:' && parsed.protocol !== 'amqps:') ||
      parsed.hostname.trim().length === 0 ||
      parsed.hash.length > 0
    ) {
      return false;
    }

    if (parsed.pathname.length > 1) {
      decodeURIComponent(parsed.pathname.slice(1));
    }

    return true;
  } catch {
    return false;
  }
}

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_VERSION: z.string().min(1).optional(),

  // Cổng lắng nghe HTTP riêng cho từng ứng dụng
  CLIENT_API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  ADMIN_API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  SELLER_API_PORT: z.coerce.number().int().min(1).max(65535).default(3002),

  // Danh sách tên miền FE được phép gọi API (ngăn cách bởi dấu phẩy)
  CLIENT_CORS_ORIGINS: z.string().default('http://localhost:5173'),
  ADMIN_CORS_ORIGINS: z.string().default('http://localhost:5174'),
  SELLER_CORS_ORIGINS: z.string().default('http://localhost:5175'),

  // Chuỗi kết nối hạ tầng bắt buộc
  DATABASE_URL: z.string().min(1, 'DATABASE_URL không được để trống'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(15),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).default(5000),

  REDIS_URL: z.string().min(1, 'REDIS_URL không được để trống'),
  REDIS_KEY_PREFIX: z.string().default('trendify:'),
  REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).default(5000),

  RABBITMQ_URL: z
    .string()
    .min(1, 'RABBITMQ_URL không được để trống')
    .refine(
      isValidAmqpUrl,
      'RABBITMQ_URL phải là URL hợp lệ dùng giao thức amqp:// hoặc amqps://, không chứa #fragment hoặc mã hóa % lỗi',
    ),
  RABBITMQ_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
  RABBITMQ_HEARTBEAT_SECONDS: z.coerce.number().int().min(5).max(300).default(30),
  RABBITMQ_PREFETCH_COUNT: z.coerce.number().int().min(1).max(1000).default(10),
  RABBITMQ_PUBLISH_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
  RABBITMQ_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(10000),
  RABBITMQ_RECONNECT_INITIAL_DELAY_MS: z.coerce.number().int().min(100).max(30000).default(1000),
  RABBITMQ_RECONNECT_MAX_DELAY_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
});

export type EnvVars = z.infer<typeof envSchema>;

export function validateEnv(rawConfig: Record<string, unknown>): EnvVars {
  const result = envSchema.safeParse(rawConfig);

  if (!result.success) {
    const formattedErrors = z.prettifyError(result.error);
    throw new Error(`Invalid environment variables:\n${formattedErrors}`);
  }

  return result.data;
}
