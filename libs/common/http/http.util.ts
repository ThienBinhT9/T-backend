import helmet from '@fastify/helmet';
import { VersioningType } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { HTTP_HEADERS } from './http.constant';

export interface ConfigureHttpAppOptions {
  readonly isProduction: boolean;
  readonly corsOrigins: string[];
}

/**
 * Cấu hình tầng HTTP Fastify dùng chung cho cả Server thật (`client-api`, `seller-api`, `admin-api`)
 * lẫn môi trường kiểm thử tích hợp (`createTestApp`), đảm bảo tính đồng nhất 100%.
 */
export async function configureHttpApp(
  app: NestFastifyApplication,
  options: ConfigureHttpAppOptions,
): Promise<void> {
  // Bảo vệ HTTP Security Headers (bật CSP chặt trên Production, nới nhẹ ở Dev/Test để Swagger UI tải được)
  await app.register(helmet, {
    contentSecurityPolicy: options.isProduction ? undefined : false,
  });

  // Chỉ cho phép đúng danh sách tên miền FE gọi API, cho phép gửi x-locale và đọc x-correlation-id / content-language
  app.enableCors({
    origin: options.corsOrigins,
    credentials: true,
    allowedHeaders: [
      'accept',
      'content-type',
      'authorization',
      HTTP_HEADERS.ACCEPT_LANGUAGE,
      HTTP_HEADERS.LOCALE,
      HTTP_HEADERS.CORRELATION_ID,
    ],
    exposedHeaders: [HTTP_HEADERS.CORRELATION_ID, HTTP_HEADERS.CONTENT_LANGUAGE],
  });

  // Đánh phiên bản đường dẫn (/v1/...) mặc định cho toàn bộ HTTP endpoints
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });

  // Đóng kết nối DB/Redis và chờ xử lý nốt request đang dở trước khi tắt tiến trình
  app.enableShutdownHooks();
}
