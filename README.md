# Trendify Backend

Hệ thống Backend xây dựng trên kiến trúc **NestJS 11 Monorepo + Fastify + SWC + Drizzle ORM (PostgreSQL 17) + Redis 7 + RabbitMQ 4 + Zod v4**, tách biệt 3 bề mặt HTTP (`client-api`, `seller-api`, `admin-api`) và tiến trình xử lý ngầm (`worker`), dùng chung toàn bộ phần lõi tại `libs/`.

---

## 1. Yêu cầu môi trường

- **Node.js:** `>= 22` (khuyến nghị dùng `nvm use` để tự nhận theo `.nvmrc`)
- **Package Manager:** `Yarn` (bật sẵn qua `corepack enable`, không dùng `npm` / `pnpm`)
- **Docker Desktop:** Chạy cụm hạ tầng local gồm **PostgreSQL 17** (`:5432`), **Redis 7** (`:6379`) và **RabbitMQ 4** (`:5672`, Management UI `:15672`)

---

## 2. Cấu trúc thư mục gốc

```text
trendify-backend/
├── apps/          # Các tiến trình độc lập (client-api, seller-api, admin-api, worker)
├── libs/          # Lõi dùng chung (@libs/config, @libs/common, @libs/infrastructure, @libs/modules)
├── test/          # Tập trung 100% kiểm thử: Pure Unit (test/unit/) & Behavioral E2E (test/e2e/)
├── docker/        # Cấu hình Docker Compose & khởi tạo PostgreSQL / RabbitMQ local
├── scripts/       # Công cụ phụ trợ, kịch bản kiểm định & rào chắn an toàn
├── docs/          # Tài liệu bối cảnh sản phẩm, kiến trúc kỹ thuật & biên bản ADR (docs/adr/)
└── GLOSSARY.md    # Từ điển thuật ngữ nghiệp vụ chuẩn hóa toàn hệ thống
```

---

## 3. Khởi tạo nhanh lần đầu (Quick Start)

```bash
# 1. Bật Corepack & cài đặt thư viện
corepack enable
yarn install

# 2. Tạo file biến môi trường local từ bản mẫu
# (Mặc định Docker local dùng postgres:postgres cho DB và trendify:trendify cho RabbitMQ)
cp .env.example .env

# 3. Khởi động cụm hạ tầng PostgreSQL 17, Redis 7 & RabbitMQ 4
yarn docker:up

# 4. Chạy migration cho cả DB phát triển (trendify_dev) và DB kiểm thử (trendify_test)
yarn db:migrate
NODE_ENV=test yarn db:migrate

# 5. Chạy phễu kiểm định toàn diện (Typecheck + Lint + Unit Test + Real-Infra E2E)
yarn verify
```

---

## 4. Các câu lệnh thường dùng

```bash
# Chạy từng ứng dụng ở chế độ phát triển (tự reload với SWC)
yarn dev:client     # Cổng Client API cho Buyer      (Port 3000)
yarn dev:admin      # Cổng Admin API vận hành sàn    (Port 3001)
yarn dev:seller     # Cổng Seller API cho Merchant   (Port 3002)
yarn dev:worker     # Tiến trình chạy ngầm           (RabbitMQ Consumer & Cron)

# Quản lý hạ tầng Docker & Drizzle Migration
yarn docker:up
yarn docker:ps
yarn docker:down
yarn db:generate
yarn db:migrate
NODE_ENV=test yarn db:migrate

# Kiểm tra kiểu dữ liệu, chuẩn mã nguồn & kiểm thử
yarn typecheck
yarn lint
yarn format
yarn test           # Pure Unit Tests (test/unit/**/*.spec.ts)
yarn test:e2e       # Behavioral E2E & Concurrency Tests (test/e2e/**/*.e2e-spec.ts)
yarn verify         # Cổng kiểm chứng bắt buộc: typecheck && lint && test && test:e2e

# Biên dịch SWC ra dist/ cho môi trường Production
yarn nest build client-api
yarn nest build seller-api
yarn nest build admin-api
yarn nest build worker
```

---

## 5. Tài liệu kiến trúc & Quy chuẩn dự án

- **Bối cảnh sản phẩm & Quy mô chịu tải:** `docs/PRODUCT_CONTEXT.md`
- **Kiến trúc kỹ thuật tổng thể:** `docs/ARCHITECTURE.md`
- **Từ điển nghiệp vụ & Biên bản quyết định kiến trúc:** `GLOSSARY.md` và `docs/adr/`
- **Quy tắc bắt buộc khi phát triển & kiểm thử:** `AGENTS.md`, `test/AGENTS.md`, `apps/worker/AGENTS.md`
