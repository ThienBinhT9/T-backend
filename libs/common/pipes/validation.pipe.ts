import { ArgumentMetadata, Inject, Injectable, Optional, PipeTransform } from '@nestjs/common';
import { ClsServiceManager } from 'nestjs-cls';
import { z } from 'zod';
import { type AppClsStore, CLS_KEYS } from '../cls/cls.store';
import { ValidationException } from '../exceptions/classes/validation.exception';
import type { FieldError } from '../exceptions/exception.type';
import type { SupportedLocale } from '../i18n/i18n.constant';
import { I18nService, hasCoreI18nKey, translateWithCoreI18n } from '../i18n/i18n.service';
import type { I18nInterpolationArgs, TranslateFn } from '../i18n/i18n.type';
import { ensureSupportedLocale } from '../i18n/i18n.util';

export interface ZodDtoClass<TSchema extends z.ZodType = z.ZodType> {
  new (): z.output<TSchema>;
  readonly isZodDto: true;
  readonly schema: TSchema;
}

/**
 * Tạo DTO class từ Zod Schema để NestJS tự động nhận diện và validate qua APP_PIPE,
 * đồng thời suy diễn sẵn 100% kiểu dữ liệu TypeScript mà không phải khai báo lại.
 */
export function createZodDto<TSchema extends z.ZodType>(schema: TSchema): ZodDtoClass<TSchema> {
  class ZodDto {
    public static readonly isZodDto = true as const;
    public static readonly schema = schema;
  }

  return ZodDto as unknown as ZodDtoClass<TSchema>;
}

function isZodDtoClass(metatype: unknown): metatype is ZodDtoClass {
  return (
    typeof metatype === 'function' &&
    'isZodDto' in metatype &&
    metatype.isZodDto === true &&
    'schema' in metatype
  );
}

const ZOD_SCHEMA_TOKEN = Symbol('ZOD_SCHEMA_TOKEN');

const ZOD_LOCALE_ERRORS: Record<SupportedLocale, z.core.$ZodErrorMap> = {
  vi: z.locales.vi().localeError,
  en: z.locales.en().localeError,
};

/**
 * Pipe kiểm tra dữ liệu đầu vào (Body, Query, Param) bằng Zod v4 đa ngôn ngữ:
 * - Tự động chạy toàn cục cho mọi DTO tạo từ `createZodDto(schema)`.
 * - Hoặc dùng lẻ cho 1 tham số: `@Param('id', new ZodValidationPipe(z.uuid()))` (vẫn tự đọc locale qua CLS).
 */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(
    @Optional() @Inject(ZOD_SCHEMA_TOKEN) private readonly schema?: z.ZodType,
    @Optional() private readonly i18nService?: I18nService,
  ) {}

  transform(value: unknown, metadata: ArgumentMetadata) {
    if (metadata.type === 'custom') {
      return value;
    }

    const schema =
      this.schema ?? (isZodDtoClass(metadata.metatype) ? metadata.metatype.schema : undefined);

    if (!schema) {
      return value;
    }

    const locale =
      this.i18nService?.getLocale() ??
      ensureSupportedLocale(ClsServiceManager.getClsService<AppClsStore>()?.get(CLS_KEYS.LOCALE));

    const result = schema.safeParse(value, {
      error: ZOD_LOCALE_ERRORS[locale],
      reportInput: true,
    });

    if (!result.success) {
      const fallbackField = metadata.data ?? metadata.type;
      const translate: TranslateFn = (key, opts) =>
        this.i18nService ? this.i18nService.t(key, opts) : translateWithCoreI18n(key, opts);
      const fieldErrors = toFieldErrors(result.error.issues, fallbackField, locale, translate);

      throw new ValidationException(
        fieldErrors,
        translate('common:errors.VALIDATION_FAILED', { locale }),
      );
    }

    return result.data;
  }
}

function toFieldErrors(
  issues: z.core.$ZodIssue[],
  fallbackField: string,
  locale: SupportedLocale,
  translate: TranslateFn,
): FieldError[] {
  return issues.flatMap((issue) => {
    if (issue.code === 'unrecognized_keys' && issue.keys.length > 0) {
      return issue.keys.map((key) => ({
        field: formatFieldPath([...issue.path, key], fallbackField),
        message: translate('validation:unrecognized_keys', {
          locale,
          args: { key },
        }),
        code: issue.code,
      }));
    }

    return {
      field: formatFieldPath(issue.path, fallbackField),
      message: translateZodIssue(issue, locale, translate),
      code: issue.code,
    };
  });
}

function translateZodIssue(
  issue: z.core.$ZodIssue,
  locale: SupportedLocale,
  translate: TranslateFn,
): string {
  switch (issue.code) {
    case 'custom': {
      const rawKey: unknown = issue.params?.i18nKey;
      if (typeof rawKey === 'string' && rawKey.trim().length > 0) {
        return translate(rawKey.trim(), {
          locale,
          args: extractInterpolationArgs(issue.params?.i18nArgs),
        });
      }
      return translate('validation:custom', { locale });
    }

    case 'invalid_type': {
      if (issue.input === undefined) {
        return translate('validation:invalid_type.required', { locale });
      }
      return translate('validation:invalid_type.default', {
        locale,
        args: { expected: String(issue.expected) },
      });
    }

    case 'invalid_format': {
      const formatKey = `validation:invalid_format.${issue.format}`;
      if (hasCoreI18nKey(formatKey, locale)) {
        return translate(formatKey, { locale });
      }
      return translate('validation:invalid_format.default', { locale });
    }

    case 'too_small': {
      const subKey = resolveSizeBoundSubKey(issue.origin, issue.exact, issue.inclusive);
      return translate(`validation:too_small.${subKey}`, {
        locale,
        args: { minimum: String(issue.minimum) },
      });
    }

    case 'too_big': {
      const subKey = resolveSizeBoundSubKey(issue.origin, issue.exact, issue.inclusive);
      return translate(`validation:too_big.${subKey}`, {
        locale,
        args: { maximum: String(issue.maximum) },
      });
    }

    case 'invalid_value':
      return translate('validation:invalid_value', {
        locale,
        args: { values: issue.values.map(String).join(', ') },
      });

    case 'not_multiple_of':
      return translate('validation:not_multiple_of', {
        locale,
        args: { divisor: String(issue.divisor) },
      });

    case 'invalid_union':
      return translate('validation:invalid_union', { locale });

    default:
      return issue.message;
  }
}

function resolveSizeBoundSubKey(origin: string, exact?: boolean, inclusive?: boolean): string {
  if (origin === 'string') {
    return exact === true ? 'exact_string' : 'string';
  }

  if (origin === 'number' || origin === 'int' || origin === 'bigint') {
    return inclusive === false ? 'number_exclusive' : 'number';
  }

  if (origin === 'array') {
    return exact === true ? 'exact_array' : 'array';
  }

  return 'default';
}

function extractInterpolationArgs(raw: unknown): I18nInterpolationArgs | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }

  const args: I18nInterpolationArgs = {};
  let hasEntries = false;

  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      args[key] = val;
      hasEntries = true;
    }
  }

  return hasEntries ? args : undefined;
}

function formatFieldPath(path: PropertyKey[], fallbackField: string): string {
  return path.length > 0 ? path.map(String).join('.') : fallbackField;
}
