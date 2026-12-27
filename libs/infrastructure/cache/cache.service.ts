import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  DEFAULT_CACHE_JITTER_RATIO,
  DEFAULT_CACHE_TTL_SECONDS,
  REDIS_CLIENT,
} from './cache.constant';

/**
 * Dịch vụ Cache chịu tải cao trên nền Redis:
 * - Fail-open: Nếu Redis chập chờn, chỉ ghi log cảnh báo và tự động chạy tiếp qua Database (không ném lỗi 500).
 * - Singleflight (`getOrSet`): Chống Cache Stampede khi hàng nghìn request cùng hỏi 1 key vừa hết hạn.
 * - TTL Jitter (`set`): Xê dịch nhẹ thời gian hết hạn (±10%) để chống Cache Avalanche.
 * - Non-blocking Delete (`del`): Dùng lệnh `UNLINK` giải phóng bộ nhớ bất đồng bộ trên Redis.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async get<TValue>(key: string): Promise<TValue | null> {
    try {
      const raw = await this.redis.get(key);

      if (raw === null) {
        return null;
      }

      return JSON.parse(raw) as TValue;
    } catch (error) {
      this.logCacheWarning('get', key, error);
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds = DEFAULT_CACHE_TTL_SECONDS): Promise<void> {
    if (value === undefined) {
      return;
    }

    try {
      const serialized = JSON.stringify(value);
      const effectiveTtl = computeJitteredTtl(ttlSeconds);

      await this.redis.set(key, serialized, 'EX', effectiveTtl);
    } catch (error) {
      this.logCacheWarning('set', key, error);
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }

    try {
      await this.redis.unlink(...keys);
    } catch (error) {
      this.logCacheWarning('del', keys.join(','), error);
    }
  }

  /**
   * Đọc dữ liệu từ Cache; nếu chưa có thì gọi `loader()` lấy từ Database rồi tự lưu lại vào Cache.
   * Nhiều request hỏi trùng `key` tại cùng 1 thời điểm sẽ dùng chung 1 lượt gọi `loader()` duy nhất (Singleflight).
   */
  async getOrSet<TValue>(
    key: string,
    loader: () => Promise<TValue>,
    ttlSeconds = DEFAULT_CACHE_TTL_SECONDS,
  ): Promise<TValue> {
    const cached = await this.get<TValue>(key);

    if (cached !== null) {
      return cached;
    }

    const existingFlight = this.inFlight.get(key) as Promise<TValue> | undefined;

    if (existingFlight) {
      return existingFlight;
    }

    const flight = this.loadAndCache(key, loader, ttlSeconds);
    this.inFlight.set(key, flight);

    try {
      return await flight;
    } finally {
      this.inFlight.delete(key);
    }
  }

  async ping(): Promise<boolean> {
    const reply = await this.redis.ping();
    return reply === 'PONG';
  }

  private async loadAndCache<TValue>(
    key: string,
    loader: () => Promise<TValue>,
    ttlSeconds: number,
  ): Promise<TValue> {
    const freshValue = await loader();

    if (freshValue !== undefined && freshValue !== null) {
      await this.set(key, freshValue, ttlSeconds);
    }

    return freshValue;
  }

  private logCacheWarning(operation: string, key: string, error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.warn(`Cache ${operation} failed for key "${key}": ${reason}`);
  }
}

function computeJitteredTtl(ttlSeconds: number, jitterRatio = DEFAULT_CACHE_JITTER_RATIO): number {
  const randomOffset = (Math.random() * 2 - 1) * jitterRatio;
  return Math.max(1, Math.round(ttlSeconds * (1 + randomOffset)));
}
