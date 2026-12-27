# Bối Cảnh Sản Phẩm & Định Hướng Quy Mô (`docs/PRODUCT_CONTEXT.md`)

Tài liệu này định nghĩa **bản chất kinh doanh, mô hình người dùng, quy mô chịu tải và các ràng buộc nghiệp vụ sống còn** của Trendify. Mọi thiết kế kiến trúc (`/trendify-spec`), lập bản vẽ kỹ thuật (`/trendify-plan`) và rà soát mã nguồn đều bắt buộc lấy tài liệu này làm kim chỉ nam.

---

## 1. Bản Chất Sản Phẩm (Product Identity)

- **Mô hình:** Sàn Thương mại điện tử Thời trang & Xu hướng đa gian hàng (**Multi-Vendor Fashion & Social E-commerce Marketplace**).
- **Nền tảng phục vụ:** Phục vụ đồng thời người dùng trên cả **Mobile App (iOS/Android)** và **Web**.

---

## 2. Mô Hình Tác Nhân Đa Tầng (Actors & Multi-Role Organization)

Hệ thống phân tách chặt chẽ giữa **Định danh Tài khoản**, **Vai trò trong từng Gian hàng (Shop)** và **Quản trị viên Nội bộ của Sàn**:

1. **Khách mua hàng & Khách vãng lai (`Buyer` & `Guest`):**
   - **Truy cập mở không cần đăng nhập (`Guest Browsing` & `Optional Auth`):** Người dùng mở Web hoặc Mobile App có thể tự do lướt xem xu hướng, danh mục, tìm kiếm, xem chi tiết sản phẩm và gian hàng mà **không bắt buộc đăng nhập** (nếu đã đăng nhập thì API tự nhận diện ngữ cảnh người dùng để cá nhân hóa như hiển thị trạng thái đã thích/đã lưu voucher).
   - **Hành động yêu cầu xác thực (`Protected Actions`):** Chỉ khi thực hiện các thao tác gắn với định danh hoặc giao dịch (thả tim, lưu voucher, quản lý giỏ hàng/đặt đơn, thanh toán, mở hoặc vận hành `Shop`) hệ thống mới bắt buộc đăng nhập.
2. **Hệ sinh thái Gian hàng (`Shop` — Mô hình Tổ chức Nhiều Thành viên / Multi-Member Tenant):**
   - **Tài khoản Kênh Người Bán độc lập (`Seller Account`):** Tách biệt hoàn toàn không gian tài khoản và phiên đăng nhập với tài khoản mua sắm tiêu dùng (`User` trên `client-api`), theo mô hình TikTok Shop Seller Center. Mở đường sẵn liên kết cầu nối tùy chọn (`linked_user_id`) khi cần nối kênh/OAuth từ tài khoản người dùng sang mà không trộn lẫn hai bảng định danh.
   - **Chủ gian hàng (`Shop Owner`):** `Seller Account` sở hữu pháp lý/kinh doanh cao nhất của một `Shop`.
   - **Nhân viên vận hành gian hàng (`Shop Member`):** Một gian hàng lớn có nhiều nhân sự cùng vận hành với tài khoản `Seller Account` riêng và các nhóm quyền riêng biệt trong phạm vi gian hàng đó (VD: *Quản lý sản phẩm, Xử lý đơn & Kho vận, CSKH, Marketing/Khuyến mãi, Kế toán gian hàng*) — **tuyệt đối không dùng chung mật khẩu của `Shop Owner` và không dính dáng tới tài khoản mua sắm cá nhân**.
   - **Bề mặt API riêng (`apps/seller-api`):** Kênh Người Bán (Seller Center) có giao diện & tên miền riêng, kết nối qua cổng HTTP độc lập `apps/seller-api` (tách biệt tải trọng, CORS, Rate-limit và Swagger với `apps/client-api`, nhưng dùng chung `@libs/modules` và Database).
   - **Nguyên tắc thiết kế cốt lõi cho `Authen / IAM`:** Đối xứng vật lý 3 cổng — 3 không gian định danh độc lập (`users` cho `client-api`, `seller_accounts` cho `seller-api`, `platform_admins` cho `admin-api`). Trên `seller-api`, không khóa cứng một cột `role` đơn lẻ trên `seller_accounts`, vì một `Seller Account` có thể sở hữu hoặc làm nhân viên vận hành cho một hoặc nhiều `Shop` thông qua bảng quan hệ thành viên & phân quyền theo ngữ cảnh gian hàng (`Shop Membership & Scoped RBAC`).
3. **Quản trị viên Sàn (`Platform Admin` — truy cập qua `apps/admin-api`):**
   - Nhân sự nội bộ vận hành toàn sàn Trendify, phân quyền RBAC theo chức năng (Super Admin, Kiểm duyệt Gian hàng/Sản phẩm, Vận hành Đơn hàng/Khiếu nại, Đối soát Thanh toán). Tách biệt hoàn toàn bề mặt xác thực và phân quyền với cả `User` lẫn `Seller Account`.

---

## 3. Quy Mô Mục Tiêu & Đặc Tính Tải Trọng (Scale & Traffic Profile)

Hệ thống được thiết kế ngay từ đầu ở tiêu chuẩn **High-Scale Production (Quy mô Hàng triệu Người dùng, Tải Đọc & Ghi đồng thời rất cao)**:

- **Tải Đọc (High-Throughput Reads):** Lưu lượng duyệt danh mục thời trang, trang chi tiết sản phẩm, bảng tin xu hướng cực lớn → Bắt buộc tối ưu hóa PostgreSQL Indexes (tránh Sequential Scan trên bảng lớn), phân trang hiệu năng cao (Cursor/Keyset Pagination cho luồng lướt Mobile), và tận dụng triệt để `CacheService` (Singleflight chống Cache Stampede + TTL Jitter chống Cache Avalanche).
- **Tải Ghi & Đỉnh Đột Biến (High-Concurrency Writes & Traffic Spikes):** Thường xuyên diễn ra các đợt **Flash Sale / Săn Voucher giới hạn số lượng / Mở bán bộ sưu tập hot** nơi hàng nghìn request đập vào cùng một mã sản phẩm (SKU) hoặc cùng một mã giảm giá tại cùng một mili-giây.
- **Yêu cầu Kiến trúc Bắt buộc cho Quy mô lớn:**
  - Không bao giờ giữ kết nối Database (`PG_POOL`) chờ các tác vụ mạng ngoài hoặc Redis bên trong `transaction()`.
  - Mọi bảng tăng trưởng lớn phải tính toán chiến lược khóa chính, khóa ngoại, index và truy vấn không gây khóa bảng diện rộng (*Table Lock*).
  - Mọi thao tác nhạy cảm về số lượng hoặc trạng thái phải an toàn tuyệt đối dưới tải đồng thời (Atomic SQL / Row-level Locking hợp lý / Optimistic Concurrency hoặc Idempotency Key).

---

## 4. Nghiệp Vụ Trọng Yếu & Độ Nhạy Cảm Cao (Mission-Critical Domains)

1. **Đơn hàng & Thanh toán Trực tuyến (`Orders & Online Payments`):**
   - Tích hợp cổng thanh toán trực tuyến và nhận Webhook kết quả giao dịch.
   - Đòi hỏi tính chính xác tài chính tuyệt đối: chống thanh toán trùng, xử lý Webhook lũy đẳng (*Idempotent*), máy trạng thái đơn hàng (*Order State Machine*) chặt chẽ và lưu vết kiểm toán (*Audit Trail*) cho mọi thay đổi trạng thái tiền/đơn.
2. **Tồn kho & Khuyến mãi Giới hạn (`Inventory & Limited Vouchers`):**
   - Tuyệt đối không được phép xảy ra lỗi **Bán lố tồn kho (*Overselling* — tồn kho bị âm)** hoặc **Vượt trần lượt dùng Voucher (*Over-redemption*)** ngay cả khi hàng trăm/nghìn người bấm đặt hàng cùng một thời điểm.
3. **Bảo mật Phiên & Phân quyền Đa Ngữ cảnh (`Session Security & Tenant Isolation`):**
   - Hỗ trợ quản lý phiên đăng nhập đa thiết bị (Web + Mobile App), có khả năng thu hồi phiên/khóa tài khoản hoặc thu hồi quyền nhân viên rời khỏi `Shop` có hiệu lực tức thì mà không làm lộ dữ liệu chéo giữa các `Shop` (*Zero Cross-Shop IDOR*).
