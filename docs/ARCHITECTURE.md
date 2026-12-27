# Kiến Trúc Hệ Thống `trendify-backend`

Tài liệu này là bản đồ kiến trúc chuẩn của dự án để cả Lập trình viên và AI Agents nắm bắt chính xác cấu trúc hệ thống, số lượng hạ tầng và quy chuẩn tổ chức Module trước khi thiết kế hoặc viết code.

---

## 1. Mô Hình Triển Khai Đa Tiến Trình & Hạ Tầng Dùng Chung (Modular Monorepo)

Dự án dùng chung **1 kho mã nguồn (Monorepo)** nhưng tách thành **4 tiến trình chạy độc lập** tại `apps/`, cùng chia sẻ phần lõi tại `libs/` và cùng kết nối vào **1 PostgreSQL 17 duy nhất**, **1 Cụm Redis 7 duy nhất** và **1 Cụm RabbitMQ 4 duy nhất**:

```text
                        ┌──────────────────────────┐
  Mobile / Web Buyer ──▶│  apps/client-api (:3000) │──┐
                        └──────────────────────────┘  │
                        ┌──────────────────────────┐  │
  Seller Center Web ───▶│  apps/seller-api (:3002) │──┤
                        └──────────────────────────┘  ▼
                        ┌──────────────────────────┐  ┌──────────────────────────────┐
  Internal Dashboard ──▶│  apps/admin-api  (:3001) │─▶│        libs/modules/*        │
                        └──────────────────────────┘  │  (Transport-Agnostic Domain) │
                        ┌──────────────────────────┐  └──────────────┬───────────────┘
  RabbitMQ / Cron ─────▶│  apps/worker (No HTTP)   │─────────────────┘
                        └──────────────────────────┘                 │
                                                                     ▼
                                                      ┌──────────────────────────────┐
                                                      │     libs/infrastructure      │
                                                      │ (1x PG 17 · 1x Redis · 1x MQ)│
                                                      └──────────────────────────────┘
```

### Nguyên tắc Hạ tầng Vật lý
- **4 Tiến trình `apps/*` Scale Độc Lập:** Có thể nhân bản `5x client-api` vào giờ Flash Sale, giữ `2x seller-api`, `1x admin-api` (giới hạn mạng nội bộ/CORS riêng) và `3x worker` từ cùng một bản build.
- **Chỉ 1 PostgreSQL 17 Duy Nhất (Shared Single DB):** Không tách Database theo cổng hay theo module để giữ trọn vẹn **Khóa ngoại (`Foreign Keys`)** và **Giao dịch ACID 1 pha** xuyên toàn sàn. *(Tại Local Docker có thêm bản sao logical `trendify_test` dành riêng cho Jest E2E).*
- **Chỉ 1 Cụm Redis 7 Duy Nhất (Shared In-Memory):** Cả 4 tiến trình dùng chung không gian khóa trên Redis (`DB /0` cho App, `DB /1` riêng cho E2E Test) để đồng bộ xóa/cập nhật Cache và cờ thu hồi bảo mật trong `0ms`.
- **Chỉ 1 Cụm RabbitMQ 4 Duy Nhất (Async Broker):** 3 cổng HTTP API đóng vai Producer đẩy tác vụ nền kèm `x-correlation-id` sang cho `apps/worker` xử lý bất đồng bộ (Idempotent).

---

## 2. Cấu Trúc Phân Tầng Trong `libs/` (Chiều Phụ Thuộc 1 Chiều)

| Thư viện (`@libs/*`) | Trách nhiệm chính | Được phép phụ thuộc vào |
| :--- | :--- | :--- |
| `@libs/config` | Đọc và validate biến môi trường bằng Zod v4 (`envSchema`), cung cấp typed config namespaces (`app`, `auth`, `database`, `redis`, `rabbitmq`). | Chỉ phụ thuộc thư viện ngoài (`@nestjs/config`, `zod`). |
| `@libs/common` | Tiện ích cắt ngang toàn hệ thống: `AppClsModule` (`nestjs-cls` + `AsyncContextEnvelope`), `AppI18nModule` / `I18nService` (`i18next` Zero-I/O trên RAM), `createZodDto`, `ZodValidationPipe`, `DomainException`, `HttpExceptionFilter`, `ResponseInterceptor`, Auth Decorators/Guards & DI Ports. | `@libs/config` |
| `@libs/infrastructure` | Quản lý kết nối và pattern hạ tầng: `DatabaseService` (Drizzle v0.45 + `pg.Pool` + CLS Transaction), `CacheService` (Fail-open + Singleflight) & `REDIS_CLIENT`, `queue/` (RabbitMQ). | `@libs/config`, `@libs/common` |
| `@libs/modules` | Chứa các module nghiệp vụ toàn sàn (`iam`, `catalog`, `inventory`, `cart`, `order`, `payment`, `voucher`, `health`...). Hoàn toàn độc lập với HTTP để gọi từ cả 3 API lẫn `worker`. | `@libs/config`, `@libs/common`, `@libs/infrastructure` |

---

## 3. Quy Chuẩn Giải Phẫu Một Domain Module (`Module Anatomy Standard`)

Để toàn bộ dự án không xảy ra tình trạng *"mỗi module viết một kiểu"*, mọi miền nghiệp vụ bắt buộc tuân thủ quy chuẩn tại `.agents/skills/trendify-feature-module/SKILL.md`:

### 3.1. Chín Hậu Tố File Chuẩn Hóa (Cấm file rác `utils.ts`, `helpers.ts`, `manager.ts`)
1. `<domain>.constant.ts` — Hằng số nghiệp vụ, giới hạn cấu hình & Redis key builders của miền.
2. `<domain>.error.ts` — Bảng hằng lỗi tập trung `<DOMAIN>_ERRORS` (`DomainErrorDefinition`).
3. `<domain>.type.ts` — Domain Types & **Public Read Projections** (đã lọc sạch cột nhạy cảm).
4. `<domain>.schema.ts` — Zod v4 input schemas (`z.strictObject`) dùng chung cho DTO & Worker.
5. `<domain>.port.ts` — *(Tùy chọn)* `Symbol` DI Token + Interface cho tích hợp bên thứ 3 (Email/SMS, Payment...).
6. `*.policy.ts` — *(Tùy chọn)* Luật nghiệp vụ / tính toán thuần túy **100% KHÔNG I/O** → Test bằng `test/unit/<domain>/*.spec.ts`.
7. `*.repository.ts` — Truy vấn Drizzle qua getter `this.databaseService.db`. **Cấm export ra ngoài `index.ts`**.
8. `*.service.ts` — Điều phối `Policy` + tác vụ CPU ngoài Tx + `DatabaseService.transaction()` + đồng bộ Redis/Port sau `COMMIT`.
9. `*.module.ts` & `index.ts` — Đóng gói NestJS `@Module` và kiểm soát mặt cắt Public API duy nhất của miền.

### 3.2. Cấu Trúc Thư Mục Đối Xứng 1-1 Giữa `libs/`, `apps/` Và `test/`

```text
libs/modules/<domain>/                 # Tier 1 (phẳng) hoặc Tier 2 (chia policies/, shared/, <sub-domain>/)
├── index.ts                           # Cửa xuất Public API duy nhất (KHÔNG xuất *.repository.ts)
├── <domain>.module.ts                 # Đăng ký AppI18nModule.forFeature('<domain>', join(__dirname, 'locales'))
├── locales/{vi,en}.json               # Từ điển đa ngôn ngữ riêng của miền (SWC tự copy sang dist/)
├── <domain>.{constant,error,type,schema,port}.ts
├── policies/*.policy.ts               # Logic thuần không I/O (khi module lớn)
├── shared/*.service.ts                # Internal services dùng chung nội bộ miền (khi module lớn)
└── <sub-domain>/*.{repository,service,module}.ts

apps/<client-api | seller-api | admin-api>/src/modules/<domain>/
├── <resource>.dto.ts                  # Chỉ bọc createZodDto(<SchemaTuLibsModules>)
└── <resource>.controller.ts           # Thin Fastify Controller (Guard + Swagger + gọi Domain Service)

apps/worker/src/modules/<domain>/      # (Khi miền có xử lý nền)
└── <job>.{consumer,cron}.ts           # Mở runWithAsyncContext(cls, envelope, ...) nạp correlationId + locale, xử lý Idempotent

test/
├── unit/<domain>/*.spec.ts            # Pure Unit Tests cho *.policy.ts
└── e2e/<domain>/*.e2e-spec.ts         # Behavioral E2E & Concurrency Tests trên trendify_test & Redis /1
```

---

## 4. Vòng Đời Một HTTP Request Chuẩn

Khi một HTTP request đi vào `client-api`, `seller-api` hoặc `admin-api`:

1. **Fastify, Helmet & CORS:** Kiểm tra origin hợp lệ, cho phép gửi header `x-locale`, `Accept-Language`, `x-correlation-id`, exposes `x-correlation-id` + `Content-Language` và gắn HTTP security headers.
2. **`AppClsModule.forHttp()` (CLS Middleware):** Tự sinh mới `correlationId` (UUID v4 — không nhận từ client) lưu vào `CLS_KEYS.CORRELATION_ID`; đồng thời phân giải `locale` đúng 1 lần duy nhất (`x-locale` → `Accept-Language` RFC 9110 → `'vi'`) lưu vào `CLS_KEYS.LOCALE` và đính kèm cả `x-correlation-id` lẫn `Content-Language` vào response headers.
3. **Chuỗi `APP_GUARD` (`Fail-Closed` mặc định):**
   - `SurfaceAuthGuard`: Xác thực JWT theo đúng khóa bí mật & `aud` của từng cổng (`@Public`, `@OptionalAuth` Zero-I/O trên CPU, hoặc `Required Auth` đối chiếu O(1) trên Redis).
   - `IamRateLimitGuard`: Bảo vệ bề mặt công khai chống Brute-force / CPU DoS trước khi chạm Argon2id hay PostgreSQL.
   - `ShopContextGuard` & `PermissionsGuard`: Kiểm tra ngữ cảnh `x-shop-id` (trên `seller-api`) và quyền nguyên tử RBAC.
4. **`ZodValidationPipe` (`APP_PIPE` hoặc inline `@Param`):** Tự động kiểm tra dữ liệu đầu vào theo Zod v4 schema và dịch thông báo lỗi theo `CLS_KEYS.LOCALE` (giữ bất biến `error.code === 'VALIDATION_FAILED'`, `errors[].field`, `errors[].code`); sai dữ liệu ném `ValidationException`.
5. **Thin Controller (`apps/*/src/modules/<domain>`) → Domain Service (`@libs/modules/<domain>`):**
   - Thực thi tác vụ CPU nặng bên ngoài transaction → chạy SQL trong `this.databaseService.transaction(...)` → sau khi `COMMIT` mới cập nhật/xóa Redis hoặc đóng gói `createAsyncContextEnvelope(payload)` bắn sự kiện sang Worker.
6. **Đầu ra đối xứng:**
   - **Thành công (`ResponseInterceptor`):** `{ "success": true, "data": { ... } }` *(bỏ qua với `204 No Content`, `StreamableFile` hoặc `@RawResponse()`)*.
   - **Thất bại (`HttpExceptionFilter` + `mapExceptionToHttpError`):** `{ "success": false, "error": { "code": "...", "message": "..." } }` đã dịch theo `locale` (giữ bất biến `error.code`, tự ẩn chi tiết lỗi `>= 500` trên Production và luôn gắn `Content-Language`).

### Bảng Ánh Xạ `ERROR_CATEGORIES` Sang HTTP Status
- `UNAUTHORIZED` → `401 Unauthorized`
- `FORBIDDEN` → `403 Forbidden`
- `NOT_FOUND` → `404 Not Found`
- `CONFLICT` → `409 Conflict`
- `BUSINESS_RULE` → `422 Unprocessable Entity`
- `TOO_MANY_REQUESTS` → `429 Too Many Requests` *(hỗ trợ đính kèm header `Retry-After`)*

---

## 5. Cơ Chế Giao Dịch Database Tự Động Qua CLS (`DatabaseService`)

`DatabaseService` tại `libs/infrastructure/database/database.service.ts` giải quyết triệt để bài toán truyền `tx` lồng nhau:
- Bình thường, `this.databaseService.db` trả về `DrizzleClient` gốc trên `pg.Pool`.
- Khi gọi `await this.databaseService.transaction(async () => { ... })`, `DatabaseService` mở transaction PostgreSQL và cất `currentTx` vào `ClsService` dưới khóa `DATABASE_TX_CLS_KEY`.
- Mọi lời gọi `this.databaseService.db` ở bất kỳ `Repository` hay `Service` của module khác bên trong hàm callback đều **tự động lấy đúng `currentTx` đó** (nếu gọi `.transaction()` lồng nhau sẽ tự tạo **PostgreSQL Savepoint**).

---

## 6. Hạ Tầng Dữ Liệu Môi Trường Local & Test (`docker/`)

`docker/docker-compose.yml` khởi tạo 3 container dùng chung:
- **PostgreSQL 17 (`127.0.0.1:5432`):** Script `docker/postgres/init.sql` tạo sẵn `trendify_dev` (chạy dev server) và `trendify_test` (chạy Jest E2E test — có Double Safety Lock chống xóa nhầm `trendify_dev`).
- **Redis 7 (`127.0.0.1:6379`):** Bật AOF persistence; dùng `DB /0` cho dev server và `DB /1` riêng cho Jest E2E test.
- **RabbitMQ 4 (`127.0.0.1:5672`, Management UI `:15672`):** Hàng đợi tin nhắn kết nối giữa 3 cổng API và `apps/worker`.
