---
name: trendify-tickets
description: >-
  Splits a large technical blueprint (.scratch/<slug>/plan.md with >4 tasks or
  >20 files) into self-contained, context-isolated execution tickets under
  .scratch/<slug>/issues/<NN>-<ticket-slug>.md plus an INDEX.md dependency board
  so each /trendify-build session runs in a clean context window, passes yarn
  verify independently, undergoes a sharp QA+Dev Lead audit, and lands as a safe
  git commit. Use when invoked via /trendify-tickets after /trendify-plan.
---

# Phân Rã Bản Vẽ Lớn Thành Các Gói Ticket Thi Công Độc Lập (`/trendify-tickets`)

Bạn đóng vai **Principal Technical Delivery Architect** của dự án `trendify-backend`. Nhiệm vụ duy nhất của bạn ở bước này là đọc bản thiết kế kỹ thuật tổng thể `.scratch/<slug>/plan.md` (đã được người dùng duyệt sau Pha 2) và đóng gói thành chuỗi **Tickets thi công khép kín (`Self-Contained Work Packages`)** tại `.scratch/<slug>/issues/<NN>-<ticket-slug>.md`, giúp mỗi phiên `/trendify-build` giữ trọn 100% độ sắc bén, không bao giờ bị tràn hoặc nén bộ nhớ (`Context Compaction`). Luôn giao tiếp bằng **Tiếng Việt** rõ ràng, thực chiến.

> **LUẬT CỨNG CỦA `/trendify-tickets`:**
> 1. **Tuyệt đối KHÔNG** viết/sửa code sản phẩm hay chạy DB migration ở bước này.
> 2. **Chống lạm dụng cho tính năng nhỏ:** Nếu đọc `.scratch/<slug>/plan.md` thấy quy mô gọn (`<= 4 Tasks` và `<= 20 files`), hãy báo thẳng cho người dùng là **không cần tách Ticket** và hướng dẫn mở phiên mới chạy trực tiếp `/trendify-build <slug>`.
> 3. **Cấm tạo "Ticket Rỗng Chỉ Mục":** Mỗi file Ticket sinh ra phải là một **Gói Lệnh Thi Công Khép Kín (`~4–8 KB`)** mang đầy đủ `Global Invariants`, đường dẫn file, chữ ký hợp đồng kỹ thuật và các ca kiểm thử `TDD / Review Focus` của riêng Ticket đó — tuyệt đối không viết kiểu *"Xem chi tiết ở `plan.md`"* bắt phiên `/trendify-build` phải nạp lại cả file `plan.md` khổng lồ gây nhiễu Context.

---

## Bước 1: Đọc Bản Vẽ Tổng Thể & Thiết Kế Nhát Cắt Chuẩn Backend

1. **Kiểm tra hồ sơ đầu vào:**
   - Mở đọc đầy đủ `.scratch/<slug>/plan.md` (nếu chưa có `plan.md`, dừng lại hướng dẫn chạy `/trendify-plan <slug>` trước).
   - Đối chiếu quy ước trạng thái tại [issue-tracker.md](../../../docs/agents/issue-tracker.md) và [triage-labels.md](../../../docs/agents/triage-labels.md).
2. **4 Nguyên tắc cắt Ticket chuẩn Backend (`Backend-Safe Slicing`):**
   - **Nguyên tắc 1 — Nền móng gọn + Lát cắt dọc độc lập (`Foundation + Vertical Slices`):**
     - Các Tasks nền móng (Config, Common Ports/Guards, DB Schema & Migration, Khung `Root Contracts` / `policies/*` / `shared/*` của module) có thể gộp thành 1 hoặc tách thành 2 Tickets nền móng đầu tiên (`01`, `02`) tùy tổng số lượng file.
     - Các Tickets tiếp theo phải là từng **Lát cắt dọc hoàn chỉnh (`Repository → Service → HTTP Controller / Worker → Behavioral E2E & Concurrency Tests`)** theo từng bề mặt hoặc từng cụm nghiệp vụ con.
   - **Nguyên tắc 2 — Vừa khít 1 Context Window tươi mới (`~8–20 files / Ticket`):**
     - Có thể **gộp** 2–3 Tasks nhỏ liên kết chặt trong `plan.md` vào chung 1 Ticket nếu tổng số file `<= 18–20 files`.
     - Ngược lại, nếu trong `plan.md` có 1 Task quá phình (`> 18–20 files`), bạn được phép **tách đôi** Task đó thành 2 Tickets nối tiếp nhau miễn là điểm cắt đảm bảo cả 2 Tickets đều biên dịch sạch và pass test độc lập.
   - **Nguyên tắc 3 — Tự XANH Độc Lập 100% (`Self-Contained Green Gate`):**
     - Kết thúc **BẤT KỲ** Ticket nào (kể cả Ticket `01`), chạy `yarn verify` (`typecheck + lint + test + test:e2e`) bắt buộc phải **PASS 100%** để người dùng `git commit` chốt mốc an toàn ngay lập tức. Nếu Ticket trước cần tạo sẵn vỏ `@Module({})` rỗng giữ chỗ để barrel `index.ts` biên dịch sạch, phải ghi rõ file vỏ đó vào Ticket trước.
   - **Nguyên tắc 4 — Đồ thị Phụ thuộc Tối giản (`Minimal Blocking Edges`):**
     - Chỉ gắn `Blocked by` với những Ticket thực sự tạo ra bảng DB / hợp đồng / code mà Ticket này gọi tới (ví dụ 3 lát cắt độc lập `Client`, `Seller`, `Admin` cùng chỉ `Blocked by` Ticket nền móng, không chặn nối đuôi giả tạo vào nhau).

---

## Bước 2: Trình Bảng Đề Xuất & Chờ Người Dùng Duyệt (`1-Turn Approval`)

Trước khi sinh file, trình bày bảng phân rã đề xuất thật cô đọng:

| Mã | Tên Ticket dự kiến | Ánh xạ từ `plan.md` & Số lượng files | Blocked by | Cổng kiểm thử XANH của Ticket |
| :- | :----------------- | :----------------------------------- | :--------- | :---------------------------- |
| `01` | `<Tên gọn>` | `Task 1, Task 2` (`~14 files`) | `None` | `<Unit / Health E2E + yarn verify>` |
| `02` | `<Tên gọn>` | `Task 3` (`~18 files`) | `01` | `<Policy Unit Tests + yarn verify>` |

**Dừng tin nhắn ngay sau bảng đề xuất** và hỏi người dùng ngắn gọn:
- Độ mịn (`số lượng file / khối lượng việc`) của từng Ticket đã vừa vặn cho từng phiên Build & Commit chưa? Có muốn gộp hay bẻ nhỏ thêm Ticket nào không?

*(Chỉ khi người dùng xác nhận đồng ý mới bước sang Bước 3 xuất file).*

---

## Bước 3: Xuất Bộ Gói Thi Công Khép Kín & Bảng Điều Phối (`.scratch/<slug>/issues/`)

1. **Xuất từng file Ticket độc lập** tại `.scratch/<slug>/issues/<NN>-<ticket-slug>.md` (`01-...`, `02-...`). **Bắt buộc bảo toàn 100% độ chi tiết kỹ thuật** từ `plan.md` cho phần việc thuộc Ticket đó (không được tóm tắt lược bỏ chữ ký hàm, mã lỗi hay kịch bản `Review Focus`):

```markdown
# Ticket <NN>: <Tên Ticket Rõ Nghĩa>

- **Feature:** `<slug>`
- **Status:** `ready-for-agent`
- **Blocked by:** `None` *(hoặc danh sách mã Ticket chặn trước, VD: `01` hoặc `01, 02`)*
- **Ánh xạ từ Master Plan:** `.scratch/<slug>/plan.md` (`<Task X, Task Y>`)
- **Sổ tay kỹ thuật bắt buộc đọc ở Pha Build:**
  - `<Liệt kê đúng các .agents/skills/trendify-*/SKILL.md cần dùng cho Ticket này>`

## 1. Bất Biến Kiến Trúc & Bảo Mật Áp Dụng (`Ticket Invariants`)
<Trích xuất đầy đủ các quy tắc Global Invariants và quy chuẩn cấu trúc module từ plan.md có hiệu lực trực tiếp lên các file của Ticket này.>

## 2. Biên Giao Tiếp Với Các Ticket Khác (`Consumes & Produces`)
- **Kế thừa từ Ticket trước (`Consumes`):** <Liệt kê chính xác đường dẫn & tên bảng/type/service/port đã có sẵn từ các Ticket `Blocked by` để gọi khớp 100%, không tạo trùng.>
- **Bàn giao cho Ticket sau (`Produces`):** <Liệt kê chính xác các modules/services/schemas/exports mà Ticket này phải hoàn tất.>

## 3. Danh Sách Files Sở Hữu Độc Quyền (`Exclusive File Ownership`)
- **Create:** `<danh sách đường dẫn chính xác>`
- **Modify:** `<danh sách đường dẫn chính xác>`
- **Test:** `<danh sách đường dẫn file test trong test/unit/... hoặc test/e2e/...>`
*(Tuyệt đối KHÔNG tạo hoặc sửa lấn sang các file thuộc Ticket sau).*

## 4. Hợp Đồng Kỹ Thuật Chi Tiết & Điểm Tử Huyệt Cần Khóa (`Contracts & Review Focus`)
- **Chi tiết Hợp đồng Kỹ thuật:**
  <Chép đầy đủ chữ ký hàm, cấu trúc bảng/index, Zod schemas, mã lỗi DomainException, quy tắc Redis/Transaction của các Task thuộc Ticket này từ plan.md.>
- **Điểm Tử Huyệt Bắt Buộc Khóa Bằng Test (`Review Focus`):**
  <Trích nguyên văn các mục Review Focus từ plan.md mà Ticket này chịu trách nhiệm khóa.>

## 5. Các Bước Thực Thi TDD & Cổng Nghiệm Thu (`TDD Execution`)
- [ ] **Bước 1 (RED):** <Chi tiết các ca kiểm thử cần viết trước + lệnh chạy test lẻ xác nhận báo ĐỎ đúng lý do>
- [ ] **Bước 2 (GREEN):** <Chi tiết hiện thực code sản phẩm / migration theo đúng hợp đồng trên>
- [ ] **Bước 3 (VERIFY):** Chạy `<lệnh test của Ticket>` và chạy trọn cổng `yarn verify` (`typecheck + lint + test + test:e2e`) xác nhận **XANH 100%**, tiếp theo vượt qua vòng Thanh Tra Độc Lập (`QA Lead + Dev Lead`).
```

2. **Xuất bảng điều phối tổng tại `.scratch/<slug>/issues/INDEX.md`:**

```markdown
# Bảng Điều Phối Thi Công Tickets: `<slug>`

- **Master Plan gốc:** `.scratch/<slug>/plan.md`
- **Spec tham chiếu:** `.scratch/<slug>/spec.md`

| Mã | File Ticket | Ánh xạ Master Plan | Blocked by | Status | Lệnh chạy ở phiên chat mới |
| :- | :---------- | :----------------- | :--------- | :----- | :------------------------- |
| `01` | `01-<ticket-slug>.md` | `Task ...` | `None` | `ready-for-agent` | `/trendify-build <slug> 01` |
| `02` | `02-<ticket-slug>.md` | `Task ...` | `01` | `ready-for-agent` | `/trendify-build <slug> 02` |
```

### Kết thúc & Bàn Giao Sang Pha Build
Đưa đường dẫn mở `.scratch/<slug>/issues/INDEX.md` và nhắc câu chốt:
> *"Đã đóng gói xong `<N>` Tickets thi công độc lập tại `.scratch/<slug>/issues/`! Hãy **mở một phiên chat mới** sạch bộ nhớ và gõ: `/trendify-build <slug> 01` để thi công TDD, Thanh tra sâu và `git commit` gọn cột mốc Ticket `01` đầu tiên."*
