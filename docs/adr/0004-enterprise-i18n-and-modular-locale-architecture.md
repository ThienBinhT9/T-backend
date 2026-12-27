# ADR-0004: Kiến Trúc Đa Ngôn Ngữ Enterprise GitOps (`i18next` JSON v4), Phân Tầng Từ Điển Theo Module & Lan Truyền `Locale` Qua CLS

- **Trạng thái:** Đã chấp thuận (Accepted)
- **Ngày ghi nhận:** 2026-12-27
- **Phạm vi ảnh hưởng:** `apps/*`, `@libs/config`, `@libs/common`, `@libs/modules/*`, `nest-cli.json`, `test/*`

---

## Bối Cảnh (Context)

Hệ thống `trendify-backend` cần một nền tảng Đa ngôn ngữ (`i18n`) thống nhất cho cả 3 cổng HTTP (**Client API**, **Seller API**, **Admin API**) lẫn tiến trình nền **Worker** (`apps/worker`), mặc định Tiếng Việt (`vi`), hỗ trợ Tiếng Anh (`en`) và mở rộng thêm ngôn ngữ mới (`ja`, `ko`, `th`...) mà không phải sửa lại kiến trúc.

Thiết kế phải giải quyết đồng thời 4 ràng buộc thực tế ở quy mô vận hành doanh nghiệp:
1. **Quy trình độc lập cho Đội Biên dịch (Localization Team):** Biên dịch viên làm việc trực tiếp trên các công cụ quản trị dịch thuật (TMS như Lokalise / Crowdin / Phrase) mà không phải sửa mã nguồn TypeScript, đồng thời hệ thống phải có chốt chặn tự động ngăn bản dịch thiếu key hoặc làm sai lệch biến nội suy (`{{param}}`) lọt lên Production.
2. **Bảo toàn hiệu năng Zero-I/O & sự tinh khiết của JWT ([ADR-0002](./0002-four-surface-and-hybrid-session-architecture.md)):** Phải phục vụ được cả **Guest** (qua header) lẫn tài khoản đã đăng nhập (có lưu ngôn ngữ `locale`) mà không phát sinh bất kỳ truy vấn PostgreSQL/Redis nào trên đường nóng HTTP, và không nhồi cài đặt giao diện người dùng vào bên trong JWT bảo mật.
3. **Giữ vững ranh giới Monorepo một chiều ([ADR-0001](./0001-core-foundation-architecture.md)):** `@libs/common` không được phình to hoặc dính líu ngược tới từ điển nghiệp vụ của từng **Domain Module** (`iam`, `catalog`, `order`...).
4. **Đa ngôn ngữ cho tác vụ bất đồng bộ tại Worker:** Các luồng gửi email, thông báo hệ thống ngoài vòng đời HTTP phải biết chính xác ngôn ngữ của người nhận với `0` truy vấn DB phát sinh thêm.

---

## Các Quyết Định Kiến Trúc (Decisions)

### 1. Động Cơ `i18next` (Chuẩn JSON v4) Bọc Trong `AppI18nModule` Gắn Thẳng `nestjs-cls` & Nạp 100% RAM Lúc Khởi Động
- Sử dụng trực tiếp lõi `i18next` (`0` phụ thuộc con, định dạng JSON v4 chuẩn công nghiệp tương thích gốc với Lokalise/Crowdin/Phrase và đồng bộ cú pháp `{{param}}`, `_one/_other`, `$t(...)` với hệ sinh thái Web/Mobile hiện đại).
- Đóng gói `i18next` thành `@Global() AppI18nModule` / `I18nService` chuẩn DI của NestJS tại `@libs/common`, đọc trực tiếp `CLS_KEYS.LOCALE` từ `nestjs-cls` duy nhất của dự án cho cả HTTP lẫn `apps/worker`.
- Bật `"copyFiles": true` cho trình biên dịch SWC trong `nest-cli.json`; toàn bộ tệp `.json` được nạp lên RAM một lần duy nhất khi tiến trình khởi động (`0ms` Disk/DB/Redis I/O trên đường nóng).

### 2. Phân Tầng Tài Nguyên `Co-located Modular Locales` & Chốt Chặn `CI Parity Gate`
- **Từ điển nền tảng (`AppI18nModule.forRoot()`):** Tầng `@libs/common` chỉ chứa `libs/common/i18n/locales/{vi,en}/{common,validation}.json` phục vụ lỗi khung HTTP/hệ thống (`COMMON_ERROR_CODES`) và thông báo kiểm tra kiểu dữ liệu của `ZodValidationPipe`.
- **Từ điển đặc thù từng miền (`AppI18nModule.forFeature('<domain>', ...)`):** Mỗi **Domain Module** tự giữ thư mục từ điển riêng tại `libs/modules/<domain>/locales/{vi,en}.json` và tự đăng ký **Locale Namespace** của mình lên RAM khi khởi tạo module. Hệ thống TMS đồng bộ trực tiếp qua cấu hình đường dẫn glob của Monorepo (`libs/modules/*/locales/{locale}.json`).
- **Không hardcode câu chữ trong code nghiệp vụ & schema:** `DomainErrorDefinition` sử dụng `i18nKey` thay cho chuỗi cứng; `ZodValidationPipe` dịch theo `issue.code` và `params.i18nKey` (cho `.refine()`) qua `validation.json`, giữ `z.locales[locale]()` gốc của Zod v4 làm lưới dự phòng cuối cùng.
- **Chốt chặn kiểm toán tự động trong `yarn verify` (`CI Translation Parity Gate`):** Quét toàn bộ `libs/**/locales/**/*.json` để chặn cứng mọi Pull Request từ TMS nếu lệch cây key giữa `vi` và các ngôn ngữ trong `SUPPORTED_LOCALES`, rỗng nội dung, mất hoặc đổi tên biến `{{placeholder}}`, hoặc có mã lỗi trong code trỏ tới `i18nKey` không tồn tại.

### 3. Tách Bạch Phân Giải `Locale` Trên HTTP (`Header → CLS`) Và Cài Đặt `locale` Trong DB (`0` Extra DB Query, Tinh Khiết JWT)
- **Trên luồng HTTP (`AppClsModule.forHttp()`):** Phân giải **Locale** đúng 1 lần tại hook `onRequest` theo thứ tự ưu tiên:
  1. Header chủ động từ ứng dụng: `x-locale`
  2. Header trình duyệt/thiết bị: `Accept-Language` (parse chuẩn RFC 9110 có trọng số `q`)
  3. Mặc định an toàn: `DEFAULT_LOCALE = 'vi'` (mọi mã lạ chưa hỗ trợ đều hạ cấp về `'vi'`)
  Lưu kết quả vào `CLS_KEYS.LOCALE` và trả kèm response header `Content-Language` (mở CORS cho `x-locale` và `content-language`).
- **Với tài khoản đã đăng nhập:** Lưu cột chuẩn **`locale`** (theo chuẩn OpenID Connect Standard Claim, mặc định `'vi'`) trên các bảng định danh tài khoản và trả kèm trong phản hồi `/login`, `/me` để HTTP Client Interceptor của Web/Mobile tự đồng bộ đa thiết bị và đính `x-locale` cho mọi request sau đó. Tuyệt đối **không** nhồi cài đặt hiển thị vào JWT `Access Token` và **không** chạy truy vấn `SELECT` xuống PostgreSQL trên từng HTTP request để tìm ngôn ngữ.

### 4. Lan Truyền Sang `apps/worker` Qua `Async Context Envelope` & Tách Khung HTML Khỏi Văn Bản Dịch
- Mọi thông điệp đẩy sang RabbitMQ hoặc Outbound Port đều bọc trong **`Async Context Envelope`** mang `{ correlationId, locale }`:
  - Với người nhận đã có tài khoản trong DB: lấy luôn cột `locale` đi kèm dòng dữ liệu vốn đã được đọc sẵn trong luồng nghiệp vụ hoặc câu truy vấn Cron (`0` query phát sinh).
  - Với người nhận chưa có tài khoản (ví dụ: email mời nhân sự mới): chốt `locale` ngay tại thời điểm tạo yêu cầu và đính sẵn vào gói tin.
- Tại `apps/worker`, helper chạy tác vụ tự mở `cls.run` nạp sẵn `CORRELATION_ID` và `LOCALE` trước khi gọi xuống `@libs/modules`.
- Với mẫu Email/Thông báo, tách khung layout HTML cố định trong mã nguồn khỏi phần câu chữ thuần văn bản trong tệp `.json` để Biên dịch viên trên TMS không bao giờ làm vỡ thẻ HTML.

### 5. Ranh Giới Dữ Liệu Nghiệp Vụ Trong Database (Cởi Bỏ Đa Ngôn Ngữ Khỏi Dữ Liệu `UGC`)
- Toàn bộ dữ liệu do **User** và người bán (**Shop Owner** / **Shop Member**) tự nhập (`Sản phẩm`, tên `Shop`, đánh giá/bình luận, tên `Shop Role` tùy chỉnh...) giữ nguyên cột `text` đơn ngữ gốc, tuyệt đối không dịch trong Database.
- Riêng phương án lưu trữ đa ngôn ngữ cho dữ liệu khung do **Platform Admin** quản trị (`Category`, `Attribute`) được hoãn lại và sẽ chốt chuyên biệt khi bước vào pha đặc tả miền `Catalog` (tuân thủ nguyên tắc YAGNI).

---

## Các Phương Án Đã Cân Nhắc & Lý Do Loại Bỏ (Considered Options)

- **Nhúng trực tiếp từ điển `vi`/`en` trong file TypeScript (`*.error.ts`):** Giữ kiểm tra kiểu biên dịch tốt nhưng khóa chặt đội Biên dịch khỏi quy trình làm việc độc lập trên TMS (Lokalise/Crowdin), buộc mọi thay đổi câu chữ phải đi qua lập trình viên.
- **Dùng nguyên gói `nestjs-i18n` mặc định:** Tạo thêm một `AsyncLocalStorage` thứ hai chồng lên `nestjs-cls`, dư thừa toàn bộ tầng tích hợp `class-validator` (`I18nValidationPipe`), và bộ thay biến `string-format` mặc định khác với chuẩn `i18next` JSON v4 (`{{param}}`, `_one/_other`) mà hệ sinh thái Web/Mobile và TMS đang dùng.
- **Gom toàn bộ file JSON của mọi miền nghiệp vụ xuống `libs/common/`:** Phá vỡ tính đóng gói Bounded Context của **Domain Module**, làm tầng đáy `@libs/common` phải biết tới các miền nghiệp vụ bên trên.
- **Nhúng claim `loc` vào JWT `Access Token` hoặc truy vấn DB khi thiếu header trên HTTP:** Nhúng vào JWT làm lẫn cài đặt hiển thị vào token bảo mật (và phải đồng bộ thêm lên Redis Auth); truy vấn DB khi thiếu header tạo lỗ hổng phá vỡ thiết kế Zero-I/O của các API `@OptionalAuth()` chịu tải cao.
- **Bảng ghi đè bản dịch nóng trong DB/Redis (`Live CMS Override`):** Phát sinh gánh nặng đồng bộ cache in-memory phân tán trên 4 tiến trình `apps/*`, rủi ro lệch pha ("split-brain") giữa Git và DB, và bỏ qua cổng kiểm định CI chống sửa nhầm biến `{{placeholder}}`.

---

## Hệ Quả & Ràng Buộc (Consequences)

- **Tích cực:**
  - Tách bạch rõ vai trò giữa Kỹ sư Backend (quản lý mã lỗi & `i18nKey`) và Đội Biên dịch (cập nhật `.json` qua TMS Pull Request), nhưng vẫn đảm bảo an toàn Production nhờ CI Parity Gate.
  - Chi phí hiệu năng lúc chạy bằng `0` I/O (thuần RAM) trên cả HTTP lẫn Worker; mở rộng thêm ngôn ngữ thứ 3+ không phải sửa lại kiến trúc.
  - Giữ ranh giới từng **Domain Module** khép kín hoàn toàn và giữ tầng JWT/Redis của xác thực sạch 100%.
- **Ràng buộc bắt buộc:**
  - Mọi cập nhật câu chữ hệ thống từ Đội Biên dịch đi qua quy trình CI/CD GitOps (merge PR → deploy), không sửa nóng trực tiếp trên DB Production.
  - Đội Web/Mobile cần đính kèm header `x-locale` thông qua HTTP Client Interceptor tập trung (lấy từ ngôn ngữ UI hiện tại, vốn đã đồng bộ từ trường `locale` trong `/login` hoặc `/me`).
  - Lập trình viên và AI Agents bắt buộc cài đặt `i18next` qua phê duyệt `Force Ask` khi triển khai Pha 3, đồng thời cập nhật `nest-cli.json` (`copyFiles: true`) và tuân thủ khuôn `locales/{vi,en}.json` cho mọi **Domain Module** mới.
