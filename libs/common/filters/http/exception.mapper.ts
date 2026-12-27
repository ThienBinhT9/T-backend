import { HttpException, HttpStatus } from '@nestjs/common';
import { DomainException } from '../../exceptions/classes/domain.exception';
import { ValidationException } from '../../exceptions/classes/validation.exception';
import {
  COMMON_ERROR_CODES,
  type CommonErrorCode,
  ERROR_CATEGORIES,
  type ErrorCategory,
} from '../../exceptions/exception.constant';
import type { ApiErrorResponse, FieldError } from '../../exceptions/exception.type';
import { DEFAULT_LOCALE, type SupportedLocale } from '../../i18n/i18n.constant';
import { translateWithCoreI18n } from '../../i18n/i18n.service';
import type { TranslateFn } from '../../i18n/i18n.type';
import { ensureSupportedLocale } from '../../i18n/i18n.util';

const HTTP_STATUS_BY_CATEGORY: Record<ErrorCategory, HttpStatus> = {
  [ERROR_CATEGORIES.UNAUTHORIZED]: HttpStatus.UNAUTHORIZED,
  [ERROR_CATEGORIES.FORBIDDEN]: HttpStatus.FORBIDDEN,
  [ERROR_CATEGORIES.NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ERROR_CATEGORIES.CONFLICT]: HttpStatus.CONFLICT,
  [ERROR_CATEGORIES.BUSINESS_RULE]: HttpStatus.UNPROCESSABLE_ENTITY,
};

const COMMON_CODE_BY_HTTP_STATUS: Partial<Record<number, CommonErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: COMMON_ERROR_CODES.BAD_REQUEST,
  [HttpStatus.UNAUTHORIZED]: COMMON_ERROR_CODES.UNAUTHORIZED,
  [HttpStatus.FORBIDDEN]: COMMON_ERROR_CODES.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: COMMON_ERROR_CODES.ROUTE_NOT_FOUND,
  [HttpStatus.PAYLOAD_TOO_LARGE]: COMMON_ERROR_CODES.PAYLOAD_TOO_LARGE,
  [HttpStatus.UNPROCESSABLE_ENTITY]: COMMON_ERROR_CODES.VALIDATION_FAILED,
  [HttpStatus.TOO_MANY_REQUESTS]: COMMON_ERROR_CODES.RATE_LIMIT_EXCEEDED,
  [HttpStatus.SERVICE_UNAVAILABLE]: COMMON_ERROR_CODES.SERVICE_UNAVAILABLE,
};

interface ResolvedHttpError {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly errors?: FieldError[];
}

interface NormalizedMapperContext {
  readonly isProduction: boolean;
  readonly locale: SupportedLocale;
  readonly translate: TranslateFn;
}

export interface ExceptionMapperOptions {
  readonly isProduction: boolean;
  readonly locale?: SupportedLocale;
  readonly translate?: TranslateFn;
}

export interface HttpErrorResult {
  readonly status: number;
  readonly body: ApiErrorResponse;
}

/**
 * Quy đổi mọi loại Exception sang HTTP status + JSON body chuẩn `{ success: false, error }`
 * theo đúng ngôn ngữ đích (`locale`) và chính sách ẩn thông tin nhạy cảm (`isProduction`).
 */
export function mapExceptionToHttpError(
  exception: unknown,
  optionsOrIsProduction: boolean | ExceptionMapperOptions,
): HttpErrorResult {
  const ctx = normalizeMapperOptions(optionsOrIsProduction);
  const resolved = resolveHttpError(exception, ctx);

  return {
    status: resolved.status,
    body: {
      success: false,
      error: {
        code: resolved.code,
        message: resolved.message,
        ...(resolved.errors?.length ? { errors: resolved.errors } : {}),
      },
    },
  };
}

function normalizeMapperOptions(
  optionsOrIsProduction: boolean | ExceptionMapperOptions,
): NormalizedMapperContext {
  if (typeof optionsOrIsProduction === 'boolean') {
    return {
      isProduction: optionsOrIsProduction,
      locale: DEFAULT_LOCALE,
      translate: translateWithCoreI18n,
    };
  }

  return {
    isProduction: optionsOrIsProduction.isProduction,
    locale:
      optionsOrIsProduction.locale === undefined
        ? DEFAULT_LOCALE
        : ensureSupportedLocale(optionsOrIsProduction.locale),
    translate: optionsOrIsProduction.translate ?? translateWithCoreI18n,
  };
}

function resolveHttpError(exception: unknown, ctx: NormalizedMapperContext): ResolvedHttpError {
  if (exception instanceof DomainException) {
    return fromDomainException(exception, ctx);
  }

  if (exception instanceof ValidationException) {
    return fromValidationException(exception, ctx);
  }

  if (exception instanceof HttpException) {
    return fromHttpException(exception, ctx);
  }

  return fromUnknownError(exception, ctx);
}

function fromDomainException(
  exception: DomainException,
  ctx: NormalizedMapperContext,
): ResolvedHttpError {
  return {
    status: HTTP_STATUS_BY_CATEGORY[exception.category],
    code: exception.code,
    message: ctx.translate(exception.i18nKey, {
      locale: ctx.locale,
      args: exception.i18nArgs,
      defaultValue: exception.message,
    }),
  };
}

function fromValidationException(
  exception: ValidationException,
  ctx: NormalizedMapperContext,
): ResolvedHttpError {
  return {
    status: HttpStatus.BAD_REQUEST,
    code: exception.code,
    message: exception.hasCustomMessage
      ? exception.message
      : ctx.translate('common:errors.VALIDATION_FAILED', { locale: ctx.locale }),
    errors: exception.errors,
  };
}

function fromHttpException(
  exception: HttpException,
  ctx: NormalizedMapperContext,
): ResolvedHttpError {
  const status = exception.getStatus();
  const fallbackCode =
    status < 500 ? COMMON_ERROR_CODES.BAD_REQUEST : COMMON_ERROR_CODES.INTERNAL_SERVER_ERROR;
  const code = COMMON_CODE_BY_HTTP_STATUS[status] ?? fallbackCode;

  if (status < 500 || ctx.isProduction) {
    return {
      status,
      code,
      message: ctx.translate(`common:errors.${code}`, { locale: ctx.locale }),
    };
  }

  const rawMessage = extractHttpExceptionMessage(exception).trim();

  return {
    status,
    code,
    message: rawMessage || ctx.translate(`common:errors.${code}`, { locale: ctx.locale }),
  };
}

function fromUnknownError(exception: unknown, ctx: NormalizedMapperContext): ResolvedHttpError {
  const safeLocalizedMessage = ctx.translate('common:errors.INTERNAL_SERVER_ERROR', {
    locale: ctx.locale,
  });

  if (ctx.isProduction || !(exception instanceof Error)) {
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: COMMON_ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: safeLocalizedMessage,
    };
  }

  const rawMessage = exception.message.trim();

  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: COMMON_ERROR_CODES.INTERNAL_SERVER_ERROR,
    message: rawMessage || safeLocalizedMessage,
  };
}

function extractHttpExceptionMessage(exception: HttpException): string {
  const response = exception.getResponse();

  if (typeof response === 'string') {
    return response;
  }

  if (typeof response === 'object' && response !== null && 'message' in response) {
    const message = response.message;

    if (typeof message === 'string') {
      return message;
    }

    if (Array.isArray(message)) {
      return message.filter((item): item is string => typeof item === 'string').join('; ');
    }
  }

  return exception.message;
}
