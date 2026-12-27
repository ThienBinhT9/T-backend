import type { I18nInterpolationArgs } from '../../i18n/i18n.type';
import type { ErrorCategory } from '../exception.constant';
import type { DomainErrorDefinition, DomainExceptionOptions } from '../exception.type';

/**
 * Lớp lỗi nghiệp vụ/ứng dụng dùng chung, kế thừa native Error (hoàn toàn độc lập với HTTP).
 * Dùng chung cho cả HTTP API (client-api, seller-api, admin-api) lẫn tiến trình chạy ngầm (worker).
 */
export class DomainException extends Error {
  public readonly code: string;
  public readonly category: ErrorCategory;
  public readonly i18nKey: string;
  public readonly i18nArgs?: I18nInterpolationArgs;
  public readonly metadata?: Record<string, unknown>;

  constructor(definition: DomainErrorDefinition, options?: DomainExceptionOptions) {
    super(definition.fallbackMessage ?? definition.i18nKey, {
      cause: options?.cause,
    });

    this.name = DomainException.name;
    this.code = definition.code;
    this.category = definition.category;
    this.i18nKey = definition.i18nKey;
    this.i18nArgs = options?.i18nArgs;
    this.metadata = options?.metadata;
  }
}
