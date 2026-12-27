---
name: trendify-drizzle-db
description: >-
  Designs Drizzle ORM v0.45 PostgreSQL table schemas, generates and applies
  migrations to both trendify_dev and trendify_test, writes CLS-aware
  repositories via DatabaseService, and maps PostgreSQL constraint errors to
  DomainException. Use whenever creating or modifying database tables,
  migrations, repositories, SQL queries, or transactions in trendify-backend.
---

# Quy Trình Làm Việc Với Drizzle ORM & PostgreSQL (`trendify-drizzle-db`)

Thực hiện đúng theo từng bước dưới đây mỗi khi tạo/sửa bảng Database, sinh migration hoặc viết câu truy vấn trong `trendify-backend`.

## 1. Khai Báo Bảng (`libs/infrastructure/database/schema/`)

Mỗi miền thực thể tạo một file `<ten-bang>.schema.ts` và export tập trung tại [schema/index.ts](../../../libs/infrastructure/database/schema/index.ts).

- **Tận dụng `casing: 'snake_case'` tự động:** Cả `DatabaseService` và `drizzle.config.ts` đều đã bật tự động chuyển sang `snake_case`. Hãy viết tên thuộc tính TypeScript dạng `camelCase` (`userId`, `createdAt`) mà không cần lặp lại chuỗi tên cột SQL thủ công.
- **Bắt buộc dùng cú pháp Mảng cho Index (Chuẩn Drizzle v0.45):** Tham số thứ 3 của `pgTable` phải trả về **mảng** `(t) => [...]` *(cú pháp cũ trả về object `(t) => ({ ... })` đã bị `@deprecated` trên Drizzle v0.45)*. Luôn đánh `index` cho mọi cột khóa ngoại (`foreign key`) và các cột thường dùng để lọc/sắp xếp.
- **Chính sách Khóa ngoại & Xóa mềm (`Soft Delete`):**
  - Mọi cột `.references(() => ...)` bắt buộc chỉ định rõ hành vi `{ onDelete: 'cascade' | 'restrict' | 'set null' }` (không để mặc định mập mờ).
  - Nếu bảng có cột xóa mềm (`deletedAt`), mọi ràng buộc duy nhất phải dùng **Partial Unique Index** (`uniqueIndex('...').on(t.col).where(sql`${t.deletedAt} IS NULL`)`) để bản ghi đã xóa không làm kẹt lỗi trùng `409` khi tạo mới lại.
  - Khi thêm cột `NOT NULL` vào bảng cũ đã có dữ liệu (kiểm tra qua MCP `trendify-postgres`), bắt buộc có giá trị `DEFAULT` an toàn hoặc lộ trình backfill dữ liệu trước khi khóa `NOT NULL`.

```typescript
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: uuid().defaultRandom().primaryKey(),
    email: text().notNull(),
    passwordHash: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex('users_email_uq').on(t.email), index('users_created_at_idx').on(t.createdAt)],
);

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
```

## 2. Sinh & Chạy Migration Cho Cả DB Dev Và DB Test

Tuyệt đối không sửa tay các file `.sql` đã tạo trước đó trong `libs/infrastructure/database/migrations/`. Chạy theo đúng thứ tự 4 lệnh:

1. **Sinh file SQL migration:** `yarn db:generate` — mở đọc ngay file `.sql` vừa sinh ra để kiểm tra chắc chắn không có lệnh `DROP` xóa cột/bảng ngoài ý muốn.
2. **Kiểm tra tính toàn vẹn metadata:** `yarn db:check`
3. **Chạy lên DB Dev (`trendify_dev`):** `yarn db:migrate`
4. **Chạy lên DB Test (`trendify_test`):** `NODE_ENV=test yarn db:migrate` *(bắt buộc để bộ E2E test luôn khớp schema mới nhất)*.

## 3. Viết Repository Tương Thích Giao Dịch CLS (`DatabaseService`)

Tham khảo cơ chế lan truyền giao dịch tại [database.service.ts](../../../libs/infrastructure/database/database.service.ts).

- **CẤM TUYỆT ĐỐI việc gán sẵn `databaseService.db` trong `constructor`:**
  - Sai: `private readonly db = this.databaseService.db;` *(sẽ giữ chết kết nối Pool gốc ngay lúc khởi động và **làm mất hoàn toàn tác dụng của mọi CLS Transaction về sau**!)*.
  - Đúng: Luôn gọi trực tiếp `this.databaseService.db` bên trong thân từng hàm truy vấn để `nestjs-cls` tự động lấy đúng Transaction đang mở.
- **Gom giao dịch nhiều bước & Ranh giới Tác vụ phụ:**
  - Mở giao dịch ở tầng Domain Service bằng `await this.databaseService.transaction(async () => { ... })`. Không thêm tham số `tx?: DrizzleClient` vào chữ ký hàm của Repository hay Service; các lệnh gọi `.transaction()` lồng nhau sẽ tự động tạo PostgreSQL Savepoint.
  - **Không đặt I/O ngoài DB bên trong `transaction()`:** Bên trong callback của `transaction()` chỉ được thực hiện các truy vấn PostgreSQL. Mọi thao tác xóa/ghi Redis (`CacheService.del/set`), bắn sự kiện hàng đợi hay gọi HTTP bên thứ 3 bắt buộc thực hiện **sau khi khối `transaction()` đã `COMMIT` thành công** để tránh nghẽn `PG_POOL` và tránh lệch trạng thái Cache khi giao dịch bị `ROLLBACK`.

## 4. Bắt Lỗi Ràng Buộc PostgreSQL Để Chống Race Condition

Việc kiểm tra trước bằng code (`findByEmail` rồi mới `insert`) không thể chặn được lỗi trùng lặp khi có nhiều request bắn vào cùng mili-giây. Phải đặt ràng buộc cứng dưới DB (`UNIQUE` / `FOREIGN KEY` / `CHECK`) và bắt mã lỗi từ driver `pg` (nằm trong `error.cause` của Drizzle) đổi sang `DomainException`:

```typescript
function isPgUniqueViolation(error: unknown, constraintName?: string): boolean {
  const pgError =
    error instanceof Error && 'cause' in error && error.cause && typeof error.cause === 'object'
      ? (error.cause as { code?: string; constraint?: string })
      : (error as { code?: string; constraint?: string } | null);

  if (pgError?.code !== '23505') {
    return false;
  }

  return constraintName ? pgError.constraint === constraintName : true;
}
```

Khi `isPgUniqueViolation(error, 'users_email_uq')` trả về `true`, ném `new DomainException(MODULE_ERRORS.EMAIL_ALREADY_EXISTS, { cause: error })` để các request trùng lặp đồng thời luôn trả về đúng `409` thay vì nổ lỗi `500`.
