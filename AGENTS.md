# Trendify Backend — Project Rules (`AGENTS.md`)

Hệ thống Backend xây dựng trên **NestJS 11 Monorepo + Fastify + SWC + Drizzle ORM (PostgreSQL 17) + Redis 7 + RabbitMQ 4 + Zod v4** (Node.js `>= 22`, package manager: `yarn`).

Tài liệu bối cảnh sản phẩm & quy mô chịu tải nằm tại `docs/PRODUCT_CONTEXT.md`, chi tiết kiến trúc kỹ thuật nằm tại `docs/ARCHITECTURE.md`. Trước khi thiết kế hoặc sửa đổi tính năng, luôn đối chiếu `docs/PRODUCT_CONTEXT.md`, `GLOSSARY.md` và `docs/adr/`.

---

## 1. Ranh Giới Kiến Trúc Monorepo (Bắt Buộc)

- **`apps/client-api`, `apps/seller-api` & `apps/admin-api` (HTTP Transport Layer mỏng):**
  - Chỉ chứa `main.ts`, root module và các HTTP Controllers mỏng (nhận DTO, gọi Service từ `@libs/modules`, gắn Swagger decorators).
  - Tuyệt đối không viết câu truy vấn Drizzle/SQL, logic tính toán nghiệp vụ hay gọi trực tiếp Redis/RabbitMQ client tại `apps/*`.
- **`apps/worker` (Background Consumer & Cron Layer mỏng):**
  - Chạy bằng `NestFactory.createApplicationContext` (không mở cổng HTTP). Xem thêm luật riêng tại `apps/worker/AGENTS.md`.
- **`libs/` (Shared Core — Import qua path alias `@libs/*`):**
  - `@libs/config`: Biến môi trường validate bằng Zod v4 (`config.schema.ts`) và các config namespaces.
  - `@libs/common`: CLS context, `createZodDto`, `ZodValidationPipe`, `DomainException`, `HttpExceptionFilter`, `ResponseInterceptor`.
  - `@libs/infrastructure`: Kết nối hạ tầng dùng chung (`DatabaseService`, `CacheService`, `queue`).
  - `@libs/modules`: Toàn bộ các module nghiệp vụ (Domain Services, Repositories, Use-cases, Domain Error Definitions).
- **Chiều phụ thuộc một chiều:** `apps/*` → `@libs/modules` → `@libs/infrastructure` → `@libs/common` & `@libs/config`. Tuyệt đối không import ngược từ `libs/` ra `apps/` (đã khóa cứng bởi ESLint).

---

## 2. Quy Chuẩn Kỹ Thuật Cốt Lõi (Không Được Phá Vỡ)

1. **HTTP Engine là Fastify (`@nestjs/platform-fastify`), KHÔNG dùng Express:**
   - Không dùng type/API của Express (`express.Request`, `res.status().json()`, middleware Express thuần). Nếu cần thao tác tầng HTTP thấp, dùng `FastifyRequest` và `FastifyReply` từ `fastify`.
   - Mọi HTTP route đều tuân thủ URI Versioning mặc định `/v1/...`.
2. **Validation & DTO bằng Zod v4 (`zod@^4`):**
   - Không cài hoặc sử dụng `class-validator` / `class-transformer`.
   - Mọi Request Body/Query DTO phải khai báo bằng Zod schema và bọc qua `createZodDto(schema)` từ `@libs/common` để `ZodValidationPipe` toàn cục tự động validate và suy diễn kiểu TypeScript.
   - Tham số lẻ trên route dùng `new ZodValidationPipe(z.uuid())` (lưu ý dùng cú pháp Zod v4).
3. **Xử lý Lỗi Độc lập Giao thức (`DomainException`):**
   - Trong `libs/modules/**`, **CẤM** import hoặc ném `HttpException` (`BadRequestException`, `NotFoundException`, v.v. từ `@nestjs/common`).
   - Mỗi domain module định nghĩa bảng hằng lỗi theo khuôn `DomainErrorDefinition` (`{ code, category: ERROR_CATEGORIES.*, message }`) và ném `new DomainException(ERROR_DEF, { metadata, cause })`. `HttpExceptionFilter` sẽ tự ánh xạ sang HTTP status và JSON `{ success: false, error }`.
4. **Phản hồi Chuẩn hóa (`ResponseInterceptor`):**
   - Controller chỉ trả về dữ liệu thô (`return result;`). `ResponseInterceptor` tự động bọc thành `{ success: true, data }`.
   - Chỉ gắn `@RawResponse()` từ `@libs/common` cho các endpoint đặc biệt không dùng envelope (như webhook raw hoặc metrics).
5. **Truy cập Database & Giao dịch CLS (`DatabaseService`):**
   - Luôn truy vấn qua getter `this.databaseService.db` (tự động nhận diện transaction đang mở trong `nestjs-cls` hoặc fallback về pool mặc định).
   - Khi cần gom giao dịch nhiều bước/nhiều service, bọc bằng `await this.databaseService.transaction(async () => { ... })`. **Không** truyền tay tham số `tx` xuyên qua chữ ký các hàm service/repository (hỗ trợ sẵn cả nested transaction/savepoint qua CLS).
   - Bảng Drizzle khai báo tại `libs/infrastructure/database/schema/` và export qua `schema/index.ts`, tuân thủ `casing: 'snake_case'`.
6. **Cache Chịu Tải (`CacheService`):**
   - Dùng `CacheService` từ `@libs/infrastructure` (đã tích hợp sẵn Fail-open, Singleflight `getOrSet`, TTL Jitter và `UNLINK`), không gọi `ioredis` thô trực tiếp trong business service trừ khi dùng cấu trúc dữ liệu Redis chuyên biệt (Lua script, Sorted Set, Stream).

---

## 3. Công Cụ, Câu Lệnh & Kỷ Luật Kiểm Chứng

- **Package Manager:** Chỉ dùng `yarn` (cấm chạy `npm` hoặc `pnpm`).
- **Migration Database:**
  - Sinh migration từ schema: `yarn db:generate`
  - Chạy migration cho môi trường Dev (`trendify_dev`): `yarn db:migrate`
  - Chạy migration cho môi trường Test (`trendify_test`): `NODE_ENV=test yarn db:migrate`
- **Quy chuẩn Kiểm thử (`Testing Trophy` — Gom 100% file test vào `test/`, giữ `apps/` và `libs/` thuần code thật):**
  - **Pure Unit Test (`test/unit/**/*.spec.ts`):** Chỉ viết cho các hàm/class tính toán logic thuần túy không phụ thuộc I/O. Cấm viết Unit Test kiểu mock giả Drizzle/Redis.
  - **Behavioral E2E & Concurrency Test (`test/e2e/**/*.e2e-spec.ts`):** Kiểm thử hành vi thực tế từ HTTP Fastify xuống PostgreSQL `trendify_test` và Redis `/1`. Xem luật bắt buộc tại `test/AGENTS.md`.
- **Trước khi tuyên bố hoàn thành bất kỳ thay đổi code nào**, bắt buộc chạy phễu kiểm chứng chuẩn và xác nhận pass sạch 100%:
  - `yarn verify` *(gộp tuần tự: `yarn typecheck && yarn lint && yarn test && yarn test:e2e`)*.

---

## 4. Phân Quyền & Rào Chắn An Toàn (`Permissions & Safety Guardrails`)

Mọi thao tác của AI Agent đều chịu sự kiểm soát cứng của `.agents/hooks.json` (`scripts/ai-hooks/pre-tool-guard.mjs`) theo 3 mức:

- **Tự chủ thực hiện (`Allow`):** Đọc/ghi mã nguồn & tài liệu trong phạm vi task, truy vấn DB chỉ-đọc qua MCP `trendify-postgres`, chạy kiểm thử/biên dịch (`yarn verify`, `yarn test`, `yarn typecheck`, `yarn lint`, `git status`, `git diff`).
- **Bắt buộc xin phê duyệt con người (`Force Ask`):** Cài thêm/gỡ bỏ thư viện bên thứ 3 (`yarn add/remove/upgrade`), chạy lệnh Git tác động nhánh/lịch sử hoặc xóa thay đổi cục bộ (`git push`, `git reset --hard`, `git clean`, `git merge/rebase`), hoặc chỉnh sửa chính các file rào chắn (`hooks.json`, `scripts/ai-hooks/*`, `eslint.config.mjs`). Không tự ý cài thư viện ngoài khi chưa thảo luận với người dùng.
- **Cấm tuyệt đối (`Deny`):** Đọc hoặc in `.env.production`, dùng `npm`/`pnpm`, xóa Volume Docker hoặc `DROP DATABASE`, và sửa tay/xóa các file `.sql` đã sinh trong `libs/infrastructure/database/migrations/`.

---

## Agent skills

### Issue tracker

Specs, decision maps, và implementation tickets của dự án được lưu dưới dạng Local Markdown tại `.scratch/<feature-slug>/`. Xem chi tiết tại `docs/agents/issue-tracker.md`.

### Triage labels

Sử dụng 5 nhãn phân loại mặc định (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). Xem `docs/agents/triage-labels.md`.

### Domain docs

Bố cục Single-context với từ điển nghiệp vụ tại `GLOSSARY.md` và biên bản kiến trúc tại `docs/adr/`. Xem `docs/agents/domain.md`.
