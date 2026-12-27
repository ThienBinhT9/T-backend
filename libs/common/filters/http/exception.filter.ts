import { randomUUID } from 'node:crypto';
import { type AppConfig, appConfig } from '@libs/config';
import { ArgumentsHost, Catch, ExceptionFilter, Inject, Logger, Optional } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ClsService } from 'nestjs-cls';
import { AppClsStore, CLS_KEYS } from '../../cls/cls.store';
import { HTTP_HEADERS } from '../../http/http.constant';
import { I18nService, translateWithCoreI18n } from '../../i18n/i18n.service';
import { isSupportedLocale, resolveLocaleFromHeaders } from '../../i18n/i18n.util';
import { mapExceptionToHttpError } from './exception.mapper';

/**
 * Bộ bắt lỗi toàn cục dành riêng cho giao thức HTTP (client-api, seller-api, admin-api).
 * Chuyển đổi mọi exception thành chuẩn JSON `{ success: false, error: { ... } }` đã dịch theo ngôn ngữ request.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  constructor(
    private readonly cls: ClsService<AppClsStore>,
    @Inject(appConfig.KEY) private readonly config: AppConfig,
    @Optional() private readonly i18nService?: I18nService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const httpCtx = host.switchToHttp();

    const request = httpCtx.getRequest<FastifyRequest>();
    const reply = httpCtx.getResponse<FastifyReply>();

    const correlationId = this.cls.get(CLS_KEYS.CORRELATION_ID) ?? randomUUID();
    const clsLocale = this.cls.get(CLS_KEYS.LOCALE);
    const locale = isSupportedLocale(clsLocale)
      ? clsLocale
      : resolveLocaleFromHeaders(request.headers);

    const { status, body } = mapExceptionToHttpError(exception, {
      isProduction: this.config.isProduction,
      locale,
      translate: (key, opts) =>
        this.i18nService ? this.i18nService.t(key, opts) : translateWithCoreI18n(key, opts),
    });

    if (status >= 500) {
      this.logger.error(
        `[${correlationId}] ${request.method} ${request.url} -> ${status} (${body.error.code})`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    reply.header(HTTP_HEADERS.CORRELATION_ID, correlationId);
    reply.header(HTTP_HEADERS.CONTENT_LANGUAGE, locale);

    void reply.status(status).send(body);
  }
}
