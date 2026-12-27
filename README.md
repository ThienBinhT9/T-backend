# Trendify Backend

Hệ thống Backend được xây dựng trên kiến trúc **NestJS Monorepo + Fastify + SWC**, tách biệt các cổng ứng dụng (`client-api`, `admin-api`) và tiến trình xử lý ngầm (`worker`), dùng chung phần lõi tại `libs/`.

---

## 1. Yêu cầu môi trường

- **Node.js:** `>= 22` (khuyến nghị dùng `nvm use` để tự nhận theo `.nvmrc`)
- **Package Manager:** `Yarn` (bật sẵn qua `corepack enable`)
- **Docker Desktop:** Dùng để chạy PostgreSQL & Redis local

---

## 2. Cấu trúc thư mục gốc

```text
trendify-backend/
├── apps/       # Các tiến trình khởi chạy độc lập (client-api, admin-api, worker)
├── libs/       # Toàn bộ lõi dùng chung (config, common, infrastructure, modules)
├── test/       # Kiểm thử tích hợp (E2E) & kiểm thử chịu tải đồng thời
├── docker/     # Dockerfile & docker-compose cho môi trường local/server
├── scripts/    # Kịch bản bắn tải (load test), tạo dữ liệu mẫu & công cụ phụ trợ
└── docs/       # Tài liệu kiến trúc & quy ước tích hợp API
```

---

## 3. Các câu lệnh thường dùng

```bash
# Cài đặt thư viện
yarn install

# Chạy từng ứng dụng ở chế độ phát triển (tự reload khi lưu file)
yarn dev:client     # Cổng Client API      (Port 3000)
yarn dev:admin      # Cổng Admin API       (Port 3001)
yarn dev:worker     # Tiến trình chạy ngầm (Queue & Cron)

# Kiểm tra lỗi kiểu dữ liệu & cú pháp
yarn typecheck
yarn lint
yarn format

# Chạy kiểm thử
yarn test
yarn test:e2e

# Biên dịch toàn bộ dự án ra dist/
yarn build:all
```
