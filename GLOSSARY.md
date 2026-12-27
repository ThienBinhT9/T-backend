# Trendify Domain & System Glossary (`GLOSSARY.md`)

Từ điển này định nghĩa **Ngôn ngữ Chung (Ubiquitous Language)** được sử dụng thống nhất trong trao đổi nghiệp vụ, Spec, tên bảng Database, tên Class/Method và Test Case của dự án Trendify.

> **Quy tắc cho Lập trình viên & AI Agents:** Luôn sử dụng chính xác các thuật ngữ bên dưới; không tự ý dùng từ đồng nghĩa lệch chuẩn. Khi xuất hiện khái niệm nghiệp vụ mới (qua `/grill-with-docs` hoặc `/domain-modeling`), cập nhật bổ sung vào tài liệu này.

---

## 1. Các Cổng & Tác Nhân Hệ Thống (System Surfaces & Actors)

| Thuật ngữ chuẩn | Định nghĩa | Thuật ngữ TRÁNH dùng lẫn |
| :--- | :--- | :--- |
| **Client API** (`apps/client-api`) | Cổng HTTP phục vụ ứng dụng mua sắm của người dùng cuối (Mobile App & Web dành cho **Buyer** và khách vãng lai). | Public Server, Frontend Backend, User Server |
| **Seller API** (`apps/seller-api`) | Cổng HTTP riêng phục vụ Kênh Người Bán (Seller Center) dành cho **Shop Owner** và **Shop Member** vận hành gian hàng. | Merchant Server, Shop Portal Backend |
| **Admin API** (`apps/admin-api`) | Cổng HTTP nội bộ phục vụ hệ thống quản trị vận hành toàn sàn (Admin Dashboard của **Platform Admin**). | Backoffice Server, CMS API, Staff API |
| **Worker** (`apps/worker`) | Tiến trình nền không mở cổng HTTP, chuyên tiêu thụ hàng đợi RabbitMQ và chạy lịch định kỳ (Cron). | Background Server, Queue App, Daemon |
| **Correlation ID** (`x-correlation-id`) | Mã định danh UUID v4 gắn suốt vòng đời của một yêu cầu từ HTTP xuống Database và xuyên qua RabbitMQ sang Worker để truy vết log. | Request ID, Trace Token |

---

## 2. Các Khái Niệm Kỹ Thuật & Nghiệp Vụ Nền Tảng

| Thuật ngữ chuẩn | Định nghĩa | Thuật ngữ TRÁNH dùng lẫn |
| :--- | :--- | :--- |
| **Domain Module** (`libs/modules/<name>`) | Đơn vị đóng gói trọn vẹn một miền nghiệp vụ độc lập giao thức (chứa Service, Repository, Domain Errors, Schemas/Types dùng chung cho cả 3 `apps/`). | Feature Folder, Shared Controller |
| **Domain Exception** (`DomainException`) | Lỗi vi phạm quy tắc nghiệp vụ không phụ thuộc HTTP, được định nghĩa qua `DomainErrorDefinition` (`code`, `category`, `message`). | Business HttpException, AppError |
| **CLS Transaction** | Giao dịch PostgreSQL được lan truyền tự động trong ngữ cảnh bất đồng bộ (`nestjs-cls`) thông qua `DatabaseService.transaction()`, cho phép lồng nhau bằng Savepoint mà không cần truyền tham số `tx`. | Ambient Transaction, Global Tx |
| **Locale** (`locale` / `x-locale`) | Mã định danh ngôn ngữ theo chuẩn BCP 47 / ISO 639-1 (mặc định `vi`, hỗ trợ `en` và mở rộng thêm ngôn ngữ mới không đổi cấu trúc), sử dụng thống nhất từ cài đặt ngôn ngữ tài khoản, ngữ cảnh xử lý yêu cầu hiện tại đến thông điệp chạy nền. | `lang`, `preferred_locale`, `languageCode`, `lang_id` |
| **Locale Namespace** | Đơn vị phân vùng tệp từ điển bản dịch theo ranh giới kiến trúc — tách biệt giữa từ điển nền tảng dùng chung toàn hệ thống và từ điển đặc thù đóng gói bên trong từng **Domain Module** để đồng bộ với hệ thống quản trị dịch thuật (TMS) của đội Biên dịch. | Global Translation Dump, Hardcoded Error String |
| **Async Context Envelope** | Vỏ ngữ cảnh chuẩn bao ngoài mọi thông điệp hoặc tác vụ bất đồng bộ chuyển sang **Worker**, luôn mang cặp định danh truy vết (**Correlation ID**) và ngôn ngữ đích (**Locale**) để tiến trình nền xử lý độc lập ngoài vòng đời HTTP. | Raw Queue Payload, Untraced Job |
| **Retry Wait Queue** | Hàng đợi đệm trên RabbitMQ không gắn tiến trình tiêu thụ trực tiếp, giữ tạm các thông điệp gặp lỗi hạ tầng tạm thời theo thời gian trễ cố định của hàng đợi trước khi tự động hoàn trả về hàng đợi chính để thử lại mà không giam slot xử lý của **Worker**. | In-Memory Sleep Queue, Immediate Requeue |
| **Dead-Letter Queue (DLQ)** | Hàng đợi biệt lập lưu trữ các thông điệp bất đồng bộ thất bại vĩnh viễn (do vi phạm **Domain Exception**, sai lược đồ dữ liệu hoặc đã vượt trần số lần thử lại) kèm siêu dữ liệu chẩn đoán để vận hành kiểm tra hoặc phát lại mà không làm nghẽn hàng đợi chính. | Trash Queue, Error Bucket, Dropped Message |

---

## 3. Miền Nghiệp Vụ Sản Phẩm (Sàn TMĐT Thời Trang Đa Gian Hàng)

| Thuật ngữ chuẩn | Định nghĩa | Thuật ngữ TRÁNH dùng lẫn |
| :--- | :--- | :--- |
| **Guest** | Khách vãng lai truy cập **Client API** khi chưa đăng nhập, được phép duyệt xem nội dung và **Shop** công khai nhưng chưa thể thực hiện hành động gắn với định danh hay giao dịch. | Anonymous Buyer, Temp User |
| **User** | Tài khoản định danh người dùng tiêu dùng trên **Client API** (Web & Mobile App mua sắm/xu hướng), độc lập hoàn toàn với **Seller Account** và **Platform Admin**. | Seller Account, Admin, Merchant |
| **Buyer** | Tư cách của **User** khi thực hiện các hành động mua sắm cá nhân (thả tim, săn voucher, quản lý giỏ hàng, đặt đơn và thanh toán) trên **Client API**. | End-Client, Shopper, Guest |
| **Seller Account** | Tài khoản định danh thương mại độc lập trên **Seller API** (Kênh Người Bán), dùng cho **Shop Owner** và **Shop Member** đăng nhập vận hành một hoặc nhiều **Shop** qua **Shop Membership** (tách biệt với **User**, có thể liên kết cầu nối tùy chọn khi nối kênh). | Buyer Account, Shared Shop Login, Platform Admin |
| **Shop** | Một gian hàng kinh doanh thời trang hoạt động trên sàn Trendify, có hàng hóa, tồn kho, đơn hàng và đội ngũ vận hành riêng. | Storefront, Tenant, Merchant Account, Vendor |
| **Shop Membership** | Mối liên kết xác lập tư cách thành viên và phạm vi quyền hạn (**Shop Owner** hoặc **Shop Member**) của một **Seller Account** trong ngữ cảnh một **Shop** cụ thể. | Sub-account Shared Credential, Global Role |
| **Shop Owner** | **Seller Account** nắm quyền sở hữu cao nhất của một **Shop**, có toàn quyền quản trị gian hàng và cấp hoặc thu hồi **Shop Membership** của các **Shop Member** trong gian hàng đó. | Master Seller, Boss, Shop Admin |
| **Shop Member** | **Seller Account** độc lập được **Shop Owner** cấp **Shop Membership** để tham gia vận hành một **Shop** cụ thể theo một hoặc nhiều **Shop Role** được phân công. | Shared Password Account, Buyer Staff |
| **Shop Role** | Nhóm quyền chức năng gán cho **Shop Member** trong phạm vi một **Shop**, bao gồm cả vai trò mẫu chuẩn do sàn cung cấp sẵn và vai trò tùy chỉnh do **Shop Owner** thiết lập từ danh mục quyền nguyên tử. | Global Role, Hardcoded Staff Type |
| **Platform Admin** | Tài khoản nhân sự quản trị nội bộ của toàn sàn Trendify (độc lập hoàn toàn với **User** và **Seller Account**), làm việc thông qua cổng **Admin API** theo phân quyền chức năng của sàn. | System User, Super Seller, Root |
