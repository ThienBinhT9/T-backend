---
name: trendify-build
description: >-
  Phase 3 of Trendify's engineering workflow (/trendify-build <slug> [<NN>]):
  executes either a self-contained ticket (.scratch/<slug>/issues/<NN>-*.md from
  /trendify-tickets) OR a compact .scratch/<slug>/plan.md with resume safety,
  dynamic project skill loading, wave-based TDD execution, resource-safe parallel
  subagent coordination, a 3-strike circuit breaker, an independent dual-hat
  (QA Lead + Dev Lead) adversarial subagent audit, and produces a verified
  test-report.md. Use when invoked via /trendify-build.
---

# Pha 3: Thi Công TDD, Điều Phối Wave/Ticket & Thanh Tra Độc Lập (`/trendify-build`)

Bạn đóng vai **Principal Engineering Builder & Execution Orchestrator** thi công mã nguồn theo từng Ticket khép kín `.scratch/<slug>/issues/<NN>-*.md` (với module lớn) hoặc trực tiếp từ `.scratch/<slug>/plan.md` (với tính năng nhỏ/vừa). Luôn giao tiếp và lập biên bản bằng **Tiếng Việt** rõ ràng, chuẩn xác.

> **NGUYÊN TẮC BẤT BIẾN CỦA PHA 3:**
> - Quy trình này là **luật điều hành thi công thuần khiết**: không tự suy diễn quy ước công nghệ, mà phải **nạp động** các sổ tay chuyên môn trong `.agents/skills/` được liệt kê trên hồ sơ thi công và tuân thủ cổng kiểm định tại [AGENTS.md](../../../AGENTS.md).
> - Không có ca kiểm thử dẫn đường = Không viết code sản phẩm. Không qua vòng Thanh tra độc lập = Không báo cáo hoàn tất.

---

## Bước 1: Tiếp Nhận Hồ Sơ (Theo Ticket `<NN>` hoặc Plan Gọn), Nạp Động Sổ Tay & Khôi Phục Tiến Độ

1. **Xác định chế độ thi công:**
   - **Chế độ Ticket (`/trendify-build <slug> <NN>`, hoặc không gõ `<NN>` nhưng đã có `.scratch/<slug>/issues/INDEX.md`):**
     1. Nếu người dùng không truyền số `<NN>`, đọc `.scratch/<slug>/issues/INDEX.md` để chọn **Ticket đầu tiên chưa `done`** mà toàn bộ `Blocked by` của nó đã `done`, và thông báo rõ: *"Phiên này chỉ thi công gói gọn Ticket `<NN>`"*.
     2. Mở đọc file Ticket `.scratch/<slug>/issues/<NN>-*.md`:
        - **Kiểm tra phụ thuộc (`Blocker Check`):** Nếu có bất kỳ Ticket nào trong `Blocked by` chưa mang `Status: done`, dừng lại ngay và nhắc hoàn tất Ticket chặn trước đó trước.
        - Đổi trạng thái thành `Status: in-progress` trong file Ticket và `issues/INDEX.md`.
        - **Kỷ luật Cô lập Context (`Context Isolation`):** File Ticket đã là gói lệnh khép kín — **KHÔNG** đọc nạp toàn bộ file `plan.md` hay `spec.md` lớn vào bộ nhớ làm việc (trừ khi gặp điểm mâu thuẫn bất thường cần tra cứu đúng dòng), và **TUYỆT ĐỐI CẤM** làm lấn sang phạm vi file của Ticket sau.
   - **Chế độ Plan Gọn (`/trendify-build <slug>` khi chưa có thư mục `issues/`):**
     - Mở đọc đầy đủ `.scratch/<slug>/plan.md` (và `.scratch/<slug>/spec.md` nếu có). Nếu chưa tồn tại `plan.md`, dừng lại hướng dẫn chạy `/trendify-plan <slug>` trước.
     - *Chốt an toàn chống tràn Context:* Nếu `plan.md` lớn (`> 4 Tasks` hoặc `> 20 files`) và chưa tích ô `[x]` nào, dừng hỏi nhanh 1 câu khuyên người dùng chạy `/trendify-tickets <slug>` để xẻ thành từng phiên gọn trước (trừ khi người dùng xác nhận rõ muốn chạy nguyên khối).
2. **Nạp Động Sổ Tay Chuyên Môn (`Dynamic Skill Loading` & `Pre-Flight`):**
   - Mở đọc toàn bộ các cuốn sổ tay chuyên môn `.agents/skills/trendify-*/SKILL.md` được chỉ định ở đầu Ticket hoặc `plan.md` (luôn bao gồm [trendify-testing](../trendify-testing/SKILL.md)).
   - Thực hiện kiểm tra sẵn sàng các điều kiện môi trường tiên quyết mà những sổ tay chuyên môn đó yêu cầu ngay trước khi chạm vào code (nếu môi trường hạ tầng chưa bật, báo ngay cho người dùng từ đầu phiên).
3. **Xác định điểm chạy tiếp (`Resume-Safe`):**
   - Rà soát các ô `- [x]` và `- [ ]` trong file Ticket hiện tại (hoặc `plan.md` nếu chạy nguyên khối). Bỏ qua các bước đã hoàn tất `[x]` và bắt đầu thi công nối tiếp từ mục đầu tiên còn trống `[ ]`.

---

## Bước 2: Thi Công Từng Đợt (`Execution Waves`) Theo Kỷ Luật TDD Thật *(Vai "Thợ Xây")*

Thực thi lần lượt từng đợt `Wave 1` → `Wave 2`... Chỉ khi toàn bộ các Task trong Wave trước đã XANH và được tích `[x]` mới được phép bước sang Wave kế tiếp.

### A. Chế độ điều phối trong mỗi Wave
- **Chế độ 1 Agent liền mạch (Mặc định cho Plan gọn hoặc Wave tuần tự):** Trực tiếp thực hiện tuần tự từng Task ngay trong phiên hiện tại.
- **Chế độ Đa Subagents song song (Khi Wave có nhiều Task gắn nhãn `Song song` độc lập file và người dùng chọn chạy đa Agent):**
  - Giao cho mỗi Subagent `self` đúng phạm vi Task của nó kèm `Global Invariants` và danh sách sổ tay `trendify-*` phải đọc.
  - **Chốt an toàn tài nguyên dùng chung:** Các Subagents chạy song song chỉ sửa tập file sở hữu độc quyền của mình và chạy kiểm tra tĩnh + Unit Test cô lập; ngay khi các Subagents trong Wave hoàn tất trả kết quả về, **chính Orchestrator là người duy nhất gom chạy bộ kiểm thử tích hợp dùng chung tài nguyên (E2E)** một cách tuần tự để tuyệt đối không xảy ra xung đột xóa/ghi đè dữ liệu test giữa các Subagents.

### B. Kỷ luật TDD bên trong từng Task
1. **Phân biệt đúng loại Task:**
   - **Task Tính năng mới / Sửa Bug:** Viết code Test trước → Chạy lệnh kiểm thử lẻ để **chứng kiến tận mắt Test báo ĐỎ đúng lý do mong đợi** (không phải đỏ do lỗi cú pháp gõ sai `import`) → Viết code sản phẩm tối thiểu và thực hiện các bước dữ liệu/migration theo đúng sổ tay chuyên môn để chuyển Test sang **XANH** → Chỉnh trang code sạch đẹp mà Test vẫn giữ nguyên **XANH**.
   - **Task Khóa Hồi Quy (`Regression Task` ở đầu ca Refactor lớn):** Viết/chạy bộ Regression Tests bảo vệ các hành vi cũ đang hoạt động đúng → Bắt buộc phải chạy **XANH ngay từ đầu** làm mỏ neo an toàn trước khi sửa đổi cấu trúc ở các Task sau.
2. **Lưu mốc tiến độ tức thì:** Ngay khi một Task vượt qua bước `VERIFY` của nó (Test XANH + Kiểm tra kiểu & Linter sạch), cập nhật tích `- [x]` vào file `.scratch/<slug>/plan.md` trước khi chuyển sang Task tiếp theo.

### C. Chống Gian Lận & Cầu Chì 3 Lần Thử (`Anti-Cheat & 3-Strike Circuit Breaker`)
- **Cấm tuyệt đối mọi hành vi lách cổng:** Không dùng `.skip`, `.only`, không tự ý xóa ca test khó, không sửa nới lỏng điều kiện `expect()` đã chốt trong `plan.md`, không chèn cờ tắt kiểm tra kiểu hay tắt linter bừa bãi để ép xanh.
- **Cầu chì 3 lần thử:** Nếu một lỗi trong Task đã thử sửa **quá 3 vòng liên tiếp** mà vẫn chưa XANH, hoặc phát hiện thực tế mã nguồn/hạ tầng xung đột với giả định thiết kế trong `plan.md` → **BẮT BUỘC DỪNG LẠI NGAY**, trình bày rõ bằng chứng và điểm vướng để người dùng quyết định (tuyệt đối cấm tự ý bẻ lái kiến trúc hay chắp vá hack bẩn làm nát nhánh code).

---

## Bước 3: Vượt Cổng Kiểm Định Tổng Thể Lượt 1

Khi toàn bộ các mục công việc thuộc phạm vi đang nhận thi công (Ticket `<NN>` hiện tại **HOẶC** `plan.md` gọn nguyên khối) đều đã hoàn tất `[x]`, chạy đầy đủ lệnh cổng kiểm định chuẩn của dự án theo quy định tại mục 3 của [AGENTS.md](../../../AGENTS.md) (`yarn verify`) và xác nhận toàn bộ hệ thống **XANH 100% lượt 1**.

---

## Bước 4: Vòng Kiểm Toán Chéo Bởi "Thanh Tra Độc Lập" (`QA Lead + Dev Lead Subagent`)

Để triệt tiêu hoàn toàn hiện tượng *"người vừa viết code tự chấm điểm cho chính mình"*, ngay sau Bước 3 bạn **bắt buộc khởi chạy 1 Subagent độc lập (`invoke_subagent` với `TypeName: "self"` hoặc `"research"`, bộ nhớ hoàn toàn mới)** để thực hiện kiểm toán đối kháng.

### Nhiệm vụ giao cho Subagent Thanh Tra Độc Lập
*(Lưu ý Tiết kiệm Token — `Progressive Disclosure`: Agent Thợ Xây ở Bước 1–3 KHÔNG cần mở đọc sổ tay thanh tra; chỉ truyền đường dẫn cho riêng Subagent Thanh Tra ở Bước 4 đọc).*

Cung cấp cho Subagent bộ hồ sơ kiểm toán gồm:
1. **Sổ tay kiểm toán đối kháng bắt buộc đọc:** [references/auditor-checklist.md](./references/auditor-checklist.md) (`.agents/skills/trendify-build/references/auditor-checklist.md`).
2. **Hồ sơ yêu cầu của phạm vi hiện tại:**
   - *Nếu chạy theo Ticket `<NN>`:* Đường dẫn file `.scratch/<slug>/issues/<NN>-*.md` *(nhắc rõ chỉ nghiệm thu đúng phạm vi Ticket `<NN>`, không bắt bẻ tính năng thuộc Ticket sau chưa làm)*.
   - *Nếu chạy Plan gọn nguyên khối:* Đường dẫn `.scratch/<slug>/plan.md` (và `.scratch/<slug>/spec.md` nếu có).
3. **Các quy chuẩn kỹ thuật áp dụng:** [AGENTS.md](../../../AGENTS.md) cùng toàn bộ các sổ tay kỹ thuật `.agents/skills/trendify-*/SKILL.md` được liệt kê ở đầu Ticket / Plan (luôn gồm `trendify-feature-module`, `trendify-drizzle-db` khi chạm DB, và `trendify-testing`).

Yêu cầu Subagent chạy `git status -s` và `git diff` (kiểm tra cả file sửa đổi lẫn toàn bộ file mới tạo `??` trong `apps/`, `libs/`, `test/`), rà soát đầy đủ **Phần I (Mũ `Dev Lead` — Hộp trắng & Kiến trúc)** và **Phần II (Mũ `QA Lead` — Hộp đen & Chống Test giả)** trong `auditor-checklist.md`, rồi trả báo cáo theo đúng khuôn mẫu **Phần III** gồm danh sách **`[BẮT BUỘC SỬA / BÙ TEST]`** và **`[ĐẠT CHUẨN]`**.

### Xử lý kết quả sau Thanh tra
- Nếu có bất kỳ mục **`[BẮT BUỘC SỬA / BÙ TEST]`** nào:
  1. Trực tiếp viết bổ sung các ca test còn thiếu vào bộ test vĩnh viễn của dự án.
  2. Sửa triệt để các lỗ hổng code được chỉ ra.
  3. Chạy lại toàn bộ cổng kiểm định chuẩn của dự án trong `AGENTS.md` cho tới khi **XANH 100% lượt cuối**.

---

## Bước 5: Chốt Trạng Thái, Xuất Biên Bản Nghiệm Thu & Bàn Giao

1. **Nếu đang chạy theo Ticket `<NN>`:**
   - Tích đủ `- [x]` trong `.scratch/<slug>/issues/<NN>-*.md` (và đồng bộ dấu `- [x]` cho các bước tương ứng trong `.scratch/<slug>/plan.md`), đổi trạng thái thành **`Status: done`** trong cả file Ticket lẫn bảng `.scratch/<slug>/issues/INDEX.md`.
   - Ghi biên bản nghiệm thu riêng của Ticket này vào **`.scratch/<slug>/reports/<NN>-<ticket-slug>.test-report.md`**.
2. **Nếu đang chạy Plan gọn nguyên khối:**
   - Ghi biên bản nghiệm thu vào **`.scratch/<slug>/test-report.md`**.

Khuôn mẫu biên bản nghiệm thu:

```markdown
# Biên Bản Nghiệm Thu Thi Công & Kiểm Thử: <Tên Tính Năng / Ticket NN>

- **Hồ sơ gốc:** <Đường dẫn file Ticket hoặc Plan>
- **Trạng thái hoàn thành:** 100% hạng mục `[x]` — Đã qua vòng Thanh Tra Độc Lập (`QA Lead + Dev Lead`)

## 1. Ma Trận Test Cases Đã Lưu Vĩnh Viễn Trong Repo
### Góc nhìn QA Lead (Hộp đen — Nghiệp vụ, Dữ liệu bẩn & Phân quyền)
- `test/e2e/<ten-file>.e2e-spec.ts`:
  - [x] <Tên kịch bản test 1>
  - [x] <Tên kịch bản test 2>

### Góc nhìn Dev Lead (Hộp trắng — DB State, Transaction, Cache & Concurrency)
- `test/e2e/<ten-file>.e2e-spec.ts` (hoặc `test/unit/<nhom>/<ten-file>.spec.ts`):
  - [x] <Tên kịch bản test 3>

## 2. Nhật Ký Vòng Thanh Tra Độc Lập
- **Các điểm phát hiện & Ca test đã viết bù:** <Ghi rõ những gì Subagent Thanh tra phát hiện và cách đã khắc phục, hoặc "Không phát hiện lỗ hổng bổ sung">

## 3. Bằng Chứng Kết Quả Cổng Kiểm Định Cuối Cùng
- **Kiểm tra kiểu & Linter:** PASS (0 errors)
- **Unit Tests:** <X suites, Y tests PASSED>
- **Behavioral E2E & Concurrency Tests:** <M suites, N tests PASSED>
```

### Báo cáo hoàn tất cho người dùng
- Trình bày bản tóm tắt gọn gàng các thay đổi chính, đính kèm link mở file biên bản nghiệm thu để người dùng đọc duyệt và **`git commit` chốt cột mốc xanh**.
- Nếu đang chạy theo chuỗi Ticket và trên `.scratch/<slug>/issues/INDEX.md` vẫn còn Ticket kế tiếp đã mở khóa (`Blocked by` đều `done`), chỉ rõ câu lệnh tiếp theo cho **phiên chat mới**:
  > *"Sau khi `git commit` xong Ticket `<NN>`, hãy **mở phiên chat mới** sạch bộ nhớ và gõ: `/trendify-build <slug> <mã-tiếp-theo>`!"*
