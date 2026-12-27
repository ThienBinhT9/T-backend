---
name: trendify-testing
description: >-
  Writes Pure Unit Tests (test/unit/**/*.spec.ts) and real-DB Fastify Behavioral
  E2E and Concurrency Tests (test/e2e/**/*.e2e-spec.ts) using Trendify's test
  harness. Use whenever creating, updating, or debugging unit tests, behavioral
  QA test cases, or race-condition tests in trendify-backend.
---

# Quy Trình Kiểm Thử Tự Động (`trendify-testing`)

Mọi kiểm thử trong `trendify-backend` đều đặt tập trung 100% trong thư mục `test/` (giữ `apps/` và `libs/` thuần code sản phẩm), tuân theo chu trình **TDD Đỏ → Xanh** và chấp hành nghiêm ngặt luật tại [test/AGENTS.md](../../../test/AGENTS.md).

## 1. Chọn Đúng Loại Test & Vị Trí Đặt File (Mô Hình Testing Trophy)

| Đối tượng cần kiểm tra | Loại Test & Vị trí đặt file | File mẫu chuẩn trong dự án |
| :--- | :--- | :--- |
| Hàm tính toán thuật toán, xử lý chuỗi/số, quy đổi dữ liệu thuần túy **không chạm tới DB/Redis/HTTP** | **Pure Unit Test** (`test/unit/<nhom>/<ten-file>.spec.ts`) | [exception.mapper.spec.ts](../../../test/unit/common/exception.mapper.spec.ts), [validation.pipe.spec.ts](../../../test/unit/common/validation.pipe.spec.ts) |
| HTTP endpoint, Zod DTO, câu truy vấn Drizzle SQL, giao dịch CLS, Redis cache, hoặc Guard phân quyền | **Behavioral E2E Test** (`test/e2e/<domain>.e2e-spec.ts`) chạy thật trên `trendify_test` & Redis `/1` | [health.e2e-spec.ts](../../../test/e2e/health.e2e-spec.ts) |

Tuyệt đối không đặt file `*.spec.ts` bên trong `apps/` hay `libs/`, và không viết Unit Test kiểu mock giả `DatabaseService`, chuỗi truy vấn Drizzle hay `CacheService`.

## 2. Khung Chuẩn Cho Một File Fastify E2E Test (`test/e2e/<domain>.e2e-spec.ts`)

Luôn dùng bộ công cụ chuẩn tại `test/helpers/` để cấu hình Fastify khớp Production 100% và đóng kết nối sạch sẽ:

```typescript
import request from 'supertest';
import { ClientApiModule } from '../../apps/client-api/src/client-api.module';
import { countByStatus, runConcurrent } from '../helpers/concurrency';
import { type TestAppContext, createTestApp } from '../helpers/create-test-app';
import { cleanTestState } from '../helpers/db-cleaner';

describe('<Domain> — <Endpoint> (Behavioral E2E)', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp(ClientApiModule, {
      // CHỈ được phép override các dịch vụ bên thứ 3 ngoài hệ thống (SMS, Email, Cổng thanh toán)
    });
  });

  beforeEach(async () => {
    await cleanTestState(ctx);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  // Viết đủ 4 nhóm kịch bản theo khảo sát kép QA Lead + Dev Lead bên dưới...
});
```

## 3. Khảo Sát Kép `QA Lead + Dev Lead` & Bốn Nhóm Kịch Bản Bắt Buộc

Khi thiết kế hoặc rà soát bộ Test cho bất kỳ API/Module nào, bắt buộc soi từ **cả 2 góc nhìn bổ trợ nhau**:
- **Mũ `QA Lead` (Kiểm thử Hộp Đen — Black-box):** Đứng từ góc độ người dùng thật và kẻ tấn công bên ngoài API — soi luồng đi ngược quy trình (nhảy cóc bước), biên dữ liệu dị biệt (chuỗi toàn khoảng trắng, Unicode/Emoji, số `0`/số âm, payload quá cỡ), và ma trận vượt quyền chéo (IDOR: Tài khoản A truyền ID dữ liệu của Tài khoản B; khách thường gọi cổng Admin).
- **Mũ `Dev Lead` (Kiểm thử Hộp Trắng — White-box):** Nhìn xuyên vào ruột code, DB schema, CLS Transaction & Redis — soi tính nguyên tử `ROLLBACK` khi giao dịch nhiều bảng bị lỗi giữa chừng (không để lại dữ liệu mồ côi), tính nhất quán xóa/cập nhật Cache sau khi ghi DB, không rò rỉ cột nhạy cảm trong JSON trả về, và đánh thẳng vào khe hở Race Condition bằng tải đồng thời.

Mỗi API ghi dữ liệu phải bao phủ đủ 4 nhóm kịch bản:

1. **Happy Path + Kiểm tra đối chiếu trực tiếp trong DB:**
   - Kiểm tra mã HTTP (`200`/`201`/`204`), header `x-correlation-id` và cấu trúc `{ success: true, data }`.
   - Dùng `ctx.db.select().from(...)` truy vấn thẳng vào DB `trendify_test` để chứng minh bản ghi thực sự được lưu đúng (VD: mật khẩu đã được băm, các cột trạng thái/thời gian chính xác).
2. **Dữ liệu bẩn / Sai định dạng (`400 VALIDATION_FAILED`):**
   - Thử gửi thiếu trường bắt buộc, sai định dạng email/UUID, hoặc nhét thêm trường lạ (`z.strictObject`).
   - Xác nhận `res.body.error.code === 'VALIDATION_FAILED'` và mảng `res.body.error.errors` chỉ đúng tên `field` bị lỗi.
3. **Luật Nghiệp vụ & Ranh giới Phân quyền:**
   - Kiểm tra đúng mã HTTP (`401`, `403`, `404`, `409`, `422`) và đúng mã `DomainErrorDefinition.code` (VD: `'IAM_EMAIL_ALREADY_EXISTS'`).
4. **Chống Xung Đột Đồng Thời (Concurrency / Race Condition — bắt buộc với thao tác kiểm tra trùng, trừ kho/ví, giới hạn lượt):**
   ```typescript
   const { fulfilled, rejected } = await runConcurrent(10, () =>
     request(ctx.httpServer).post('/v1/auth/register').send(payload),
   );
   expect(rejected).toHaveLength(0);
   expect(countByStatus(fulfilled)).toEqual({ 201: 1, 409: 9 });
   ```
   Sau đó truy vấn `ctx.db` xác nhận trong bảng chỉ sinh ra đúng 1 dòng duy nhất, không bị lọt bản ghi trùng hay nổ lỗi `500`.

## 4. Câu Lệnh Chạy Nhanh & Nghiệm Thu

- **Điều kiện trước khi chạy E2E:** Docker đang bật (`yarn docker:up`) và DB test đã cập nhật schema mới nhất (`NODE_ENV=test yarn db:migrate`).
- **Chạy lẻ 1 file trong lúc sửa code (vòng lặp nhanh):**
  - Chạy lẻ 1 Unit Test: `yarn test test/unit/<nhom>/<ten-file>.spec.ts`
  - Chạy lẻ 1 E2E Test: `yarn test:e2e test/e2e/<domain>.e2e-spec.ts`
- **Cổng nghiệm thu cuối cùng (bắt buộc trước khi báo xong việc):** `yarn verify`
