export { HTTP_HEADERS } from './http/http.constant';

export { AppClsModule } from './cls/cls.module';
export { CLS_KEYS } from './cls/cls.store';
export type { AppClsStore, AsyncContextEnvelope, CreateAsyncContextOptions } from './cls/cls.store';
export { createAsyncContextEnvelope, runWithAsyncContext } from './cls/cls.util';
export { ClsService } from 'nestjs-cls';

export { DEFAULT_LOCALE, I18N_NAMESPACES, SUPPORTED_LOCALES } from './i18n/i18n.constant';
export type { SupportedLocale } from './i18n/i18n.constant';
export { AppI18nModule } from './i18n/i18n.module';
export {
  I18nService,
  hasCoreI18nKey,
  registerLocaleNamespace,
  translateWithCoreI18n,
} from './i18n/i18n.service';
export type {
  I18nInterpolationArgs,
  LocaleResourceBundle,
  LocaleResourceMap,
  TranslateFn,
  TranslateOptions,
} from './i18n/i18n.type';
export {
  ensureSupportedLocale,
  isSupportedLocale,
  normalizeLocaleTag,
  parseAcceptLanguage,
  resolveLocaleFromHeaders,
} from './i18n/i18n.util';

export { DomainException } from './exceptions/classes/domain.exception';
export { ValidationException } from './exceptions/classes/validation.exception';
export { COMMON_ERROR_CODES, ERROR_CATEGORIES } from './exceptions/exception.constant';
export type { CommonErrorCode, ErrorCategory } from './exceptions/exception.constant';
export type {
  ApiErrorDetail,
  ApiErrorResponse,
  DomainErrorDefinition,
  DomainExceptionOptions,
  FieldError,
} from './exceptions/exception.type';

export { HttpExceptionFilter } from './filters/http/exception.filter';
export { mapExceptionToHttpError } from './filters/http/exception.mapper';
export type { HttpErrorResult } from './filters/http/exception.mapper';

export { RAW_RESPONSE_KEY, RawResponse } from './interceptors/response/response.decorator';
export { ResponseInterceptor } from './interceptors/response/response.interceptor';
export type { ApiSuccessResponse } from './interceptors/response/response.type';

export { ZodValidationPipe, createZodDto } from './pipes/validation.pipe';
export type { ZodDtoClass } from './pipes/validation.pipe';

export { configureHttpApp } from './http/http.util';
export type { ConfigureHttpAppOptions } from './http/http.util';
