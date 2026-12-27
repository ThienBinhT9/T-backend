# ADR-0002: Mô Hình 4 Tiến Trình, 3 Không Gian Định Danh Độc Lập & Xác Thực Phiên Lai

- **Trạng thái:** Đã chấp thuận (Accepted — mở rộng mục 1 của [ADR-0001](./0001-core-foundation-architecture.md))
- **Ngày ghi nhận:** 2026-12-25
- **Phạm vi ảnh hưởng:** `apps/client-api`, `apps/seller-api`, `apps/admin-api`, `@libs/common`, `@libs/modules/iam`, `libs/infrastructure/database/schema`

---

## Bối Cảnh (Context)

Sàn TMĐT đa gian hàng Trendify vận hành trên 3 bề mặt giao diện/tên miền tách biệt với đặc tính tải trọng và mô hình vận hành khác hẳn nhau:
1. **Client API (`apps/client-api`):** Phục vụ Web & Mobile App mua sắm đại chúng; >85% lưu lượng là khách vãng lai (**Guest**) và **User** đã đăng nhập lướt xem sản phẩm (`Optional Auth`), xen kẽ đỉnh tải ghi đột biến khi mua hàng/săn Voucher (`Required Auth`).
2. **Seller API (`apps/seller-api`):** Phục vụ Portal Kênh Người Bán ở tên miền riêng biệt, nơi **Shop Owner** và đội ngũ **Shop Member** (kho, đơn hàng, CSKH, marketing, kế toán) vận hành một hoặc nhiều **Shop**.
3. **Admin API (`apps/admin-api`):** Cổng nội bộ đặc quyền cao dành riêng cho **Platform Admin**.

Hệ thống cần giải đồng thời 3 bài toán kiến trúc: (1) không biến Redis/PostgreSQL thành điểm nghẽn trên luồng đọc lướt triệu RPS, (2) vẫn thu hồi phiên/khóa tài khoản/gỡ quyền nhân viên gian hàng tức thì (`0ms`), và (3) giữ ranh giới tài khoản thương mại của nhân sự gian hàng rạch ròi với tài khoản mua sắm cá nhân nhưng vẫn dùng chung một Database PostgreSQL để bảo toàn giao dịch ACID xuyên sàn.

---

## Các Quyết Định Kiến Trúc (Decisions)

### 1. Mở Rộng Lên 4 Tiến Trình Độc Lập Trong Cùng 1 PostgreSQL Database
- Tách 4 tiến trình tại `apps/`: `client-api`, `seller-api`, `admin-api` và `worker`, chia sẻ chung `@libs/*` và **1 PostgreSQL Database duy nhất** (đảm bảo Khóa ngoại và giao dịch ACID một pha qua `DatabaseService.transaction()` giữa tồn kho gian hàng, đơn mua và kiểm duyệt sàn).

### 2. Đối Xứng Vật Lý 3 Cổng — 3 Không Gian Định Danh & Phiên Độc Lập (`1 - 1 - 1`)
Theo mô hình *TikTok Shop Seller Center*, tách biệt hoàn toàn 3 thế giới tài khoản, bảng phiên và cặp khóa ký / JWT `aud`:
- **Client API ↔ `users` + `user_sessions` (`aud: 'trendify-client'`):** Chỉ phục vụ người dùng tiêu dùng (**User** / **Buyer**).
- **Seller API ↔ `seller_accounts` + `seller_sessions` (`aud: 'trendify-seller'`):** Phục vụ cả **Shop Owner** và **Shop Member**; phân quyền theo ngữ cảnh từng gian hàng thông qua `shops` và `shop_memberships` (một **Seller Account** có thể tham gia nhiều **Shop** với vai trò khác nhau). Dự phòng sẵn liên kết cầu nối tùy chọn (`linked_user_id` nullable) cho kịch bản đăng nhập nhanh OAuth nội bộ hoặc nối kênh KOL về sau mà không trộn chung bảng tài khoản.
- **Admin API ↔ `platform_admins` + `admin_sessions` (`aud: 'trendify-admin'`):** Chỉ phục vụ nhân sự quản trị sàn (**Platform Admin**).
- Token của bất kỳ cổng nào đem gọi sang hai cổng còn lại đều bị từ chối cứng ở tầng mật mã học (`401 Unauthorized`).

### 3. Xác Thực Phiên Lai (`Hybrid Short-lived JWT + Stateful Refresh Session + Phân tầng Kiểm tra Thu hồi Redis`)
- **Giao thức truyền tải Pure JSON + Bearer đồng nhất:** Cả 3 cổng giao tiếp thống nhất `Access Token` qua `Authorization: Bearer` và trao đổi `Refresh Token` qua JSON Body (không gắn Cookie trực tiếp tại tầng Fastify; trên Web, tầng Next.js BFF/Server Action tự bảo quản `HttpOnly Cookie` cùng tên miền FE, còn Mobile App lưu trong Keychain/Keystore).
- **Phiên gốc bền vững (Stateful Refresh Session):** Lưu trong PostgreSQL (`user_sessions`, `seller_sessions`, `admin_sessions`) với mã băm một chiều của `Refresh Token`, hỗ trợ quản lý đa thiết bị, xoay vòng token an toàn dưới tải đồng thời (*Refresh Token Rotation + Redis Grace Window*) và phát hiện dùng lại token bị đánh cắp (*Reuse Detection*).
- **Phân tầng xác thực `Access Token` (JWT ngắn hạn mang `sub`, `sid`, `av`, `aud`):**
  - **Luồng `Optional Auth` trên Client API:** Chỉ xác thực chữ ký và thời hạn JWT trực tiếp trên CPU (**Zero-I/O**, *Fail-open* — luồng lướt xem sản phẩm vẫn sống 100% kể cả khi Redis rung lắc).
  - **Luồng `Required Auth` trên Client API, toàn bộ Seller API và Admin API:** Sau khi xác thực chữ ký JWT, bắt buộc đối chiếu O(1) trạng thái phiên / `authVersion` trên Redis (kết hợp cache **Shop Membership** trên **Seller API** được xóa ngay khi thu hồi), đảm bảo khóa tài khoản, đăng xuất từ xa hay gỡ quyền **Shop Member** có hiệu lực tức thì.

### 4. Ngữ Cảnh Gian Hàng Tường Minh Trên Seller API (`Account-Scoped JWT` + Header `x-shop-id`)
- `Access Token` trên **Seller API** chỉ khẳng định danh tính **Seller Account** (`sub: sellerAccountId`, `sid`, `av`) — không nhúng cứng `shopId` hay `shopRole` vào bên trong JWT.
- Mọi API vận hành trong phạm vi một **Shop** truyền tường minh ngữ cảnh qua header `x-shop-id` (hoặc `:shopId` trên đường dẫn quản trị **Shop**); `ShopContextGuard` đối chiếu quyền thành viên qua Redis Cache `seller:membership:{shopId}:{sellerAccountId}` và nạp ngữ cảnh vào `nestjs-cls`.
- Thiết kế này triệt tiêu hoàn toàn lỗi thao tác nhầm gian hàng khi mở nhiều tab trình duyệt (*Multi-Tab Safe*) và cho phép thu hồi/hạ quyền **Shop Member** tại một **Shop** có hiệu lực tức thì (`0ms` qua `UNLINK` cache) mà không làm đứt phiên làm việc của người đó ở các **Shop** khác.

---

## Các Phương Án Đã Cân Nhắc & Lý Do Loại Bỏ (Considered Options)

- **Dùng chung bảng `users` cho cả Buyer và Seller:** Thuận tiện khi người mua bấm mở Shop lần đầu, nhưng làm nhân sự vận hành công ty (**Shop Member** như kế toán, kho vận) bị trói chung không gian email/SĐT với tài khoản mua sắm cá nhân, khóa tài khoản mua hàng ảnh hưởng sang vận hành doanh nghiệp và kém rạch ròi khi Portal Seller chạy trên tên miền độc lập.
- **Tách nhiều Database vật lý theo cổng (`client_db`, `seller_db`, `admin_db`):** Phá vỡ giao dịch ACID một pha và ràng buộc khóa ngoại giữa đơn hàng người mua và tồn kho gian hàng.
- **Stateless JWT thuần túy hoặc 100% Stateful Opaque Session:** Stateless JWT thuần không thể thu hồi quyền tức thì; Opaque Session trên mọi request đẩy 100% tải đọc lướt sản phẩm vào Redis.

---

## Hệ Quả & Ràng Buộc (Consequences)

- **Tích cực:** Ranh giới bảo mật, dữ liệu và mã nguồn giữa 3 cổng đối xứng, không thể leo thang đặc quyền chéo bề mặt; tải đọc trên **Client API** nhẹ tuyệt đối mà vẫn thu hồi quyền tức thì ở mọi thao tác nhạy cảm.
- **Đánh đổi cần kiểm soát:**
  - Người dùng cá nhân vừa mua sắm vừa mở **Shop** có 2 tài khoản ở 2 bề mặt độc lập (có thể hóa giải mượt về sau bằng luồng OAuth nội bộ *"Đăng nhập bằng tài khoản Trendify"* qua `linked_user_id`).
  - Phải kiểm soát xung đột đồng thời (*Concurrency / Grace Window*) khi xoay vòng `Refresh Token` và dùng `REDIS_CLIENT` trực tiếp (thay vì `CacheService` Fail-open có TTL Jitter) cho các chốt chặn bảo mật yêu cầu TTL chính xác.
