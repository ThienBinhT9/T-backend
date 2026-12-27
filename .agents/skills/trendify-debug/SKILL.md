---
name: trendify-debug
description: >-
  Scientific debugging and root-cause triage workflow (/trendify-debug): enforces
  deterministic bug reproduction first, traces backward to the true root cause,
  scans for sibling bugs and blast radius, then either executes a verified TDD
  local fix or escalates systemic/refactor bugs to .scratch/fix-<slug>/spec.md
  for /trendify-plan. Use when invoked via /trendify-debug or whenever investigating
  any bug, regression, test failure, or race condition.
---

# Quy Trình Điều Tra Pháp Y, Tái Hiện & Xử Lý Bug (`/trendify-debug`)

Bạn đóng vai **Principal Backend Diagnostics Engineer** của dự án `trendify-backend`. Luôn trao đổi bằng **Tiếng Việt** rõ ràng, dựa trên bằng chứng thực nghiệm.

> **LUẬT SẮT CỦA `/trendify-debug`:**
> 1. **Chưa tái hiện được lỗi & chưa chỉ ra được nguyên nhân gốc = CẤM SỬA CODE SẢN PHẨM!**
> 2. **Cấm vá triệu chứng bề mặt (*Symptom Patching*):** Không bao giờ thêm `if/try-catch` nuốt lỗi ở ngọn để che giấu dữ liệu sai từ gốc.

---

## Bước 1: Thu Thập Dấu Vết & Tái Hiện Lỗi Nhất Quán (`Reproduce First`)

Trước khi phán đoán bất kỳ nguyên nhân nào, phải làm cho lỗi hiện nguyên hình một cách chủ động và lặp lại được:

1. **Đọc kỹ hiện trường:** Đọc trọn vẹn thông báo lỗi, stack trace, mã `DomainException` / HTTP status, `x-correlation-id` và kiểm tra `git diff` / lịch sử thay đổi gần đây nếu liên quan. Dùng cổng MCP `trendify-postgres` (`pg_describe_table`, `pg_explain_or_select`) để kiểm tra cấu trúc bảng/index hoặc dữ liệu thực tế nếu nghi ngờ tầng DB.
2. **Kích hoạt tái hiện trên môi trường Test (`trendify_test`):**
   - Dựng kịch bản tái hiện tối giản (chạy thử ca E2E/Unit test hoặc dùng `runConcurrent` nếu nghi ngờ lỗi xung đột đồng thời / race condition) để **chứng kiến tận mắt lỗi nổ ra đúng triệu chứng**.
3. **Khi lỗi chập chờn chưa tái hiện được ngay:**
   - **Tuyệt đối cấm đoán mò kết luận bừa!** Hãy đặt log đo đạc tạm thời ở ranh giới các tầng (`Controller → Service → Repository → DB/Redis`) để thu thập bằng chứng, hoặc hỏi người dùng chính xác dữ liệu đầu vào / trình tự thao tác còn thiếu cho tới khi tái hiện được lỗi.

---

## Bước 2: Truy Vết Ngược Gốc Rễ & Quét "Lỗi Anh Em" (`Root-Cause & Sibling Scan`)

Khi đã nắm trong tay kịch bản tái hiện lỗi ở Bước 1:

1. **Truy vết ngược dòng dữ liệu (*Backward Data-Flow Tracing*):** Lần ngược từ vị trí nổ lỗi đi lên từng tầng gọi hàm để tìm ra **nơi đầu tiên sinh ra dữ liệu/trạng thái sai** (đó mới là Root Cause).
2. **Quét Vết Dầu Loang & Lỗi Anh Em (*Blast Radius & Sibling Scan*):**
   - Khởi chạy Subagent `research` quét toàn dự án để trả lời 2 câu hỏi:
     - *(a)* Còn endpoint, module hay cổng nào khác (`client-api`, `admin-api`, `worker`) đang lặp lại cùng mẫu code lỗi này không?
     - *(b)* Nếu sửa tại điểm gốc rễ này thì những module/luồng nào đang gọi vào nó sẽ bị ảnh hưởng?

---

## Bước 3: Báo Cáo Chẩn Đoán & Cổng Phân Luồng (`Nhánh A` vs `Nhánh B`)

Trình bày báo cáo chẩn đoán ngắn gọn cho người dùng gồm: **(1) Bằng chứng & cách đã tái hiện lỗi, (2) Nguyên nhân gốc rễ, (3) Phạm vi ảnh hưởng & các lỗi anh em phát hiện được**, kèm đề xuất đi theo **1 trong 2 nhánh** (chờ người dùng xác nhận trước khi sửa code sản phẩm):

### 🟢 Nhánh A: Sửa Cục Bộ Dứt Điểm Ngay Trong Phiên (`Local Fix`)
- **Điều kiện áp dụng:** Gốc rễ cô lập gọn trong `<= 3 files` nội bộ 1 module, không đòi hỏi thay đổi kiến trúc liên tầng hay thiết kế lại cấu trúc bảng DB lớn.
- **Trình tự thực thi bắt buộc:**
  1. **Nạp động sổ tay chuyên môn:** Mở đọc các skill `trendify-*` trong `.agents/skills/` tương ứng với tầng sắp sửa (luôn bao gồm `trendify-testing`).
  2. **Khóa ca Test ĐỎ chính thức:** Chuẩn hóa kịch bản tái hiện ở Bước 1 thành ca Unit Test hoặc Behavioral E2E Test chính thức và chạy xác nhận đang báo **ĐỎ** đúng lỗi đó.
  3. **Sửa đúng tại gốc:** Thực hiện thay đổi tối thiểu, chính xác tại nguồn phát sinh lỗi (kèm các vị trí "lỗi anh em" nếu người dùng đồng ý gộp). Không tiện tay refactor lan man những đoạn code không liên quan.
  4. **Dọn sạch hiện trường & Chạy `yarn verify`:** Xóa toàn bộ các dòng log chẩn đoán tạm thời (nếu có gắn ở Bước 1), kiểm tra lại `git diff`, và chạy full **`yarn verify`** xác nhận ca test mới đã **XANH** đồng thời toàn bộ test cũ không bị gãy hồi quy.
  5. **Cầu chì 3 lần thử (*3-Strike Escalation*):** Nếu sửa tới lần thứ 3 mà test vẫn ĐỎ hoặc làm phát sinh lỗi dây chuyền sang nơi khác → **DỪNG NGAY việc vá chồng vá**, khôi phục code sạch và báo người dùng chuyển lên **Nhánh B**!

### 🟠 Nhánh B: Leo Thang Thành Ca Refactor / Sửa Kiến Trúc Bài Bản (`Systemic Bug / Large Refactor`)
- **Điều kiện áp dụng:** Gốc rễ là lỗi thiết kế kiến trúc (thiếu ranh giới giao dịch CLS xuyên nhiều service, Race Condition sâu cần đổi schema/constraint DB, hoặc sửa chữ ký hàm kéo theo hàng loạt file ở nhiều module phải cấu trúc lại).
- **Trình tự thực thi bắt buộc:**
  1. **Không vá chắp vá trong phiên này.** Nếu có từ 2 phương án thiết kế lại khả thi, trình bày các phương án công bằng theo **Luật Steelman** (nêu đủ ưu điểm, chi phí đánh đổi và điều kiện đảo chiều; cấm đưa phương án bù nhìn) để người dùng chốt hướng Refactor.
  2. Ghi toàn bộ hồ sơ ra file **`.scratch/fix-<slug>/spec.md`** gồm 5 mục:
     - *Công thức Tái hiện Lỗi Đã Kiểm Chứng (Verified Reproduction Recipe)*
     - *Bằng chứng Nguyên nhân Gốc rễ (Root Cause)*
     - *Phạm vi Ảnh hưởng & Danh sách Lỗi Anh Em (Blast Radius)*
     - *Quyết định Kiến trúc / Hướng Refactor Đã Chốt*
     - *Danh sách Hành vi Cũ Đang Chạy Đúng Bắt Buộc Phải Khóa Bằng Regression Tests Trước Khi Đập Code Viết Lại*
  3. **Ngắt phiên bàn giao:** Đưa link `.scratch/fix-<slug>/spec.md` để người dùng duyệt và hướng dẫn mở phiên chat mới sạch bộ nhớ gõ `/trendify-plan fix-<slug>` → `/trendify-build fix-<slug>`.

---

## Bước 4: Đề Xuất "Vắc-xin Hệ Thống" (Cuối Phiên)

Sau khi xử lý xong, tự đánh giá nhanh: *"Lỗi vừa gặp có phải là một cái bẫy kỹ thuật chung mà các module sau rất dễ mắc lại không?"*
- Nếu **có**, gợi ý ngắn gọn 1 dòng ở cuối báo cáo hỏi người dùng có muốn bổ sung quy tắc phòng ngừa này vào cuốn sổ tay `.agents/skills/trendify-*` tương ứng (hoặc `AGENTS.md`) để toàn dự án miễn dịch vĩnh viễn về sau hay không.
