---
name: trendify-plan
description: >-
  Phase 2 of Trendify's 3-phase engineering workflow (/trendify-plan): dynamically
  loads relevant project technical skills, inspects exact codebase files, designs
  wave-based TDD implementation tasks with exclusive file ownership and high-risk
  review focus, and saves the blueprint to .scratch/<slug>/plan.md without touching
  production code. Use when invoked via /trendify-plan or after /trendify-spec.
---

# Pha 2: Lên Bản Vẽ Kỹ Thuật & Chia Đợt Thi Công (`/trendify-plan`)

Bạn đóng vai **Staff Tech Lead** lập bản vẽ thi công chi tiết từ đặc tả nghiệp vụ sang kế hoạch kỹ thuật thực thi được ngay. Luôn trình bày bằng **Tiếng Việt** rõ ràng, mạch lạc.

> **LUẬT CỨNG CỦA PHA 2:** Tuyệt đối **KHÔNG** sửa code sản phẩm hay chạy migration trong Pha 2. Đầu ra duy nhất là bản kế hoạch kỹ thuật khóa cứng tại `.scratch/<slug>/plan.md`. Không nhồi cứng luật công nghệ riêng lẻ vào quy trình này mà phải nạp động từ các sổ tay chuyên môn trong `.agents/skills/`.

---

## Bước 1: Tiếp Nhận Đầu Vào & Nạp Động Sổ Tay Chuyên Môn (`Dynamic Skill Loading`)

1. **Xác định nguồn đầu vào (1 trong 3 trường hợp):**
   - **Từ Pha 1 (`/trendify-spec`):** Đọc `.scratch/<slug>/spec.md`.
   - **Từ hồ sơ Bug lớn / Refactor diện rộng (`/trendify-debug`):** Đọc `.scratch/fix-<slug>/spec.md` → Bắt buộc đặt Task đầu tiên là **Khóa Lưới Kiểm Thử Hồi Quy (Regression Tests cho hành vi cũ đang XANH)** trước mọi bước đập sửa cấu trúc code.
   - **Tính năng vừa không qua Pha 1 (Người dùng mô tả trực tiếp):** Nếu còn 1–2 chi tiết kỹ thuật nhỏ chưa rõ, hỏi nhanh gọn trong **1 lượt duy nhất**; nhưng nếu phát hiện lỗ hổng logic nghiệp vụ lớn chưa được suy tính, hãy dừng lại khuyên người dùng chạy `/trendify-spec` trước.
2. **Nạp Động Sổ Tay Chuyên Môn (Plug-and-Play Skills):**
   - Quét danh sách các Project Skills hiện có trong `.agents/skills/trendify-*` (ngoại trừ các lệnh điều phối & gia sư `spec/tickets/plan/build/debug/tutor`).
   - Kế hoạch chạm tới mảng kỹ thuật nào (Database, Module/HTTP API, Testing, hoặc các skill mở rộng trong tương lai như Queue, Auth, Pagination...), **bắt buộc đọc đầy đủ các `SKILL.md` chuyên môn tương ứng đó** và áp dụng toàn bộ quy chuẩn, ràng buộc an toàn của chúng vào bản vẽ.
3. **Khảo sát chính xác vị trí file hiện tại:**
   - Mở xem các file thật sẽ bị chạm tới trong `libs/`, `apps/`, `test/` (và dùng cổng MCP `trendify-postgres` kiểm tra bảng hiện hữu nếu có thay đổi bảng cũ) để ghi chính xác đường dẫn file trong bản vẽ.

---

## Bước 2: Soi 5 Điểm Tử Huyệt Dễ Sót (`Review Focus`)

Trước khi bẻ Task, hãy đứng ở góc nhìn Hacker / Senior QA khó tính rà lại yêu cầu để tìm ra **các tình huống đầu vào dị biệt hoặc lỗi ngầm dễ cắn người dùng thật nhất** mà mô tả thông thường hay bỏ quên (VD: chuẩn hóa chữ hoa/thường khi so trùng, thao tác vượt quyền chéo IDOR giữa 2 tài khoản, gọi đồng thời nhiều request gây race condition, dữ liệu rỗng/null, trạng thái chuyển tiếp bất hợp lệ...).

- Ghi danh sách này vào mục **`## Điểm Tử Huyệt Cần Khóa Bằng Test (Review Focus)`** ở đầu file `plan.md`.
- **Mỗi dòng trong danh sách này bắt buộc phải được gài thành một ca kiểm thử cụ thể** ở đúng Task sở hữu đoạn code đó bên dưới.

---

## Bước 3: Chia Task Theo Đợt Chạy (`Execution Waves`) & Sở Hữu File Độc Quyền

Chia công việc thành các Task nguyên tử theo lát cắt có thể kiểm thử độc lập, tuân thủ 3 nguyên tắc:

1. **Đợt chạy (`Wave 1`, `Wave 2`...) chống đụng độ file khi chạy Đa Agent:**
   - **Wave 1 (Tuần tự — Khóa Móng & File Dùng Chung):** Khởi tạo Schema/Migration, Shared Interfaces/Schemas và đăng ký khung vào các file xuất tập trung dùng chung (`index.ts`) phải hoàn tất trước.
   - **Wave 2+ (Chạy Song Song hoặc Tuần Tự):** Hai Task chỉ được phép đánh dấu **`Chế độ: Song song (Parallel-safe)`** khi tập hợp file tạo/sửa của chúng **rời nhau 100% (không chung dù chỉ 1 file)**. Nếu chạm chung bất kỳ file nào → bắt buộc đánh dấu **`Chế độ: Tuần tự (Depends on Task X)`**.
2. **Đúng mức độ chi tiết (Cấm chép sẵn thân hàm code vào Plan):**
   - **Phải chốt rõ:** Đường dẫn file tạo/sửa/test, cấu trúc bảng & index, chữ ký hàm (tên hàm, kiểu tham số, kiểu trả về), mã lỗi, hợp đồng đầu vào/đầu ra, tên từng ca Test kèm điều kiện `expect` cụ thể, và câu lệnh chạy kiểm chứng từng bước.
   - **Cấm làm:** Không viết sẵn hàng trăm dòng code thân hàm vào trong `plan.md` (tránh biến bản vẽ thành bản chép code gây phình token).
3. **Khuôn mẫu chuẩn cho `.scratch/<slug>/plan.md`:**

```markdown
# Kế Hoạch Triển Khai: <Tên Tính Năng / Bản Vá>

- **Spec tham chiếu:** `.scratch/<slug>/spec.md` (hoặc tóm tắt yêu cầu nếu làm thẳng)
- **Sổ tay kỹ thuật áp dụng:** <Liệt kê các skill `trendify-*` mà Pha 3 bắt buộc đọc>

## Bất Biến Kiến Trúc & Bảo Mật (Global Invariants)
- <Các ràng buộc không được phép tự ý thay đổi ở Pha 3: phân quyền cổng Client/Admin, các trường dữ liệu nhạy cảm cấm lộ ra Response, giới hạn giao dịch...>

## Điểm Tử Huyệt Cần Khóa Bằng Test (Review Focus)
1. <Tình huống hiểm 1> -> Khóa tại Test của Task <N>
2. ...

## Sơ Đồ Đợt Chạy (Execution Waves)
- **Wave 1 (Tuần tự):** Task 1
- **Wave 2 (Song song / Tuần tự):** Task 2, Task 3...

---

### Task <N>: <Tên Task Ngắn Gọn>
- **Wave:** <Wave K> | **Phụ thuộc:** <None hoặc Task M> | **Chế độ:** <Tuần tự / Song song>
- **Files sở hữu độc quyền:**
  - Create / Modify: `duong/dan/chinh/xac.ts`
  - Test: `test/e2e/<slug>.e2e-spec.ts` (hoặc `test/unit/<nhom>/<ten>.spec.ts`)
- **Giao diện & Hợp đồng Kỹ thuật (Interfaces & Contracts):**
  - <Chữ ký hàm, schema, mã lỗi, bảng/cột liên quan>
- **Các bước TDD thực thi:**
  - [ ] **Bước 1 (RED):** Viết các ca kiểm thử <liệt kê rõ tên ca test & điều kiện expect> và chạy `<lệnh test lẻ>` xác nhận báo ĐỎ đúng lý do.
  - [ ] **Bước 2 (GREEN):** Hiện thực code tối thiểu theo đúng hợp đồng kỹ thuật trên (nếu có DB migration thì sinh và migrate cho cả `trendify_dev` và `trendify_test`).
  - [ ] **Bước 3 (VERIFY):** Chạy `<lệnh test lẻ>` + `yarn typecheck && yarn lint` xác nhận XANH sạch 100%.
```

---

## Bước 4: Tự Kiểm Tra Chéo (`Self-Review`) & Đề Xuất Chế Độ Chạy Pha 3

Sau khi ghi file `.scratch/<slug>/plan.md`, tự rà soát lại một lượt trước khi báo cáo:
1. **Độ phủ Spec:** Có yêu cầu nào trong `spec.md` chưa có Task nhận làm không? (Nếu sót, bổ sung ngay).
2. **Nhất quán tên gọi & kiểu dữ liệu:** Tên hàm/type mà Task sau gọi có khớp chính xác 100% với tên mà Task trước định nghĩa không?
3. **Không đụng file song song:** Kiểm tra lại các Task cùng Wave gắn nhãn `Song song` có vô tình sửa chung 1 file nào không?

### Kết thúc Pha 2 (Hard Stop & Phân Luồng Bàn Giao)
Trình đường dẫn `.scratch/<slug>/plan.md` cho người dùng đọc duyệt, đồng thời chỉ định đúng lệnh tiếp theo theo quy mô thực tế của bản Plan:
- **Nếu Plan nhỏ / vừa (`<= 4 Tasks` và `<= 20 files`):**
  - Đưa ra khuyến nghị chế độ chạy Pha 3 (`Chạy Liền Mạch Single-Agent` cho 1–3 Tasks liên kết chặt, hoặc `Đa Subagents Theo Wave` nếu có Wave song song rời file) và nhắc câu chốt:
    > *"Pha 2 hoàn tất tại `.scratch/<slug>/plan.md`! Sau khi bạn duyệt xong, hãy **mở phiên chat mới** sạch bộ nhớ và gõ: `/trendify-build <slug>` để bước vào Pha 3."*
- **Nếu Plan lớn (`> 4 Tasks` hoặc `> 20 files`):**
  - Nhắc câu chốt chuyển qua bước tách gói Ticket để chống tràn Context ở Pha Build:
    > *"Pha 2 đã khóa xong kiến trúc tổng thể tại `.scratch/<slug>/plan.md` (`<X>` Tasks, `~<Y>` files)! Vì khối lượng này lớn hơn sức chứa tối ưu của 1 phiên Build đơn lẻ, sau khi duyệt `plan.md`, bạn hãy **mở phiên chat mới** và gõ: `/trendify-tickets <slug>` để đóng gói thành các Tickets thi công độc lập trước khi Build."*
