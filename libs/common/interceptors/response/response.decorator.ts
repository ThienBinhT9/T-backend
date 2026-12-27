import { CustomDecorator, SetMetadata } from '@nestjs/common';

export const RAW_RESPONSE_KEY = Symbol('RAW_RESPONSE_KEY');

/**
 * Đánh dấu Controller hoặc Route bỏ qua `ResponseInterceptor`,
 * giữ nguyên dữ liệu trả về gốc (dùng cho Webhook đối tác, `/metrics`, v.v.).
 */
export const RawResponse = (): CustomDecorator<symbol> => SetMetadata(RAW_RESPONSE_KEY, true);
