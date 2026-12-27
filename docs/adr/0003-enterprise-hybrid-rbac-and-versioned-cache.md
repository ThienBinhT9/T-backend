# ADR-0003: Kiến Trúc Phân Quyền Enterprise Hybrid RBAC & Vô Hiệu Hóa Cache O(1) Qua `rbac_version`

- **Trạng thái:** Đã chấp thuận (Accepted)
- **Ngày ghi nhận:** 2026-12-25
- **Phạm vi ảnh hưởng:** `apps/seller-api`, `apps/admin-api`, `@libs/common`, `@libs/modules/iam`, `libs/infrastructure/database/schema`

---

## Bối Cảnh (Context)

Trên sàn TMĐT đa gian hàng quy mô lớn, cả **Seller API** (phân quyền theo ngữ cảnh từng **Shop**) và **Admin API** (phân quyền vận hành toàn sàn) đều phải đáp ứng đồng thời:
1. Các gian hàng nhỏ mới mở cần gán nhanh vai trò vận hành chuẩn trong 1 thao tác mà không phải tự cấu hình quyền từ đầu.
2. Các thương hiệu/chuỗi cửa hàng lớn (và đội vận hành nội bộ sàn) cần tự tạo **Custom Role** tùy chỉnh từng quyền lẻ trên giao diện mà không cần đội kỹ thuật sửa code.
3. Khi sửa quyền của một Custom Role đang gán cho hàng chục nhân sự, thay đổi quyền hạn phải có hiệu lực tức thì (`0ms`) mà không được chạy lệnh quét `SCAN`/`KEYS` gây nghẽn Redis.
4. Bộ kiểm thử tích hợp (`cleanTestState`) thực thi `TRUNCATE` toàn bộ bảng PostgreSQL trước mỗi test case, nên danh mục quyền gốc không được phụ thuộc vào dữ liệu seed tĩnh một lần trong SQL migration.

---

## Các Quyết Định Kiến Trúc (Decisions)

### 1. `Atomic Permission Registry` Định Nghĩa Chính Tắc Trong Code
- Mọi kiểm tra phân quyền tại Controller/Guard và Domain Service chỉ dựa trên **Quyền nguyên tử (`Permission`)** định dạng `<surface>:<resource>:<action>` (VD: `shop:product:write`, `shop:payout:manage`, `admin:shop:approve`), tuyệt đối không kiểm tra cứng theo tên Role.
- Danh mục mã quyền được khai báo Type-safe (`as const`) trong mã nguồn làm nguồn sự thật duy nhất để kiểm tra kiểu lúc biên dịch và xác thực mảng `permissions` bằng Zod trước khi ghi vào Database.

### 2. Mô Hình `Hybrid Roles` (`Owner / SuperAdmin Flag` + `System Preset Roles` + `Custom DB Roles`)
- **Quyền tối cao bất biến:** Tách cờ chủ sở hữu `is_owner` trên `shop_memberships` (và `is_super_admin` trên `platform_admins`). Các thao tác sinh tử của gian hàng khóa cứng `Owner-Only`, và không thành viên nào có thể xóa hoặc hạ quyền chủ sở hữu.
- **Kết hợp Vai trò mẫu trong Code & Vai trò tùy chỉnh trong DB:** Cung cấp sẵn bộ `System Preset Roles` khai báo bất biến từ Code (miễn nhiễm với `TRUNCATE` khi chạy E2E Test và dùng ngay cho gian hàng mới), song hành cùng bảng `shop_roles` (gắn `shop_id`) và `admin_roles` trong PostgreSQL để tạo/sửa/xóa các Custom Role chứa mảng `permissions: text[]`. Một thành viên có thể mang nhiều Role (quyền thực tế là hợp `UNION` của các tập quyền).

### 3. Vô Hiệu Hóa Cache Quyền Hàng Loạt O(1) Bằng `rbac_version`
- Lưu bộ đếm nguyên tử `rbac_version` trên bảng `shops` (đồng bộ khóa nhẹ `seller:shop_rbac_ver:{shopId}` trên Redis; tương tự `admin:rbac_ver` cho cổng Admin).
- Khi chỉnh sửa hoặc xóa một Custom Role của **Shop**, hệ thống tăng `rbac_version + 1` trong giao dịch DB và nâng version trên Redis bằng 1 lệnh O(1) sau khi `COMMIT`, làm toàn bộ cache quyền cũ của mọi thành viên thuộc **Shop** đó tự động hết hiệu lực tức thì mà không cần tìm xóa từng key thành viên.

### 4. Luật Trần Cấp Quyền (`Grant-Ceiling Rule`) Chống Leo Thang Đặc Quyền
- Một tài khoản được giao quyền quản lý nhân sự/vai trò (`shop:member:manage` hoặc `admin:iam:manage`) chỉ được phép tạo Role hoặc gán những `Permission` nằm trong chính tập quyền hiệu lực hiện có của người đó (*Subset Enforcement*), ngăn chặn triệt để việc tự tạo Custom Role vượt quyền rồi tự gán cho mình.

---

## Hệ Quả & Ràng Buộc (Consequences)

- **Tích cực:** Các module nghiệp vụ về sau chỉ cần gắn Decorator quyền nguyên tử cố định mà không bao giờ phải cấu trúc lại hệ thống phân quyền; vừa nhanh cho Shop nhỏ, vừa đủ độ sâu cho chuỗi thương hiệu lớn; đảm bảo thu hồi quyền tức thì với chi phí O(1).
- **Ràng buộc:** Khi một mã `Permission` cũ trong code bị đổi tên hoặc loại bỏ trong tương lai, cần kèm migration làm sạch mảng `permissions` trong `shop_roles` / `admin_roles` hoặc lọc qua tập quyền hợp lệ của `Permission Registry` khi nạp lên RAM.
