/**
 * Cấu trúc JSON trả về thống nhất cho mọi HTTP API thành công
 * (đối xứng với `ApiErrorResponse`: `{ success: false, error }`).
 */
export interface ApiSuccessResponse<TData = unknown> {
  readonly success: true;
  readonly data: TData;
}
