import { type QueueService, isSafeTestVhost } from '@libs/infrastructure';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';

export interface CleanableResources {
  readonly pool: Pool;
  readonly redis: Redis;
  readonly queueService?: Pick<QueueService, 'getConnectedVhost' | 'purgeRegisteredQueues'>;
}

const MIGRATIONS_TABLE = '__drizzle_migrations';

/**
 * Làm sạch toàn bộ dữ liệu bảng nghiệp vụ trên PostgreSQL `trendify_test` (giữ nguyên lịch sử migration),
 * xóa sạch các khóa trên Redis DB `/1` và dọn sạch các hàng đợi đã đăng ký trên RabbitMQ `/trendify_test`
 * giữa các ca kiểm thử.
 *
 * Tích hợp Chốt An Toàn Kép (Double Safety Lock): từ chối thực thi ngay lập tức nếu phát hiện
 * kết nối không phải database `*_test`, Redis đang ở DB index `0`, hoặc RabbitMQ vhost không kết thúc bằng `*_test`.
 */
export async function cleanTestState(resources: CleanableResources): Promise<void> {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      `[SafetyLock] cleanTestState bị chặn vì NODE_ENV="${String(process.env.NODE_ENV)}" (bắt buộc là "test").`,
    );
  }

  const dbNameResult = await resources.pool.query<{ db_name: string }>(
    'SELECT current_database() AS db_name',
  );
  const currentDbName = dbNameResult.rows[0]?.db_name ?? '';

  if (!currentDbName.endsWith('_test')) {
    throw new Error(
      `[SafetyLock] Từ chối TRUNCATE vì database hiện tại là "${currentDbName}" (bắt buộc kết thúc bằng "_test").`,
    );
  }

  const redisDbIndex = resources.redis.options.db ?? 0;

  if (redisDbIndex === 0) {
    throw new Error(
      '[SafetyLock] Từ chối FLUSHDB vì Redis đang kết nối vào DB index 0 của môi trường Dev (bắt buộc dùng DB index >= 1 cho test).',
    );
  }

  if (resources.queueService !== undefined) {
    const currentVhost = resources.queueService.getConnectedVhost();
    if (!isSafeTestVhost(currentVhost)) {
      throw new Error(
        `[SafetyLock] Từ chối purge RabbitMQ vì vhost hiện tại là "${currentVhost}" (bắt buộc kết thúc bằng "_test").`,
      );
    }
  }

  const tablesResult = await resources.pool.query<{ tablename: string }>(
    `SELECT tablename
     FROM pg_tables
     WHERE schemaname = 'public'
       AND tablename <> $1`,
    [MIGRATIONS_TABLE],
  );

  if (tablesResult.rows.length > 0) {
    const quotedTables = tablesResult.rows
      .map(({ tablename }) => `"${tablename.replace(/"/g, '""')}"`)
      .join(', ');

    await resources.pool.query(`TRUNCATE TABLE ${quotedTables} RESTART IDENTITY CASCADE`);
  }

  await resources.redis.flushdb();

  if (resources.queueService !== undefined) {
    await resources.queueService.purgeRegisteredQueues();
  }
}
