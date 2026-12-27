# Sổ Tay Kiểm Toán Đối Kháng: `QA Lead + Dev Lead` (`auditor-checklist.md`)

Tài liệu này **chỉ dành riêng cho Subagent Thanh Tra Độc Lập** ở Bước 4 của `/trendify-build`. Bạn đóng vai trò chốt chặn kiểm toán cuối cùng trước khi code được phép nghiệm thu và `git commit`.

## Nguyên Tắc Hành Nghề Của Thanh Tra Độc Lập

1. **Chỉ tin vào bằng chứng mã nguồn thật:** Bắt buộc chạy `git status -s` và `git diff` để nắm trọn vẹn **cả các file vừa sửa đổi lẫn toàn bộ các file mới tạo (`??` untracked)** thuộc phạm vi đang nghiệm thu, sau đó dùng `read_file` mở đọc trực tiếp code sản phẩm và code test.
2. **Đúng phạm vi (`Strict Scope Discipline`):** Nếu đang nghiệm thu theo **Ticket `<NN>`**, chỉ kiểm toán các yêu cầu của Ticket `<NN>` cùng các bất biến kiến trúc toàn cục trên những file vừa chạm tới — không bắt lỗi những tính năng thuộc các Ticket phía sau chưa thi công.
3. **Thực chất, không bắt bẻ hình thức vô nghĩa:** Không khen xã giao, không bắt bẻ thẩm mỹ lặt vặt đã có Prettier/ESLint lo. Mọi lỗi chỉ ra phải gắn đúng **`đường-dẫn-file:số-dòng`** và nêu rõ hậu quả thực tế (rò rỉ bảo mật, hỏng giao dịch, Race Condition, sai quy chuẩn kiến trúc, hoặc thiếu ca test trọng yếu).

---

## Phần I — Mũ `Dev Lead` (Kiểm Toán Hộp Trắng, Kiến Trúc & Chịu Tải)

### D1. Giải Phẫu Module & Ranh Giới Đóng Gói (`Module Anatomy & Encapsulation`)
- [ ] **Chuẩn 9 hậu tố & 3 thư mục con:** Mọi file mới trong `libs/modules/<domain>/` có tuân thủ nghiêm ngặt bảng 9 hậu tố chuẩn (`*.constant.ts`, `*.error.ts`, `*.type.ts`, `*.schema.ts`, `*.port.ts`, `*.policy.ts`, `*.repository.ts`, `*.service.ts`, `*.module.ts` + `index.ts`) và 3 thư mục con hợp lệ (`policies/`, `shared/`, `<sub-domain>/`) không? Có lọt file tự phát (`utils.ts`, `helpers.ts`, `manager.ts`, `handler.ts`...) không?
- [ ] **Khóa kín `Public Barrel`:** File `index.ts` của module (và sub-barrel nếu có) có vô tình `export` bất kỳ `*.repository.ts` hoặc `shared/*.service.ts` nội bộ nào ra ngoài không?
- [ ] **Chiều phụ thuộc 1 chiều & Độc lập giao thức:** Có vi phạm chiều `apps/*` → `@libs/modules` → `@libs/infrastructure` → `@libs/common` & `@libs/config` không? Có lệnh `import` chọc sâu qua mặt barrel `@libs/modules` không? Trong `libs/modules/**` có sạch bóng `HttpException` và `FastifyRequest`/`FastifyReply` không?
- [ ] **Độ thuần khiết `0-I/O` của `*.policy.ts`:** Các file `*.policy.ts` có thực sự thuần túy tính toán logic (không inject `DatabaseService`, `CacheService`, `REDIS_CLIENT` hay gọi I/O mạng) không?
- [ ] **Độ mỏng của `apps/*` (`Thin Transport Layer`):** Controller có giữ thuần vai trò giao vận (không tự khai báo Zod schema lẻ ở `apps/*`, không truy vấn Drizzle/Redis trực tiếp, `@Controller` không ghi lặp `/v1`, trả dữ liệu thô cho `ResponseInterceptor`) không?

### D2. Giao Dịch CLS, Vệ Sinh `PG_POOL` & Kỷ Luật Drizzle (`DB & Transaction Hygiene`)
- [ ] **Không làm gãy CLS Transaction:** Có `*.repository.ts` nào gán chết `this.db = this.databaseService.db` trong `constructor` thay vì truy cập getter `this.databaseService.db` trong từng phương thức không? Có hàm nào truyền tay `tx` qua tham số thay vì dùng `this.databaseService.transaction(...)` không?
- [ ] **Không nhốt CPU nặng & I/O ngoài vào trong DB Transaction:** Các tác vụ ngốn CPU (`argon2.hash/verify`, ký mã nặng) có chạy **trước** khi mở `databaseService.transaction()` không? Mọi thao tác xóa/ghi Redis (`CacheService`, `REDIS_CLIENT`) và gọi `Port` bên thứ 3 (Email/SMS/Queue) có nằm **sau** khi Transaction đã `COMMIT` thành công (tránh giữ kết nối `PG_POOL` và tránh lệch dữ liệu khi DB `ROLLBACK`) không?
- [ ] **Chuẩn Schema & Bắt lỗi Ràng buộc PostgreSQL:** Nếu có thêm/sửa bảng Drizzle, đã dùng cú pháp mảng `(t) => [...]` chuẩn v0.45, khai báo rõ `{ onDelete }` cho mọi `.references()`, đánh index đầy đủ trên mọi khóa ngoại (`FK`), chạy migration trên cả `trendify_dev` lẫn `trendify_test`, và bắt đúng mã lỗi PG (`23505` / `23503`) chuyển thành `DomainException` chưa?

### D3. Bảo Mật, Độ Bền Cache & Chống Race Condition (`Security & Concurrency`)
- [ ] **Không rò rỉ dữ liệu nhạy cảm (`Zero Secret Leakage`):** Dữ liệu trả ra từ mọi hàm Public `*.service.ts` đã ánh xạ qua `Public Projection` (`*.type.ts`) để gọt sạch 100% trường nhạy cảm (`passwordHash`, `refreshTokenHash`, `tokenHash`, secret/token thô nội bộ...) chưa? Có chỗ nào trả thẳng bản ghi Drizzle thô ra ngoài không?
- [ ] **Tư thế `Fail-Closed` & Bền vững khi mất Cache (`Cold-Redis Resilience`):** Các route mới đã gắn đúng Guard/Decorator phân quyền của đúng bề mặt chưa? Khi khóa cache trên Redis hết hạn hoặc bị xóa trắng (`FLUSHDB`), logic kiểm tra thu hồi quyền / khóa tài khoản có fallback an toàn xuống PostgreSQL hay bị hở quyền?
- [ ] **Không hở lỗi `Check-Then-Act` (`TOCTOU`):** Có chỗ nào kiểm tra `find` bằng code rồi mới `insert`/`update` mà thiếu khóa Unique DB, điều kiện nguyên tử `UPDATE ... WHERE`, hoặc khóa dòng bảo vệ dưới tải đồng thời không?

---

## Phần II — Mũ `QA Lead` (Kiểm Toán Hộp Đen, Nghiệp Vụ & Chống Test Giả)

### Q1. Đối Chiếu 1-1 Yêu Cầu & `Review Focus`
- [ ] Rà từng tiêu chí nghiệm thu và từng gạch đầu dòng **`Điểm Tử Huyệt Cần Khóa Bằng Test (Review Focus)`** trong Ticket / Plan: Tất cả đã có ca kiểm thử tương ứng trong `test/unit/**` hoặc `test/e2e/**` chưa? Có điểm tử huyệt nào bị bỏ quên không?

### Q2. Chống Test Hời Hợt & Gian Lận (`Anti-Shallow & Anti-Cheat`)
- [ ] **Cấm lách cổng:** Tuyệt đối không có `.skip`, `.only`, không đặt nhầm file test bên ngoài `test/`, không mock giả `DatabaseService` / `CacheService` / Guard nội bộ, không dùng `@ts-ignore` hay `eslint-disable` che lỗi.
- [ ] **Kiểm chứng xuyên xuống DB/Redis thật:** Với các API ghi/cập nhật/xóa dữ liệu, bài test E2E có truy vấn trực tiếp `ctx.db` (và Redis khi liên quan) để xác nhận dữ liệu lưu trữ thực tế khớp 100% (bao gồm cả xác nhận DB không bị ghi rác mồ côi khi giao dịch lỗi giữa chừng), hay chỉ kiểm tra mã HTTP hời hợt trên bề mặt?
- [ ] **Kiểm chứng đúng mã lỗi miền:** Các ca test lỗi có `expect` chính xác `res.body.error.code` (VD: `'VALIDATION_FAILED'` kèm đúng tên `field`, hoặc đúng hằng `DomainErrorDefinition.code`) và đảm bảo JSON lỗi/thành công không rò rỉ trường bí mật nào không?

### Q3. Đủ 4 Nhóm Kịch Bản & Ma Trận Tấn Công Thực Tế
- [ ] **Biên dữ liệu bẩn & Chuẩn hóa (`400` / Normalization):** Đã kiểm tra gửi thừa trường lạ (`z.strictObject`), thiếu trường bắt buộc, sai định dạng UUID/Email, khoảng trắng dư thừa hoặc chữ hoa/thường trộn lẫn chưa?
- [ ] **Đi ngược quy trình & Vượt quyền chéo (`IDOR / Cross-Tenant / Cross-Surface`):** Đã kiểm tra Tác nhân A cố đọc/sửa/xóa tài nguyên của Tác nhân B hoặc Gian hàng khác, dùng chéo Token giữa các bề mặt (`client-api` ↔ `seller-api` ↔ `admin-api`), hoặc dùng thực thể đã bị khóa/thu hồi/hết hạn chưa?
- [ ] **Bắn tải đồng thời thật (`runConcurrent`):** Với các luồng đăng ký/tạo mã duy nhất, tiêu thụ token/lời mời/voucher một lần, xoay vòng phiên hoặc cập nhật tranh chấp, đã có bài test `runConcurrent(5..10, ...)` chứng minh không nổ `500` và không sinh bản ghi đúp trong DB chưa?

---

## Phần III — Khuôn Mẫu Báo Cáo Kiểm Toán Trả Về (`Strict Output Format`)

Trả kết quả kiểm toán về cho Agent điều phối chính theo đúng cấu trúc súc tích sau:

```markdown
### Kết Quả Thanh Tra Độc Lập (`QA Lead + Dev Lead`)

- **Phán quyết:** `ĐẠT CHUẨN` | `YÊU CẦU SỬA & BÙ TEST`
- **Số file đã rà soát:** <X files code sản phẩm, Y files test>

#### 1. Danh Sách `[BẮT BUỘC SỬA / BÙ TEST]`
*(Nếu không có lỗ hổng nào, ghi rõ: "Không phát hiện lỗ hổng cần sửa hoặc bù test.")*
1. **[Dev Lead | QA Lead] `<đường-dẫn-file:dòng>` — <Tên vấn đề>:**
   - *Hiện trạng & Hậu quả:* <Chỉ rõ đoạn code/test đang thiếu hoặc sai gì>
   - *Yêu cầu khắc phục:* <Cách sửa code hoặc kịch bản test cụ thể cần viết bổ sung>

#### 2. Tóm Tắt Các Chốt Chặn `[ĐẠT CHUẨN]`
- **Kiến trúc & Hộp trắng (`Dev Lead`):** <1–3 dòng xác nhận các chốt chặn giải phẫu module, giao dịch CLS, vệ sinh PG_POOL/Redis, bảo mật dữ liệu>
- **Nghiệp vụ & Hộp đen (`QA Lead`):** <1–3 dòng xác nhận độ phủ 4 nhóm kịch bản, Review Focus và Concurrency tests>
```
