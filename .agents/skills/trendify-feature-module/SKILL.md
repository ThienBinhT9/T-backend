---
name: trendify-feature-module
description: >-
  Scaffolds and updates transport-agnostic domain modules under
  libs/modules/<domain> and wires thin Fastify HTTP controllers, Zod v4 DTOs,
  Swagger decorators, and background worker consumers into apps/client-api,
  apps/seller-api, apps/admin-api, or apps/worker. Use whenever creating or
  modifying business modules, domain policies, services, repositories, error
  definitions, DTO schemas, or HTTP endpoints in trendify-backend.
---

# Quy Chuẩn Cấu Trúc Domain Module & Tầng Giao Vận (`trendify-feature-module`)

Mọi tính năng nghiệp vụ của `trendify-backend` (`iam`, `catalog`, `inventory`, `cart`, `order`, `payment`, `voucher`, `notification`, `health`...) **bắt buộc** tuân thủ thống nhất một khuôn cấu trúc thư mục, hậu tố tên file và ranh giới đóng gói dưới đây để toàn bộ dự án đồng nhất như một người viết.

---

## 1. Bảng 9 Hậu Tố File Chuẩn Hóa Trong `libs/modules/<domain>/`

Tuyệt đối **KHÔNG** tự chế các file/thư mục mập mờ như `utils.ts`, `helpers.ts`, `manager.ts`, `handler.ts`, `facade.ts`, `dao.ts`, `use-cases/`. Mọi file trong `libs/modules/<domain>/` chỉ thuộc đúng 1 trong **9 vai trò** sau (kèm `index.ts` làm cửa xuất Public API duy nhất):

| Hậu tố file chuẩn | Trách nhiệm duy nhất | Được export qua `index.ts`? |
| :--- | :--- | :--- |
| `<domain>.constant.ts` | Hằng số nghiệp vụ, ngưỡng giới hạn, hàm tạo khóa Redis chuẩn hóa của miền. | Chỉ export hằng công khai (nếu cần). |
| `<domain>.error.ts` | Bảng hằng lỗi tập trung `<DOMAIN>_ERRORS` (`satisfies Record<string, DomainErrorDefinition>`). Cấm `HttpException`. | **Có** |
| `<domain>.type.ts` | Kiểu dữ liệu miền & **Public Read Projections** (đã lọc sạch `passwordHash`, secret, cột nhạy cảm). | **Có** |
| `<domain>.schema.ts` | Zod v4 schemas (`z.strictObject`, `z.email()`, `z.uuid()`) & kiểu dữ liệu đầu vào suy diễn (`z.infer`). | **Có** (để `apps/*` bọc `createZodDto`). |
| `<domain>.port.ts` | *(Tùy chọn)* `Symbol` DI Token + Interface cho tích hợp ngoài ranh giới (Email/SMS, Payment, Storage, Guard Port) + adapter `Noop*` mặc định. | **Có** (để E2E override 3rd-party hoặc nối DI). |
| `*.policy.ts` | *(Tùy chọn)* **Luật nghiệp vụ & tính toán thuần túy 100% KHÔNG I/O** (cấm inject DB/Redis): máy trạng thái, tính tiền/giảm giá, tập quyền RBAC → Test bằng **Pure Unit Test** tại `test/unit/<domain>/*.spec.ts`. | Chỉ export hàm/hằng cần dùng chung. |
| `*.repository.ts` | `@Injectable()` truy vấn SQL Drizzle qua getter `this.databaseService.db` (cấm gán sẵn `.db` trong constructor, cấm gọi Redis/Queue). | **CẤM TUYỆT ĐỐI** (khóa kín nội bộ module). |
| `*.service.ts` | `@Injectable()` điều phối nghiệp vụ: gọi `Policy` → tác vụ CPU ngoài Tx → `DatabaseService.transaction()` → bắt lỗi PG constraint đổi sang `DomainException` → cập nhật `CacheService`/`REDIS_CLIENT`/`Port` sau `COMMIT`. | **Chỉ export Public Services** (không export internal helper services). |
| `*.module.ts` | NestJS `@Module` đăng ký providers nội bộ và chỉ `exports` các Public Services / Ports. | **Có** |

---

## 2. Hai Cấp Độ Tổ Chức Thư Mục (`Tier 1` & `Tier 2` — Mở Rộng Mượt Không Đập Phá)

### Cấp độ 1 (`Tier 1` — Module Gọn, 1–2 thực thể như `health`, `voucher`, `cart`)
Đặt phẳng ngay tại `libs/modules/<domain>/`, không tạo thư mục con rỗng dư thừa:

```text
libs/modules/<domain>/
├── index.ts                  # Cửa xuất Public API duy nhất của miền
├── <domain>.module.ts        # Đăng ký AppI18nModule.forFeature('<domain>', join(__dirname, 'locales'))
├── locales/                  # Từ điển đa ngôn ngữ riêng của miền (SWC tự copy sang dist/)
│   ├── vi.json
│   └── en.json
├── <domain>.constant.ts      # (Nếu có)
├── <domain>.error.ts
├── <domain>.type.ts
├── <domain>.schema.ts
├── <domain>.port.ts          # (Nếu có giao tiếp bên thứ 3)
├── <domain>.policy.ts        # (Nếu có thuật toán/luật thuần túy không I/O)
├── <domain>.repository.ts    # Nội bộ — KHÔNG export ra index.ts
└── <domain>.service.ts
```

### Cấp độ 2 (`Tier 2` — Module Lớn / Đa Bề Mặt như `iam`, `catalog`, `order`, `payment`)
Khi miền phục vụ nhiều cổng (`client`, `seller`, `admin`) hoặc có `>= 3` cụm thực thể con, giữ nguyên các file hợp đồng gốc ở ngoài cùng và **chỉ được phép chia đúng 3 loại thư mục con chuẩn** (`policies/`, `shared/`, và `<sub-domain>/`):

```text
libs/modules/<domain>/
├── index.ts                  # Barrel duy nhất xuất ra libs/modules/index.ts
├── <domain>.module.ts        # Root Module (gắn AppI18nModule.forFeature('<domain>', join(__dirname, 'locales')))
├── locales/                  # Từ điển đa ngôn ngữ thống nhất của miền
│   ├── vi.json
│   └── en.json
├── <domain>.constant.ts      # Hằng số & Redis key builders toàn miền
├── <domain>.error.ts         # 1 bảng <DOMAIN>_ERRORS thống nhất toàn miền
├── <domain>.type.ts          # Public Projections & Domain Types dùng chung
├── <domain>.schema.ts        # Zod v4 Input Schemas (hoặc schemas/<nhom>.schema.ts + schemas/index.ts)
├── <domain>.port.ts          # (Tùy chọn) DI Ports giao tiếp bên thứ 3
├── policies/                 # Luật thuần túy KHÔNG I/O -> đối ứng 1-1 với test/unit/<domain>/*.spec.ts
│   └── <ten>.policy.ts
├── shared/                   # Internal Services dùng chung nội bộ giữa các nhánh con (KHÔNG export ra ngoài)
│   ├── <domain>-shared.module.ts
│   └── <ten>.service.ts
└── <sub-domain>/             # Chia theo bề mặt (client/, seller/, admin/) hoặc cụm thực thể (product/, category/)
    ├── <sub-domain>.module.ts
    ├── <ten>.repository.ts
    └── <ten>.service.ts
```

> **Luật Đóng Gói Ranh Giới (`Bounded Context Encapsulation`):**
> - Bên ngoài `libs/modules/<domain>/` (kể cả `apps/*` hay một module nghiệp vụ khác như `order` gọi sang `inventory`) **CHỈ** được import từ `@libs/modules` thông qua những gì `libs/modules/<domain>/index.ts` và `libs/modules/index.ts` xuất công khai.
> - Tuyệt đối cấm import chọc sâu kiểu `@libs/modules/iam/client/client-iam.repository` và cấm module A truy vấn trực tiếp `Repository` của module B (bắt buộc đi qua Public `Service` của module B bên trong cùng một `CLS Transaction`).

---

## 3. Quy Chuẩn Chi Tiết Bên Trong Từng Thành Phần

### A. Định nghĩa bảng lỗi nghiệp vụ (`<domain>.error.ts`) & Từ điển `locales/{vi,en}.json`
Cấm tuyệt đối import `HttpException` vào `libs/modules/**` (đã khóa bởi ESLint) và **cấm hardcode câu chữ thông báo người dùng** trực tiếp trong code lỗi nghiệp vụ. Mọi mã lỗi khai báo `i18nKey: '<domain>:errors.<key>'` (kèm `fallbackMessage` tùy chọn cho stack trace nội bộ) và đăng ký namespace qua `AppI18nModule.forFeature('<domain>', join(__dirname, 'locales'))` trong `<domain>.module.ts`:

```typescript
import { type DomainErrorDefinition, ERROR_CATEGORIES } from '@libs/common';

export const IAM_ERRORS = {
  EMAIL_ALREADY_EXISTS: {
    code: 'IAM_EMAIL_ALREADY_EXISTS',
    category: ERROR_CATEGORIES.CONFLICT,
    i18nKey: 'iam:errors.emailAlreadyExists',
    fallbackMessage: 'Email is already registered',
  },
  INVALID_CREDENTIALS: {
    code: 'IAM_INVALID_CREDENTIALS',
    category: ERROR_CATEGORIES.UNAUTHORIZED,
    i18nKey: 'iam:errors.invalidCredentials',
    fallbackMessage: 'Invalid email or password',
  },
} as const satisfies Record<string, DomainErrorDefinition>;
```

*(Tệp `locales/vi.json` và `locales/en.json` phải đối xứng 100% cây khóa lá và tập biến `{{...}}` — được kiểm định tự động bởi `test/unit/common/i18n.parity.spec.ts`).*

### B. Khai báo Schema bằng cú pháp Zod v4 (`<domain>.schema.ts`)
Dự án dùng **Zod v4** (`zod@^4.6`):
- Dùng hàm định dạng cấp cao nhất của Zod v4: `z.email()`, `z.uuid()`, `z.iso.datetime()`, `z.url()` *(cấm cú pháp Zod v3 cũ `z.string().email()` / `z.string().uuid()`)*.
- Dùng `z.strictObject({ ... })` cho mọi Request Body payload để nếu Client truyền thừa trường nhạy cảm (`isOwner`, `isSuperAdmin`, `balance`...) thì chặn ngay `400 VALIDATION_FAILED`.
- **Cấm nhúng câu thông báo cứng trong Zod schema** (`ZodValidationPipe` tự dịch toàn bộ lỗi chuẩn qua `validation.json`). Với điều kiện `.refine()` đặc thù của miền, truyền khóa dịch qua `params`:
  ```typescript
  slug: z.string().min(3).refine((val) => !RESERVED_SLUGS.has(val), {
    params: {
      i18nKey: 'catalog:validation.reservedSlug',
      i18nArgs: { example: 'my-shop' },
    },
  }),
  ```
- Tuyệt đối không viết Zod schema rải rác bên trong `apps/*`; mọi schema phải định nghĩa tại `libs/modules/<domain>/` để dùng chung và kiểm định tập trung.

### B2. Quy ước Dữ liệu Đa Ngôn Ngữ, Email HTML & Tác vụ Nền (`i18n Rules`)
- **Cột ngôn ngữ ưa thích trong DB:** Bảng tài khoản người dùng / lời mời nhân sự thống nhất dùng cột `locale` (`text('locale').notNull().default('vi')`).
- **Không dịch dữ liệu UGC (`User-Generated Content`):** Tên sản phẩm, mô tả cửa hàng, nội dung đánh giá do người bán/người mua tự nhập giữ nguyên gốc trong DB, không đưa vào hệ thống từ điển `i18n`.
- **Tách khung HTML Email khỏi từ điển văn bản thuần:** Vì lõi `i18next` cấu hình `interpolation.escapeValue: false` để chuỗi JSON API không bị biến dạng ký tự `'`, `&`, `/`, các tệp `locales/*.json` chỉ chứa văn bản thuần. Khi module gửi Email dựng giao diện HTML, bắt buộc thực hiện HTML-escape toàn bộ dữ liệu đầu vào của người dùng ngay tại tầng template HTML chống HTML/XSS Injection.
- **Lan truyền ngữ cảnh sang Worker:** Khi đẩy message/job sang hàng đợi, Producer bọc payload qua `createAsyncContextEnvelope(payload, { locale: recipientLocale })` và Consumer tại `apps/worker` mở ngữ cảnh qua `await runWithAsyncContext(this.cls, envelope, async () => { ... })`.

### C. Thứ tự 5 Bước Chuẩn Trong Phương Thức Ghi Dữ Liệu Của `*.service.ts`
1. **Chuẩn hóa & Kiểm tra `Policy` / Rate-limit đầu vào** (trim/lowercase, kiểm tra máy trạng thái, `Grant-Ceiling`...).
2. **Thực thi tác vụ nặng CPU ngoài Transaction** (VD: `argon2.hash`, `argon2.verify`).
3. **Mở `await this.databaseService.transaction(async () => { ... })`:** Chỉ thực thi truy vấn SQL qua `Repository`, bắt lỗi ràng buộc PostgreSQL (`isPgUniqueViolation` `23505`) đổi sang `DomainException`.
4. **Sau khi `COMMIT` thành công:** Mới thực hiện `CacheService.del/set`, cập nhật khóa `REDIS_CLIENT` hoặc bắn sự kiện qua `Port` / `RabbitMQ`.
5. **Ánh xạ sang `Public Projection` (`<domain>.type.ts`):** Lọc bỏ 100% trường nhạy cảm trước khi trả về.

---

## 4. Quy Chuẩn Đối Xứng 1-1 Ở Tầng Giao Vận `apps/*` Và Thư Mục `test/`

Tên thư mục con trong `apps/*/src/modules/<domain>/` và `test/{unit,e2e}/<domain>/` **phải khớp tên `<domain>`** với `libs/modules/<domain>/`:

```text
apps/<client-api | seller-api | admin-api>/src/modules/<domain>/
├── <resource>.dto.ts         # Chỉ bọc createZodDto(<SchemaTuLibsModules>)
└── <resource>.controller.ts  # Thin Fastify Controller (@Controller không ghi '/v1', gắn Guard + Swagger)

apps/worker/src/modules/<domain>/   # (Chỉ tạo khi miền có xử lý nền hoặc Cron)
├── <job>.consumer.ts         # Mở runWithAsyncContext(this.cls, envelope, ...) nạp correlationId + locale, xử lý Idempotent
└── <job>.cron.ts

test/
├── unit/<domain>/            # Pure Unit Tests cho libs/modules/<domain>/policies/*.policy.ts
│   └── <policy>.spec.ts
└── e2e/<domain>/             # Behavioral E2E & Concurrency Tests trên trendify_test & Redis /1
    └── <slice>.e2e-spec.ts
```

### Quy tắc bắt buộc cho Thin Controller (`apps/*/src/modules/<domain>/*.controller.ts`):
- **Không ghi `/v1` trong `@Controller(...)`** (đã bật sẵn URI Versioning `defaultVersion: '1'` toàn cục trong `configureHttpApp`).
- Tham số lẻ trên URL validate bằng `@Param('id', new ZodValidationPipe(z.uuid())) id: string`.
- Trả về dữ liệu thô (`return result;`) để `ResponseInterceptor` tự gói `{ success: true, data }`; với API xóa rỗng gắn `@HttpCode(HttpStatus.NO_CONTENT)` (`204`).
- Gắn rõ Decorator phân quyền của đúng bề mặt (`@Public()`, `@OptionalAuth()`, `@RequireShopPermissions(...)`, `@RequireAdminPermissions(...)`) và gắn `@ApiTags(...)` + `@ApiOperation({ summary: '...' })`.
- Nếu cần chạm đối tượng HTTP cấp thấp, chỉ dùng kiểu `FastifyRequest` / `FastifyReply` từ `fastify`.

---

## 5. Kiểm Chứng Trước Khi Báo Hoàn Tất

Chạy `yarn typecheck && yarn lint` ngay sau khi nối xong module, và bắt buộc chạy `yarn verify` xanh 100% sau khi hoàn tất bộ test.
