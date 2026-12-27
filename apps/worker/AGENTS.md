# Worker Rules (`apps/worker/AGENTS.md`)

Luật bổ sung bắt buộc khi làm việc trong tiến trình chạy ngầm `apps/worker` (kế thừa toàn bộ luật gốc tại `/AGENTS.md`):

1. **Không có Ngữ cảnh HTTP:**
   - `apps/worker` khởi chạy bằng `NestFactory.createApplicationContext(WorkerModule)` và dùng `AppClsModule.forWorker()`. Tuyệt đối không giả định có HTTP Request/Response, Cookie hay HTTP Guard tại đây.
2. **Bắt buộc Khởi tạo Ngữ cảnh CLS (`correlationId` + `locale`) cho Mỗi Job / Message:**
   - Ở phía Producer (HTTP API hoặc Scheduler), luôn đóng gói message bằng `createAsyncContextEnvelope(payload, options)` từ `@libs/common` để đính kèm `{ correlationId, locale, payload }`.
   - Mỗi khi nhận 1 message từ RabbitMQ hoặc kích hoạt 1 Cron tick, Consumer/Scheduler bắt buộc bọc toàn bộ luồng xử lý bằng `await runWithAsyncContext(this.cls, envelope, async () => { ... })` từ `@libs/common` để nạp đồng thời cả `CLS_KEYS.CORRELATION_ID` lẫn `CLS_KEYS.LOCALE` (tự động chuẩn hóa hoặc hạ cấp mã ngôn ngữ lạ/thiếu về `'vi'`) trước khi gọi xuống `@libs/modules` hay `I18nService`. Nếu thiếu bước này, `DatabaseService.transaction()`, bản dịch thông báo và truy vết log theo `correlationId` sẽ mất liên kết.
3. **Tính Lũy Đẳng (Idempotency) là Bắt Buộc:**
   - RabbitMQ hoạt động theo mô hình *At-least-once delivery* (1 message có thể được gửi lặp lại khi mạng chập chờn hoặc worker restart).
   - Mọi job handler ghi dữ liệu/trừ tiền/gửi thông báo phải thiết kế **Idempotent** (kiểm tra trạng thái hiện tại, dùng unique constraint / idempotency key hoặc cập nhật có điều kiện nguyên tử trong DB) sao cho chạy lại 2 lần không sinh tác dụng phụ sai lệch.
4. **Chiến lược Lỗi, Retry & Dead-Letter:**
   - Phân biệt rõ **Lỗi tạm thời** (timeout mạng, DB bận → cho phép retry có backoff) và **Lỗi nghiệp vụ vĩnh viễn** (`DomainException` hoặc dữ liệu sai schema Zod → log rõ nguyên nhân kèm `correlationId` và đẩy sang Dead-Letter / đánh dấu failed ngay, tuyệt đối không retry vô hạn gây nghẽn hàng đợi).
5. **Graceful Shutdown:**
   - Mọi consumer/timer tự viết phải giải phóng kết nối và ngừng nhận message mới trong `OnApplicationShutdown` / `BeforeApplicationShutdown` để khớp với `app.enableShutdownHooks()` trong `main.ts`.
