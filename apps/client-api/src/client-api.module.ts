import {
  AppClsModule,
  AppI18nModule,
  HttpExceptionFilter,
  ResponseInterceptor,
  ZodValidationPipe,
} from '@libs/common';
import { AppConfigModule } from '@libs/config';
import { CacheModule, DatabaseModule, QueueModule } from '@libs/infrastructure';
import { HealthModule } from '@libs/modules';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { HealthController } from './modules/health/health.controller';

@Module({
  imports: [
    AppConfigModule,
    AppClsModule.forHttp(),
    AppI18nModule.forRoot(),
    DatabaseModule,
    CacheModule,
    QueueModule,
    HealthModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    {
      provide: APP_PIPE,
      useClass: ZodValidationPipe,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseInterceptor,
    },
  ],
})
export class ClientApiModule {}
