# ADR-0001: Kiến Trúc Nền Tảng Modular Monorepo, Fastify, Drizzle CLS & Zod

- **Trạng thái:** Đã chấp thuận (Accepted)
- **Ngày ghi nhận:** 2026-12-22
- **Phạm vi ảnh hưởng:** Toàn bộ dự án `trendify-backend` (`apps/*`, `libs/*`, `test/*`)

---

## Bối Cảnh (Context)

`trendify-backend` là dự án định hướng phát triển lâu dài với quy mô lớn, phục vụ đồng thời người dùng cuối (Mobile/Web lưu lượng cao), đội ngũ quản trị nội bộ, và các tác vụ xử lý bất đồng bộ nặng qua hàng đợi. Dự án cần một nền móng:
1. Tốc độ thực thi và biên dịch nhanh, kiểm soát chặt kiểu dữ liệu từ lúc code đến runtime.
2. Phân tách rõ bề mặt bảo mật giữa Client và Admin nhưng không gánh chi phí vận hành Microservices quá sớm.
3. Thân thiện tối đa với quy trình phát triển cùng AI Agents (quy tắc rõ ràng, ít phép màu ẩn của decorator reflection, dễ kiểm thử tự động).

---

## Các Quyết Định Kiến Trúc (Decisions)

### 1. Modular Monorepo 3 Tiến Trình (`client-api`, `admin-api`, `worker`) + Lõi `@libs/*`
- Tách riêng 3 tiến trình khởi chạy tại `apps/` dùng chung domain logic tại `libs/modules/`.
- Khóa cứng bằng ESLint (`no-restricted-imports`): `libs/` không bao giờ được import từ `apps/`, và `libs/modules/` không được phép phụ thuộc vào `HttpException` của NestJS để tái sử dụng nguyên vẹn trong `worker`.

### 2. Fastify + SWC Thay Cho Express + TSC Build
- Dùng `@nestjs/platform-fastify` để tối ưu throughput HTTP và giảm overhead JSON serialization.
- Dùng trình biên dịch `@swc/core` cho tốc độ build/reload tức thì khi dự án phình to, kết hợp `tsc --noEmit` (`yarn typecheck`) riêng cho việc kiểm tra kiểu nghiêm ngặt.

### 3. Zod v4 (`createZodDto`) Thay Cho `class-validator` + `class-transformer`
- Định nghĩa schema dữ liệu bằng Zod v4 và bọc qua `createZodDto(schema)` (`@libs/common`).
- Một schema Zod duy nhất vừa validate runtime trong `ZodValidationPipe`, vừa suy diễn trực tiếp kiểu TypeScript (`z.output`), loại bỏ hoàn toàn tình trạng lệch nhau giữa decorator `@IsString()` và kiểu TypeScript của class DTO truyền thống.

### 4. Drizzle ORM + CLS Transaction Propagation (`nestjs-cls`) Thay Cho TypeORM / Prisma
- Dùng Drizzle ORM trên `pg.Pool` (`casing: 'snake_case'`) để sinh SQL tường minh, hiệu năng sát raw SQL và không cần bước codegen nặng nề sau mỗi lần đổi nhánh Git.
- Tích hợp `nestjs-cls` vào `DatabaseService`: `this.databaseService.db` tự động lấy transaction đang mở trong ngữ cảnh hiện tại và hỗ trợ nested transaction qua Savepoint, giữ chữ ký hàm của các Service/Repository hoàn toàn sạch sẽ (không phải truyền `tx?: DrizzleClient` qua mọi tầng).

### 5. Redis Cache Fail-Open & Singleflight (`CacheService`)
- Tầng cache được thiết kế **Fail-open** (Redis lỗi tạm thời chỉ log cảnh báo và đọc thẳng DB chứ không làm sập API 500), tích hợp sẵn **Singleflight (`getOrSet`)** chống Cache Stampede, **TTL Jitter (±10%)** chống Cache Avalanche và xóa bất đồng bộ bằng `UNLINK`.

---

## Hệ Quả & Ràng Buộc (Consequences)

- **Tích cực:** Ranh giới module cực sạch; hiệu năng cao; thêm tính năng mới theo một khuôn duy nhất nên cả Dev lẫn AI Agent đều rất khó viết sai chuẩn.
- **Ràng buộc bắt buộc:**
  - Không được trộn các thư viện middleware chỉ chạy trên Express vào dự án.
  - Khi chạy tác vụ trong `apps/worker` hoặc test rời bên ngoài HTTP lifecycle, cần đảm bảo ngữ cảnh CLS được kích hoạt (`DatabaseService.transaction()` đã tự bọc `cls.run()` dự phòng nếu CLS chưa active, nhưng worker consumer vẫn cần chủ động mở CLS để gắn `correlationId`).
