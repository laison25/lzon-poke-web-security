# Trình diễn bảo mật

Đăng nhập quản trị viên rồi mở **Kiểm chứng bảo mật → Chạy 10 bài kiểm chứng**. Mỗi dòng ghi dữ liệu đầu vào, quan sát, thời điểm, thời lượng và PASS/FAIL. **Tải bằng chứng JSON** xuất đúng kết quả lần chạy. Bộ kiểm chứng có một cơ sở SQLite bộ nhớ và một máy chủ chỉ bind vào loopback, đóng cả hai sau khi hoàn tất. Bản chạy công khai chỉ ghi một sự kiện tổng hợp vào nhật ký quản trị.

| Bài kiểm chứng | Dữ liệu và quan sát cần chỉ ra |
|---|---|
| SQL Injection | Tìm tên studio có dấu nháy hợp lệ. Kết quả giữ đúng tập sản phẩm được chuẩn bị trên fixture. Truy vấn truyền giá trị bằng tham số. |
| XSS | Đưa văn bản có dấu góc và dấu `&` vào hàm render dùng chung. DOM giữ nguyên văn bản và không tạo phần tử con. |
| CSRF | Cập nhật tên mẫu với mã bị thiếu, Origin khác và Origin đúng kèm mã. Quan sát HTTP 403, 403, 200. |
| Brute Force | Kiểm tra ngưỡng và thời hạn bằng chính bộ đếm đăng nhập với đồng hồ kiểm thử. Bộ test hồi quy riêng xác nhận HTTP 429 trong fixture kín. |
| Password Hashing | Tạo hai tài khoản mẫu với cùng mật khẩu ngẫu nhiên. So salt và xác thực kết quả scrypt. |
| RBAC | Khách và thành viên gọi API quản trị. Quan sát 401 và 403. |
| Session Security | Phiên mẫu đang hợp lệ trả 200. Đăng xuất xong, phiên đó trả 401. |
| Cookie Security | Fixture chạy với Origin HTTPS. Đọc cờ `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, tiền tố `__Host-`, HSTS và CSP từ phản hồi. |
| IDOR | Tạo đơn mẫu của A. A đọc đơn được, B nhận 404. |
| Input Validation | Giỏ hàng số lượng 0 trả 400. Giỏ số lượng hợp lệ trả 200. |

Đây là các bài kiểm chứng cơ chế phòng vệ. Kiểm tra SQL và XSS dùng dữ liệu văn bản lành tính. Chúng không đo độ phủ của mọi điểm nhập liệu hay chạy payload khai thác. Bài Cookie Security kiểm tra cờ ứng dụng trả về với cấu hình HTTPS tại lớp proxy. Việc kiểm tra TLS công khai là bước riêng.

```powershell
npm.cmd ci
npm.cmd test
node check-security.mjs
```

## Xác nhận bản đã redeploy

```powershell
curl.exe --fail --show-error --include https://lzon-poke-web-security.onrender.com/healthz
```

Kiểm tra `database` là `postgres`, `revision` đúng commit, HTTP 200 và các header `Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`. `curl` mặc định xác minh chứng chỉ TLS. Đăng nhập bằng tài khoản quản trị của database triển khai trong trình duyệt và kiểm tra tên cùng thuộc tính cookie ở DevTools. Che giá trị cookie trong ảnh báo cáo. Thao tác kiểm chứng qua trang admin chỉ tạo dữ liệu mẫu trong bộ nhớ. [TLS của Render](https://render.com/docs/tls)
