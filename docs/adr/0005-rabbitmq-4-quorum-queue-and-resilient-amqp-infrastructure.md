# ADR-0005: Hạ Tầng Kết Nối RabbitMQ 4 Tự Phục Hồi (`amqplib`), Topology Bộ 3 `Quorum + Retry TTL + DLQ` & Cô Lập Vhost Kiểm Thử

- **Trạng thái:** Đã chấp thuận (Accepted)
- **Ngày ghi nhận:** 2026-12-27
- **Phạm vi ảnh hưởng:** `apps/*`, `@libs/config`, `@libs/infrastructure`, `@libs/modules/health`, `docker/*`, `test/*`

---

## Bối Cảnh (Context)

Hệ thống `trendify-backend` vận hành trên 4 tiến trình độc lập (**Client API**, **Seller API**, **Admin API** đóng vai trò Producer và **Worker** đóng vai trò Consumer/Scheduler) cùng kết nối vào một cụm **RabbitMQ 4** duy nhất ([ADR-0001](./0001-core-foundation-architecture.md), [ADR-0002](./0002-four-surface-and-hybrid-session-architecture.md)) và truyền ngữ cảnh đa ngôn ngữ/truy vết qua **Async Context Envelope** ([ADR-0004](./0004-enterprise-i18n-and-modular-locale-architecture.md)).

Tầng hạ tầng hàng đợi dùng chung tại `libs/infrastructure/queue` cần giải quyết đồng thời 5 bài toán kỹ thuật cốt lõi ở quy mô chịu tải cao:
1. **Phục hồi kết nối & cô lập lỗi AMQP Channel:** Giao thức AMQP 0-9-1 hủy ngay Channel khi phát sinh lỗi giao thức cấp channel, và hủy toàn bộ Channel/Consumer trong RAM khi Broker khởi động lại; đồng thời vào giờ cao điểm Flash Sale, việc đệm message chờ gửi trên RAM khi đứt mạng sẽ gây tràn bộ nhớ (`OOM`) trên các cổng HTTP API.
2. **Chống bão Retry `0ms` & chống nghẽn Poison Message trên RabbitMQ 4 gốc:** Image chuẩn `rabbitmq:4-management-alpine` không cài sẵn plugin Erlang bên thứ 3; lệnh `nack(requeue=true)` thuần trả message lại hàng đợi ngay lập tức (`0ms`) gây dập dồn vào DB đang nghẽn, trong khi lỗi nghiệp vụ (`DomainException`) hoặc sai lược đồ Zod tuyệt đối không được phép quay vòng.
3. **An toàn khi tắt tiến trình (`SIGTERM` Graceful Shutdown):** Đóng Channel đột ngột khi job trong `apps/worker` đang dở giao dịch DB sẽ làm lệnh `ack()` cuối hàm thất bại và gây xử lý lặp không cần thiết.
4. **Ngăn chặn giao tiếp mạng bên trong giao dịch DB (`CLS Transaction`):** Gọi `publish()` bên trong `DatabaseService.transaction()` vừa giam kết nối `PG_POOL` chờ mạng, vừa gây lỗi *Worker đọc trước khi DB Commit* hoặc *bắn message ma khi DB Rollback*.
5. **Cô lập tuyệt đối môi trường `NODE_ENV=test` không phá Volume Docker:** Cả `.env.development` và `.env.test` không được phép dùng chung không gian hàng đợi khiến `dev:worker` cướp message của E2E test, nhưng giải pháp cô lập phải hoạt động ngay trên volume `rabbitmq_data` đã tồn tại mà không cần chạy `docker compose down -v` (vốn bị cấm bởi rào chắn an toàn của dự án).

---

## Các Quyết Định Kiến Trúc (Decisions)

### 1. Sử Dụng `amqplib` Thuần + Bộ Điều Phối Kết Nối/Channel Tự Chủ (`Fail-Fast`, Tách Channel, Graceful Shutdown 2 Pha)
- Chỉ sử dụng duy nhất driver giao thức chuẩn `amqplib` (kèm `@types/amqplib`), đóng gói hoàn toàn bên trong `@Global() QueueModule` và `QueueService` tại `@libs/infrastructure` (không lộ kiểu `amqplib` thô ra `@libs/modules` hay `apps/*`).
- **Mô hình 1 TCP Connection — Đa Channel Cô lập theo Vai trò:**
  - **1 `ConfirmChannel` riêng cho chiều Publish:** Mọi lệnh `publish` bắt buộc bật `persistent: true` và chờ Broker xác nhận ghi đĩa (*Publisher Confirms*) trong ngưỡng `publishTimeoutMs` (chống treo vô hạn khi Broker rơi vào trạng thái `blocked` do đầy đĩa/RAM).
  - **Mỗi Consumer 1 `Channel` độc lập:** Cô lập cấu hình `prefetch` riêng cho từng consumer và đảm bảo sự cố ở một consumer không kéo sập consumer khác hay làm gián đoạn chiều Publish.
- **Tự động Phục hồi & Không Đệm Ngầm Trên RAM (`0` Offline Queue):**
  - Khi đang mất kết nối tới RabbitMQ, `publish()` trả lỗi **Fail-fast tức thì** (đồng bộ triết lý `enableOfflineQueue: false` của `CacheModule` tại [ADR-0001](./0001-core-foundation-architecture.md)), bảo vệ tuyệt đối RAM của 3 cổng HTTP API.
  - Bộ điều phối lưu sổ đăng ký (`Topology & Consumer Registry`) để tự động kết nối lại theo Exponential Backoff + Jitter (có Singleflight chống bão reconnect chồng chéo), tự khai báo lại toàn bộ Exchange/Queue và gắn lại toàn bộ Consumer listener ngay khi kết nối phục hồi (hoặc tự dựng lại riêng lẻ 1 Channel nếu chỉ Channel đó bị đóng).
- **Graceful Shutdown 2 Pha (`OnApplicationShutdown`):**
  - *Pha 1 (Ngắt nhận & Xả tải):* Gửi `basic.cancel(consumerTag)` cho toàn bộ consumer để Broker ngừng đẩy message mới, sau đó chờ toàn bộ in-flight handlers đang chạy trong `runWithAsyncContext` hoàn tất `ack/nack` (và các lệnh `publish` đang chờ confirm kết thúc) trong giới hạn `shutdownTimeoutMs`.
  - *Pha 2 (Đóng kết nối):* Đóng tuần tự toàn bộ Consumer Channels → Publisher `ConfirmChannel` → TCP Connection.

### 2. Topology Bộ 3 Hàng Đợi Chuẩn RabbitMQ 4 (`Main Quorum Queue` + `Retry Wait Queue` + `DLQ`) & Phân Loại Lỗi Tự Động
- Mặc định mọi hàng đợi nghiệp vụ tiêu chuẩn được `QueueService` dựng đồng bộ thành bộ 3 bền vững trên Broker (có cờ tùy chọn rút gọn cho hàng đợi đặc thù):
  1. **Main Queue (`<queue>`, mặc định `x-queue-type: 'quorum'` chuẩn RabbitMQ 4):** Gắn Dead-Letter Exchange trỏ về **Dead-Letter Queue (`<queue>.dlq`)** cùng chốt bảo hiểm tầng Broker `x-delivery-limit` (chống vòng lặp vô tận nếu tiến trình `worker` bị `SIGKILL`/OOM lặp lại trước khi kịp bắt lỗi ở tầng ứng dụng).
  2. **Retry Wait Queue (`<queue>.retry`, không gắn consumer):** Khai báo `x-message-ttl` cố định ở **cấp hàng đợi** (*Queue-level Fixed TTL*, ví dụ mặc định `5000ms`, cấu hình riêng được cho từng queue) và gắn Dead-Letter Exchange quay ngược về `<queue>`. Việc đặt TTL cố định ở cấp queue giúp triệt tiêu 100% hiện tượng *Head-of-Line TTL Blocking* của per-message TTL trên RabbitMQ.
  3. **Dead-Letter Queue (`<queue>.dlq`, mặc định `quorum`):** Giữ toàn bộ thông điệp thất bại cuối cùng kèm headers chẩn đoán.
- **Tích hợp cứng `AsyncContextEnvelope` + Zod v4 + Phân luồng Lỗi trong `QueueService.consume()`:**
  - Tự động giải mã JSON, kiểm tra vỏ `AsyncContextEnvelope`, xác thực `payload` qua lược đồ Zod v4 và mở ngữ cảnh CLS bằng `runWithAsyncContext(cls, envelope, ...)` trước khi gọi hàm xử lý.
  - **Lỗi vĩnh viễn (`0` Retry → chuyển thẳng sang `<queue>.dlq`):** Payload không phải JSON hợp lệ, sai cấu trúc `AsyncContextEnvelope`, trượt kiểm tra Zod v4, hoặc handler ném `DomainException` (hay lỗi được đánh dấu tường minh là không thử lại).
  - **Lỗi tạm thời (Retry có trần `maxRetries` qua `<queue>.retry`):** Các lỗi hạ tầng tạm thời (timeout mạng, nghẽn DB...). Nếu `x-retry-count < maxRetries`, xuất bản bản sao có xác nhận (*Confirm-before-ACK*) kèm `x-retry-count + 1` sang `<queue>.retry` rồi `ack` bản gốc (giải phóng ngay slot `prefetch` của `worker`); khi chạm trần `maxRetries` thì chuyển dứt điểm sang `<queue>.dlq` kèm trọn bộ headers chẩn đoán (`x-error-code`, `x-error-message`, `x-retry-count`, `x-correlation-id`, `x-failed-at`). Nếu bước chuyển tiếp gặp đứt mạng tức thời, hạ cấp an toàn về `nack` gốc của AMQP để không bao giờ rơi mất message.

### 3. Đồng Bộ Nghiêm Ngặt Vòng Đời Khởi Động & Sẵn Sàng `/v1/health` Trên Cả 4 Tiến Trình
- Cả 4 tiến trình (`client-api`, `seller-api`, `admin-api`, `worker`) đều nạp `@Global() QueueModule`, thực hiện kết nối thật + mở `ConfirmChannel` + `ping()` ngay tại `onModuleInit()` (Fail-fast dừng tiến trình ngay nếu cấu hình sai hoặc Broker chưa sẵn sàng lúc khởi động, đồng nhất 1-1 với `DatabaseModule` và `CacheModule`).
- Mở rộng `HealthService` kiểm tra đồng thời 3 trụ cột `checks: { database, redis, rabbitmq }`: trả `status: 'ok'` (HTTP `200`) khi cả 3 cùng `'up'`, và `status: 'degraded'` (HTTP `503`) nếu bất kỳ thành phần nào `'down'`.

### 4. Chốt Chặn Cứng `Fail-Fast CLS Transaction Guard` Khi Gọi `publish()`
- Ngay đầu hàm `QueueService.publish()`, kiểm tra `O(1)` khóa `DATABASE_TX_CLS_KEY` trong `ClsService`. Nếu phát hiện lời gọi nằm bên trong một `DatabaseService.transaction()` chưa `COMMIT`, `QueueService` lập tức ném lỗi hạ tầng từ chối thực thi.
- Giữ `DatabaseService` hoàn toàn độc lập, bảo đảm ngữ nghĩa trung thực của `await queueService.publish()` (*hàm hoàn tất nghĩa là Broker đã xác nhận ghi đĩa*) và buộc mọi luồng phát sự kiện phải diễn ra sau khi DB `COMMIT` (hoặc đi qua bảng Transactional Outbox chuyên biệt ở các miền tài chính về sau).

### 5. Cô Lập Môi Trường `NODE_ENV=test` Bằng Virtual Host `/trendify_test` & Chốt An Toàn Kép
- Tách riêng Virtual Host `/trendify_test` cho `.env.test` (giữ vhost `/` cho môi trường Dev), đối xứng hoàn toàn với PostgreSQL `trendify_test` và Redis `DB /1`.
- Kết hợp khai báo sẵn định nghĩa vhost trong `docker/rabbitmq/` cho máy khởi tạo mới **và** helper `ensureTestVhost()` lũy đẳng trong `test/helpers/` (gọi Management HTTP API `:15672` qua `fetch` chuẩn Node 22) để kích hoạt ngay vhost `/trendify_test` trên các máy đã có sẵn volume `rabbitmq_data` mà không bao giờ cần xóa Docker volume.
- Mở rộng **Chốt An Toàn Kép (`Double Safety Lock`)** trong `cleanTestState`: bắt buộc `NODE_ENV === 'test'` **và** vhost đang kết nối phải kết thúc bằng `_test` trước khi cho phép `purge` làm sạch hàng đợi giữa các ca kiểm thử.

---

## Các Phương Án Đã Cân Nhắc & Lý Do Loại Bỏ (Considered Options)

- **Dùng `@nestjs/microservices` (RMQ Transport) hoặc `@golevelup/nestjs-rabbitmq`:** Tiện cho mô hình RPC đơn giản nhưng che khuất quyền kiểm soát chi tiết Publisher Confirms, cơ chế tách `Retry Wait Queue` / `DLQ` chuẩn Quorum Queue, thứ tự rút êm `basic.cancel` chờ xả in-flight CLS jobs và làm phát sinh thêm lớp decorator đặc thù ngoài chuẩn dự án.
- **Bọc thêm `amqp-connection-manager`:** Giảm số dòng quản lý vòng lặp reconnect thủ công nhưng kéo thêm phụ thuộc trung gian, mặc định đệm message trên mảng RAM khi mất mạng, không tự giải quyết được bài toán chờ xả in-flight job trước khi đóng channel lúc `SIGTERM`, và từng phát sinh xung đột kiểu TypeScript với `@types/amqplib` mới dưới chế độ `nodenext`.
- **Chỉ dùng 2 Queue (`Main + DLQ`) với `nack(requeue=true)` hoặc Per-Message Exponential TTL trên 1 Retry Queue:** `nack(requeue=true)` thuần bắn lặp lại ở `0ms` dễ đánh sập DB đang hồi phục (hoặc phải `sleep` trong RAM làm giam slot `prefetch` của `worker`), còn Per-message TTL khác nhau trên cùng 1 hàng đợi bị lỗi *Head-of-Line Blocking* đặc trưng của RabbitMQ.
- **Hàng đợi hoãn gửi tự động sau `COMMIT` trên RAM (`CLS After-Commit Buffer`):** Thuận tiện khi gọi `publish()` trong hàm con lồng Savepoint nhưng làm sai lệch ngữ nghĩa `await publish()`, phải can thiệp sửa `DatabaseService`, và tạo ảo giác bền vững giả (nếu tiến trình sập ngay mili-giây vừa `COMMIT` DB xong thì toàn bộ mảng sự kiện trên RAM mất trắng).
- **Cô lập Test bằng tiền tố tên Queue (`RABBITMQ_PREFIX`) trên cùng Vhost `/`:** Không cần khởi tạo vhost mới nhưng vẫn dùng chung không gian Broker với môi trường Dev, làm biến dạng tên vật lý của exchange/queue khác với Production và không tự quét dọn sạch được các queue mồ côi ngoài bộ nhớ tiến trình test hiện tại.

---

## Hệ Quả & Ràng Buộc (Consequences)

- **Tích cực:**
  - Bộ ba hạ tầng `@libs/infrastructure` (`DatabaseModule`, `CacheModule`, `QueueModule`) đạt tính đối xứng tuyệt đối về cấu trúc, vòng đời khởi động/đóng êm, kiểm tra sức khỏe và cô lập kiểm thử E2E.
  - Mọi Domain Consumer xây dựng về sau mặc định hưởng sẵn truy vết `correlationId`, đa ngôn ngữ `locale`, kiểm tra kiểu Zod v4, chống bão retry và Dead-Letter an toàn mà không phải lặp lại code hạ tầng.
  - Lập trình viên có thể bật `yarn dev:worker` song song khi chạy `yarn verify` / `yarn test:e2e` mà không bao giờ xảy ra xung đột cướp message giữa Dev và Test.
- **Ràng buộc bắt buộc:**
  - Cài đặt `amqplib` và `@types/amqplib` ở Pha 3 bắt buộc đi qua bước phê duyệt con người (`Force Ask`) theo quy định của `.agents/hooks.json`.
  - Mọi lời gọi `QueueService.publish()` bắt buộc đặt bên ngoài khối `DatabaseService.transaction()`.
  - Trên môi trường CI và Local Docker, container RabbitMQ cần đang chạy (sử dụng image `rabbitmq:4-management-alpine` hoặc đã cấp sẵn vhost `trendify_test`) khi chạy `yarn test:e2e` và `yarn verify`.
