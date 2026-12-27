import { DEFAULT_LOCALE } from '../../i18n/i18n.constant';
import { translateWithCoreI18n } from '../../i18n/i18n.service';
import { COMMON_ERROR_CODES } from '../exception.constant';
import type { FieldError } from '../exception.type';

/**
 * Lỗi kiểm tra dữ liệu đầu vào (schema validation), kế thừa native Error
 * để tách bạch rõ ràng với lỗi nghiệp vụ (DomainException) và không phụ thuộc NestJS HttpException.
 */
export class ValidationException extends Error {
  public readonly code = COMMON_ERROR_CODES.VALIDATION_FAILED;
  public readonly errors: FieldError[];
  public readonly hasCustomMessage: boolean;

  constructor(errors: FieldError[], message?: string) {
    const hasCustomMessage = message !== undefined && message.trim().length > 0;
    super(
      hasCustomMessage
        ? message
        : translateWithCoreI18n('common:errors.VALIDATION_FAILED', { locale: DEFAULT_LOCALE }),
    );
    this.name = ValidationException.name;
    this.errors = errors;
    this.hasCustomMessage = hasCustomMessage;
  }
}
