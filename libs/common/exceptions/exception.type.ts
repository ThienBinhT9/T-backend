import type { I18nInterpolationArgs } from '../i18n/i18n.type';
import type { ErrorCategory } from './exception.constant';

/**
 * Khuôn định nghĩa 1 lỗi nghiệp vụ bên trong từng module (VD: ORDER_ERRORS.ALREADY_PAID).
 * Khóa chặt cặp code + category + i18nKey tại 1 chỗ duy nhất.
 */
export interface DomainErrorDefinition {
  readonly code: string;
  readonly category: ErrorCategory;
  readonly i18nKey: string;
  readonly fallbackMessage?: string;
}

/**
 * Tùy chọn bổ sung khi ném DomainException:
 * - `i18nArgs`: biến nội suy `{{...}}` khi dịch chuỗi thông báo cho người dùng.
 * - `metadata` / `cause`: phục vụ ghi log/truy vết ở Backend (tuyệt đối không trả ra Client).
 */
export interface DomainExceptionOptions {
  readonly i18nArgs?: I18nInterpolationArgs;
  readonly metadata?: Record<string, unknown>;
  readonly cause?: unknown;
}

/**
 * Chi tiết lỗi của từng trường nhập liệu (phục vụ bôi đỏ ô lỗi trên Form FE/Mobile).
 */
export interface FieldError {
  readonly field: string;
  readonly message: string;
  readonly code?: string;
}

/**
 * Chi tiết bên trong trường `error` trả về cho Frontend / Mobile.
 */
export interface ApiErrorDetail {
  readonly code: string;
  readonly message: string;
  readonly errors?: FieldError[];
}

/**
 * Cấu trúc JSON lỗi thống nhất toàn hệ thống (đối xứng với `{ success: true, data }`).
 */
export interface ApiErrorResponse {
  readonly success: false;
  readonly error: ApiErrorDetail;
}
