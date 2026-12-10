# Hướng dẫn trình diễn 10 cơ chế bảo mật cho giảng viên

Tài liệu này dùng để bảo vệ đồ án trực tiếp trên bản triển khai công khai **[https://lzon-poke-web-security.onrender.com](https://lzon-poke-web-security.onrender.com)** (hoặc máy cục bộ khi chạy thử).

## 1. Trình diễn nhanh qua Trang Quản lý & Kiểm thử bảo mật (Admin)

1. Đăng nhập tài khoản **Quản trị viên** tại `/account`.
2. Chọn mục **Quản lý & Kiểm thử bảo mật** trên thanh điều hướng bên trái (hoặc từ `/shop-admin` nhấn **Kiểm thử bảo mật**).
3. Cho giảng viên xem phần **Chỉ số bảo mật trực tiếp** và **Cấu hình máy chủ & Security Headers**:
   - Cơ sở dữ liệu thực tế: **PostgreSQL** (kèm tổng số tài khoản, sản phẩm, đơn hàng thực).
   - Trạng thái **HTTPS + Secure Cookie** (`__Host-vilock`), `Origin` công khai và danh sách Security Headers đang bật (`CSP`, `HSTS`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `COOP`, `CORP`, `Cache-Control`).
   - Số phiên đang hoạt động, số lượt đăng nhập thất bại (`login_failed`), số tài khoản đang khóa và tổng sự kiện trong bảng `audit`.
4. Nhấn **Chạy 10 bài kiểm thử**:
   - Hệ thống tự khởi tạo một máy chủ HTTP nội bộ (`127.0.0.1:0`) cùng cơ sở dữ liệu `SQLite :memory:` hoàn toàn cô lập, gửi các yêu cầu tấn công/kiểm chứng thực và thu thập phản hồi thực tế.
   - Không làm thay đổi bất kỳ tài khoản, sản phẩm hay đơn hàng nào trên PostgreSQL thật (chỉ ghi đúng 1 dòng nhật ký `security_checks` trong bảng `audit`).
   - Toàn bộ kết quả **PASS/FAIL** được tính trực tiếp từ phản hồi thật, hoàn toàn không hardcode.
5. Nhấn **Tải bằng chứng JSON** để xuất báo cáo kiểm thử kèm dấu thời gian ISO-8601 và thời lượng (ms) từng bài.

---

## 2. Chi tiết 10 bài kiểm thử bảo mật & cách trình diễn trực tiếp

| # | Cơ chế bảo mật | Vị trí cài đặt trong source code | Dữ liệu thử & Bằng chứng PASS trong bộ kiểm thử | Cách trình diễn trực tiếp thêm cho giảng viên |
| --- | --- | --- | --- | --- |
| **1** | **SQL Injection** | `db.mjs`, `shop.mjs`, `server.mjs` (toàn bộ truy vấn dùng tham số `?` / `$1`, `sort` đối chiếu whitelist `Object.hasOwn`) | Tìm `q = "' OR '1'='1"` → HTTP 200 với **0 sản phẩm**; đăng nhập email `"' OR '1'='1' --"` → HTTP **401** không cấp cookie; tìm `q = "O'Reilly"` → HTTP 200 khớp đúng 1 sản phẩm. | Gõ `' OR '1'='1` vào ô tìm kiếm trên trang chủ `/` → không trả toàn bộ danh mục và không gây lỗi SQL. |
| **2** | **Cross-Site Scripting (XSS)** | `public/dom-text.js` (`setText` dùng `textContent`), `public/app.js`, `public/shop.js`, `server.mjs` (`CSP: script-src 'self'`) | Lưu payload `<img src=x onerror=alert(1)> & <script>alert(1)</script>` qua `PATCH /api/me`, đọc lại qua `GET /api/me`, render vào DOM thật (`linkedom`) bằng `setText()` → **0 phần tử con**, HTML đã escape, CSP không có `unsafe-inline`. | Đổi tên hồ sơ thành `<img src=x onerror=alert(1)>` tại `/account` → tên hiển thị dưới dạng văn bản thuần, không bật hộp thoại `alert`. |
| **3** | **Cross-Site Request Forgery (CSRF)** | `server.mjs` (kiểm tra `Origin === expectedUrl.origin`, xác thực `X-CSRF-Token` bằng `timingSafeEqual`, cookie `SameSite=Lax`, yêu cầu `Content-Type: application/json`) | Gửi `PATCH /api/me`: thiếu token → **403**; token của phiên khác → **403**; `Origin: https://evil.example.test` → **403**; đủ Origin + token đúng → **200**. | Mở DevTools → Network, sửa/xóa header `X-CSRF-Token` khi gửi lại yêu cầu `PATCH /api/me` → server từ chối **403**. |
| **4** | **Brute Force** | `rate-limit.mjs`, `server.mjs` (`login-account` giới hạn 10 lần/15 phút theo email, `login-transport` theo kết nối, ghi `login_failed` vào `audit`) | Gửi 10 lượt `POST /api/login` sai mật khẩu → 10x HTTP **401**; lượt thứ 11 dùng **mật khẩu đúng** → bị chặn HTTP **429** không cấp cookie; ghi đủ 10 dòng `login_failed` trong `audit`; xác minh mở lại sau cửa sổ 15 phút. | Thử đăng nhập sai mật khẩu 10 lần liên tiếp cho một tài khoản thử nghiệm → lần 11 nhận thông báo quá nhiều yêu cầu (**429**) và xem 10 sự kiện `Đăng nhập thất bại` tại **Nhật ký hoạt động**. |
| **5** | **Password Hashing** | `store.mjs` (`scrypt` với `N=32768, r=8, p=3`, salt ngẫu nhiên 16 byte, key 64 byte, so sánh hằng thời gian `timingSafeEqual` kể cả khi không tìm thấy user) | 2 tài khoản cùng mật khẩu tạo ra 2 salt và 2 hash khác nhau đúng định dạng `32-hex:128-hex`; không lưu bản rõ; `verifyPassword` đúng/sai trả `true`/`false`; `GET /api/me` không trả trường `password_hash`. | Mở DevTools → Network → xem phản hồi `GET /api/me` và `GET /api/admin/users`: hoàn toàn không chứa cột `password_hash`. |
| **6** | **Role-Based Access Control (RBAC)** | `server.mjs` (kiểm tra `session.user.role === 'admin'` cho toàn bộ `/api/admin/*`, re-check bên trong DB transaction, `/api/register` luôn gán `'member'`, admin không thể tự khóa/tự hạ quyền) | Đăng ký gửi `"role":"admin"` bị ép thành `"member"`; khách gọi `/api/admin/users` → **401**; thành viên gọi `/api/admin/users`, `/api/admin/shop`, `/api/admin/audit`, `/api/admin/security-status` → **403**; admin → **200**. | Đăng nhập tài khoản thành viên thường, mở trực tiếp `/shop-admin` hoặc gọi `/api/admin/users` → bị chặn **403**. |
| **7** | **Session Security** | `server.mjs`, `store.mjs` (token 256-bit ngẫu nhiên, DB lưu SHA-256 `digest(token)`, hết hạn 8 giờ, xoay vòng phiên khi đăng nhập đè, thu hồi toàn bộ phiên khi đổi mật khẩu / khóa tài khoản / đổi vai trò) | Token gốc không tồn tại trong bảng `sessions` (chỉ có SHA-256); đăng nhập đè tự xóa phiên cũ; `POST /api/logout` trả `Max-Age=0` và xóa bản ghi DB; dùng lại cookie cũ trả **401**. | Đăng nhập cùng tài khoản trên 2 trình duyệt (hoặc 1 ẩn danh). Tại trình duyệt 1 mở **Phiên đăng nhập** → **Kết thúc phiên** trình duyệt 2 → tải lại trình duyệt 2 bị đẩy ra màn hình đăng nhập. |
| **8** | **Cookie Security** | `server.mjs` (`__Host-vilock`, `Path=/`, `HttpOnly`, `SameSite=Lax`, `Secure`, không đặt `Domain`; bộ Security Headers đầy đủ kèm `HSTS`) | Trên cấu hình HTTPS: cookie có tiền tố `__Host-`, đủ 4 cờ `Path=/, HttpOnly, SameSite=Lax, Secure`, không có `Domain`; đủ các header `HSTS`, `CSP`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `COOP`, `CORP`, `Cache-Control: no-store`. | Mở DevTools → Application → Cookies trên `https://lzon-poke-web-security.onrender.com`: thấy cookie `__Host-vilock` có tích `HttpOnly`, `Secure`, `SameSite=Lax`; gõ `document.cookie` ở Console trả chuỗi rỗng. |
| **9** | **Insecure Direct Object References (IDOR)** | `shop.mjs`, `server.mjs` (mọi truy vấn đơn hàng lọc `WHERE id = ? AND user_id = ?`, thanh toán kiểm tra `order.user_id === user.id`, thu hồi phiên chỉ tìm trong `activeSessions(user.id)`) | Tài khoản A tạo đơn `QR_CODE`: A đọc đơn → **200**; B đọc đơn A → **404**; B gọi `POST /api/shop/payment` đơn A → **404**; B gọi `DELETE /api/me/sessions` phiên A → **404**. | Tài khoản A đặt đơn `#X`, sao chép URL `/order?id=X` mở trên trình duyệt đã đăng nhập tài khoản B → nhận lỗi không tìm thấy đơn (**404**). |
| **10** | **Input Validation** | `server.mjs`, `shop.mjs`, `store.mjs` (ép `Content-Type: application/json`, giới hạn body 32 KB, kiểm tra kiểu số nguyên/miền giá trị, độ dài mật khẩu 15–128 ký tự, tính giá trên máy chủ) | `quantity: 0` và `-2` → **400**; `min > max` → **400**; mật khẩu ngắn `'123456'` → **400**; `Content-Type: text/plain` → **415**; gửi giả `price: 1` vẫn tính đúng giá thật từ DB. | Thử đăng ký mật khẩu < 15 ký tự hoặc lọc `Giá từ > Giá đến` trên trang chủ → API trả **400** kèm thông báo rõ ràng. |

---

## 3. Kiểm tra dòng lệnh (Local & Bản triển khai HTTPS trên Render)

### Chạy kiểm thử tự động trên máy cục bộ

```powershell
npm.cmd test
node check-security.mjs
```

### Xác minh HTTPS, Chứng chỉ TLS, PostgreSQL và Security Headers trên Render

```powershell
curl.exe --fail --show-error --include https://lzon-poke-web-security.onrender.com/healthz
```

Kết quả mong đợi:
- Trạng thái: `HTTP/1.1 200 OK` (qua HTTPS với chứng chỉ TLS hợp lệ do Render quản lý).
- Nội dung JSON: `{"ok":true,"database":"postgres","revision":"<git-commit-sha>"}`.
- Đầy đủ HTTP Security Headers:
  - `strict-transport-security: max-age=31536000; includeSubDomains`
  - `content-security-policy: default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`
  - `x-content-type-options: nosniff`
  - `x-frame-options: DENY`
  - `referrer-policy: no-referrer`
  - `permissions-policy: camera=(), microphone=(), geolocation=()`
  - `cross-origin-opener-policy: same-origin`
  - `cross-origin-resource-policy: same-origin`
  - `cache-control: no-store`

> **Lưu ý khi chụp ảnh bằng chứng báo cáo:** Khi chụp tab Cookies hoặc Network trong DevTools, luôn che phần giá trị (Value) của cookie `__Host-vilock` và header `X-CSRF-Token`.
