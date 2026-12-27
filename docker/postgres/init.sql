-- Tự động tạo thêm database riêng cho môi trường Test (Jest / E2E) ngay lần đầu khởi tạo container.
-- Nhờ đó khi chạy test xóa dữ liệu thử nghiệm sẽ không bao giờ ảnh hưởng tới `trendify_dev`.
CREATE DATABASE trendify_test;
