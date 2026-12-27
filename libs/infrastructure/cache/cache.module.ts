import { type RedisConfig, redisConfig } from '@libs/config';
import {
  Global,
  Inject,
  Logger,
  Module,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { REDIS_CLIENT } from './cache.constant';
import { CacheService } from './cache.service';

/**
 * Module Toàn cục quản lý kết nối Redis (`ioredis`):
 * - Gắn tiền tố `keyPrefix` tự động cho mọi key.
 * - Tắt `enableOfflineQueue` để khi Redis đứt mạng thì trả lỗi tức thì (`0ms`), không tích tụ gây tràn RAM.
 * - Kiểm tra kết nối thật ngay lúc bật Server (`onModuleInit`) và đóng êm ái khi tắt (`onApplicationShutdown`).
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [redisConfig.KEY],
      useFactory: (config: RedisConfig): Redis => {
        const logger = new Logger(CacheModule.name);
        const client = new Redis(config.url, {
          keyPrefix: config.keyPrefix,
          connectTimeout: config.connectTimeoutMs,
          lazyConnect: true,
          maxRetriesPerRequest: 2,
          enableOfflineQueue: false,
        });

        client.on('error', (error) => {
          logger.error(`Redis connection error: ${error.message}`);
        });

        return client;
      },
    },
    CacheService,
  ],
  exports: [REDIS_CLIENT, CacheService],
})
export class CacheModule implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(CacheModule.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onModuleInit(): Promise<void> {
    await this.redis.connect();
    await this.redis.ping();
    this.logger.log('Redis connected successfully');
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status === 'ready') {
      await this.redis.quit();
      this.logger.log('Redis connection closed gracefully');
      return;
    }

    if (this.redis.status !== 'end') {
      this.redis.disconnect();
    }
  }
}
