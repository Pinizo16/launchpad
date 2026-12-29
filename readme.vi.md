# Launchpad

[English](README.md)

## Đây là gì
Bảng điều khiển trang chủ cá nhân cho nhiều người dùng: lối tắt, nhóm thẻ, tệp Google Drive, trò chuyện AI, tin tức, máy tính, đồng hồ và lịch kế hoạch trong một ứng dụng web.

## Cách hoạt động
Bạn đăng nhập bằng Google. Giao diện trên trình duyệt giao tiếp với máy chủ Rust, máy chủ này lưu dữ liệu trong PostgreSQL, kết nối Google Drive và chuyển cuộc trò chuyện đến các nhà cung cấp AI mà bạn thiết lập.

## Ngôn ngữ
- Ứng dụng: JavaScript, HTML, CSS (không dùng framework)
- Máy chủ: Rust (axum, sqlx)
- Cơ sở dữ liệu: SQL (PostgreSQL)
- Trang web: Astro
- Giao diện: tiếng Anh và tiếng Tây Ban Nha
