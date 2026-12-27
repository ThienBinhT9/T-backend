# Testing Rules (`test/AGENTS.md`)

Luật bắt buộc khi viết hoặc chỉnh sửa kiểm thử trong thư mục `test/` (kế thừa toàn bộ luật gốc tại `/AGENTS.md`):

0. **Quy Hoạch Thư Mục Tập Trung (`100% Test In test/`):**
   - Tuyệt đối không đặt bất kỳ file `*.spec.ts` nào bên trong `apps/` hoặc `libs/` (giữ cây thư mục sản phẩm sạch 100%).
   - **`test/unit/**/*.spec.ts`** *(chạy bằng `yarn test`)*: Dành riêng cho **Pure Unit Test** kiểm thử các hàm/lớp tính toán thuần túy không chạm DB/Redis/HTTP.
   - **`test/e2e/**/*.e2e-spec.ts`** *(chạy bằng `yarn test:e2e`)*: Dành cho **Behavioral E2E & Concurrency Test** chạy từ HTTP Fastify xuống DB/Redis thật.
   - **`test/helpers/*`**: Chứa bộ công cụ khởi tạo, dọn dẹp và bắn tải đồng thời dùng chung.
1. **Cấm Mock Hạ Tầng Nội Bộ (`No Internal Mocking`):**
   - Tuyệt đối **KHÔNG** dùng `jest.mock()` hoặc `.overrideProvider()` đối với `DatabaseService`, `PG_POOL`, `CacheService`, `REDIS_CLIENT`, `ZodValidationPipe`, `HttpExceptionFilter`, `ResponseInterceptor` hay các Repository nội bộ.
   - Mọi bài test trong `test/e2e/` bắt buộc chạy thật trên PostgreSQL `trendify_test` và Redis DB `/1` (nạp từ `.env.test`).
   - **Ngoại lệ duy nhất được phép mock/stub:** Dịch vụ bên thứ 3 nằm ngoài ranh giới hệ thống (cổng thanh toán, gửi Email/SMS thật, OAuth provider ngoài, AI API tính phí).
2. **Bắt Buộc Dùng Bộ Khung Khởi Tạo & Dọn Dẹp Chuẩn (`test/helpers/`):**
   - Trong `test/e2e/`, luôn khởi tạo ứng dụng qua `createTestApp(ClientApiModule | SellerApiModule | AdminApiModule)` từ `../helpers/create-test-app` để đảm bảo cấu hình Fastify, URI Versioning `/v1/...`, CORS và Security Headers giống hệt Production 100%.
   - Luôn gọi `await cleanTestState(ctx)` từ `../helpers/db-cleaner` (trong `beforeEach` hoặc `afterEach`) để làm sạch dữ liệu bảng và Redis giữa các ca test, và luôn gọi `await ctx.close()` trong `afterAll` để giải phóng pool kết nối.
3. **Đủ 4 Nhóm Kịch Bản QA Cho Mỗi API Nghiệp Vụ Có Ghi Dữ Liệu:**
   - **Happy Path:** Kiểm tra HTTP status, cấu trúc `{ success: true, data }`, header `x-correlation-id`, **và truy vấn ngược vào DB `trendify_test`** để xác nhận dữ liệu thực sự được lưu đúng.
   - **Validation / Bad Input:** Gửi dữ liệu thiếu trường, sai kiểu, thừa trường lạ → xác nhận trả `400` với `error.code === 'VALIDATION_FAILED'` và mảng `error.errors`.
   - **Business Rules & Auth/Permission:** Xác nhận đúng HTTP status và `error.code` từ `DomainException` (401/403/404/409/422).
   - **Concurrency / Race Condition:** Với các thao tác nhạy cảm (đăng ký trùng, trừ tồn kho/số dư, giới hạn lượt dùng voucher), bắt buộc dùng `runConcurrent()` từ `../helpers/concurrency` bắn nhiều request đồng thời để chứng minh không bị lỗi `500` hay sai lệch dữ liệu.
4. **Tính Độc Lập Tuyệt Đối (`Test Isolation`):**
   - Mỗi ca test (`it(...)`) phải tự tạo dữ liệu đầu vào (Arrange) của riêng nó; tuyệt đối không viết ca test sau phụ thuộc vào kết quả để lại của ca test trước.
5. **Kỷ Luật Chống Gian Lận (`Anti-Cheat TDD`):**
   - Khi một ca test báo ĐỎ do lỗi code nghiệp vụ, bắt buộc sửa code nghiệp vụ cho đúng. Tuyệt đối **CẤM** xóa test case, `.skip`, hoặc sửa nới lỏng điều kiện `expect()` để ép test chuyển sang XANH (trừ khi chính yêu cầu nghiệp vụ trong Spec thay đổi).
