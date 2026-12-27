import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply } from 'fastify';
import { Observable, map } from 'rxjs';
import { RAW_RESPONSE_KEY } from './response.decorator';
import type { ApiSuccessResponse } from './response.type';

const NO_CONTENT_STATUS = 204;

/**
 * Đóng gói tự động dữ liệu trả về của các HTTP API thành công theo chuẩn `{ success: true, data }`.
 * Tự động bỏ qua:
 * - Các route/controller gắn `@RawResponse()`
 * - Luồng tải file `StreamableFile`
 * - Phản hồi rỗng `204 No Content`
 */
@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const isRawResponse = this.reflector.getAllAndOverride<boolean>(RAW_RESPONSE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isRawResponse) {
      return next.handle();
    }

    const reply = context.switchToHttp().getResponse<FastifyReply>();

    return next.handle().pipe(
      map((data: unknown): ApiSuccessResponse | StreamableFile | undefined => {
        if (data instanceof StreamableFile) {
          return data;
        }

        if (reply.statusCode === NO_CONTENT_STATUS) {
          return undefined;
        }

        return {
          success: true,
          data: data ?? null,
        };
      }),
    );
  }
}
