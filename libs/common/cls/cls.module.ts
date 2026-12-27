import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DynamicModule, Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { HTTP_HEADERS } from '../http/http.constant';
import { resolveLocaleFromHeaders } from '../i18n/i18n.util';
import { CLS_KEYS } from './cls.store';

@Module({})
export class AppClsModule {
  /**
   * Dùng cho các cổng HTTP đón khách trực tiếp (client-api, seller-api, admin-api):
   * - BE luôn tự sinh mới 100% correlationId (không tin header từ Public Client).
   * - Phân giải locale đúng 1 lần duy nhất tại cửa ngõ CLS (x-locale -> Accept-Language -> vi).
   * - Gắn trả về đồng thời x-correlation-id và Content-Language trong Response Header.
   */
  static forHttp(): DynamicModule {
    return {
      module: AppClsModule,
      imports: [
        ClsModule.forRoot({
          global: true,
          middleware: {
            mount: true,
            generateId: true,
            idGenerator: () => randomUUID(),
            setup: (cls, req: IncomingMessage, res: ServerResponse) => {
              const correlationId = cls.getId();
              const locale = resolveLocaleFromHeaders(req.headers);

              cls.set(CLS_KEYS.CORRELATION_ID, correlationId);
              cls.set(CLS_KEYS.LOCALE, locale);

              if (typeof res?.setHeader === 'function') {
                res.setHeader(HTTP_HEADERS.CORRELATION_ID, correlationId);
                res.setHeader(HTTP_HEADERS.CONTENT_LANGUAGE, locale);
              }
            },
          },
        }),
      ],
      exports: [ClsModule],
    };
  }

  /**
   * Dùng cho tiến trình chạy ngầm (worker):
   * Không gắn HTTP middleware; mỗi job Consumer sẽ nhận tiếp correlationId & locale nội bộ qua runWithAsyncContext(...).
   */
  static forWorker(): DynamicModule {
    return {
      module: AppClsModule,
      imports: [
        ClsModule.forRoot({
          global: true,
        }),
      ],
      exports: [ClsModule],
    };
  }
}
