# Lzon Poke · Thiết lập các tính năng bảo mật trên nền tảng website bán mô hình đồ chơi

Đồ án môn **Phát triển web an toàn**. Website bán mô hình đồ chơi động hoàn chỉnh gồm **Frontend** (HTML/CSS/ES Modules), **Backend & REST API** (Node.js 24), **Cơ sở dữ liệu thực tế** (**PostgreSQL** khi triển khai trên Render, SQLite khi phát triển cục bộ), bảo mật đa lớp, HTTPS và trang **Quản lý & Kiểm thử bảo mật** cho quản trị viên.

- **Website triển khai công khai (HTTPS):** [https://lzon-poke-node-shop.onrender.com](https://lzon-poke-node-shop.onrender.com)
- **Tài liệu cơ sở dữ liệu & Sơ đồ ERD:** [docs/database.md](docs/database.md)
- **Hướng dẫn trình diễn 10 cơ chế bảo mật cho giảng viên:** [docs/security-demo.md](docs/security-demo.md)
- **Môn Ngôn ngữ kịch bản** · [Trình diễn trợ lý Lzon Poke, tìm kiếm và đồng bộ giỏ hàng](docs/scripting-demo.md)

---

## Bản nâng cấp cửa hàng

- **Quản lý cửa hàng → Tổng quan** hiển thị đơn mới, doanh thu, số tiền mô phỏng, sản phẩm bán chạy, số tài khoản dùng 2FA, sự kiện bảo mật và số lần đăng nhập trong 24 giờ. Khi có đơn mới, màn hình nhận thông báo trực tiếp qua Server-Sent Events. Ở tab khác của trang quản trị, bấm thông báo để xem đơn mà vẫn giữ được biểu mẫu đang nhập.
- **Sản phẩm → Thêm sản phẩm / Sửa → Tải ảnh mới** nhận JPG, PNG và WebP tĩnh, tối đa 5 MiB và 16 triệu điểm ảnh. Xem trước rồi lưu. Máy chủ kiểm tra dữ liệu và chuyển sang WebP. **Thư viện ảnh** cho phép xem ảnh đã tải lên và xóa ảnh chưa dùng. Nếu lưu sản phẩm thất bại sau khi tải ảnh, ảnh còn trong thư viện để chọn lại.
- **Tài khoản → Xác thực hai lớp** yêu cầu mật khẩu hiện tại. Quét mã QR bằng Google Authenticator và nhập mã 6 số trong vòng 10 phút. Khi xác nhận thành công, lưu 6 mã dự phòng ở nơi an toàn. Mỗi mã chỉ dùng một lần. Lúc đăng nhập lại, chờ mã mới nếu vừa dùng mã trên điện thoại. Có thể dùng mã dự phòng thay mã điện thoại để đăng nhập hoặc tắt 2FA.
- **Đăng nhập → Quên mật khẩu?** gửi liên kết dùng một lần, hết hạn sau 15 phút. Liên kết mới thay liên kết cũ. Đổi mật khẩu thành công sẽ đăng xuất các phiên cũ và giữ nguyên 2FA.

### Cấu hình khi triển khai trên Render

1. Giữ `DATABASE_URL` của Neon và tên miền HTTPS trong `APP_ORIGIN`. Đảm bảo đã sao lưu dữ liệu và đã thay mọi thông tin kết nối từng lộ trong ảnh chụp.
2. Đặt `TOTP_KEY` một lần trong Environment. Tạo giá trị bằng lệnh dưới đây trên máy cá nhân, lưu trong trình quản lý mật khẩu và giữ nguyên sau mỗi lần deploy. Không dùng khóa mẫu, không đưa khóa vào Git. Nếu mất khóa, các mã từ ứng dụng có thể không dùng được. Với SQLite cục bộ, ứng dụng tự tạo khóa trong `data/totp.key` khi chưa đặt biến.
3. Để gửi thư thật, đặt `RESEND_API_KEY` và `MAIL_FROM` (địa chỉ thuộc tên miền đã xác minh tại [Resend](https://resend.com/docs/api-reference/emails/send-email)). Chỉ đặt `ADMIN_RESET_EMAIL` nếu đó chính xác là email đăng nhập của quản trị viên và bạn kiểm soát hộp thư đó. Nếu bỏ trống, chỉ thành viên có thể đặt lại qua email. Tránh gửi đến địa chỉ mẫu.
4. Build bằng `npm ci` với các gói tùy chọn của sharp. Sau khi deploy, kiểm tra thư viện ảnh, đăng nhập bằng tài khoản thử và dùng hai trình duyệt để kiểm tra nhận đơn. Xem hướng dẫn chuyển dữ liệu trong [tài liệu database](docs/database.md).

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Chạy `npm test` cho toàn bộ dự án hoặc `node --test test/upgrade.test.mjs` cho 5 nhóm kiểm thử mới. Các bài này chạy trong SQLite riêng và dùng bộ nhận thư cục bộ. Bộ 10 bài kiểm thử trong trang quản trị vẫn độc lập.

## Chức năng hệ thống

| Vai trò | Chức năng |
| --- | --- |
| **Khách** | Duyệt, tìm kiếm tiếng Việt không dấu, lọc theo danh mục/khoảng giá/sắp xếp, xem chi tiết mô hình, thêm giỏ hàng, áp mã giảm giá (`LZON10`, `FREESHIP`, `FIGURE500`), đăng ký và đăng nhập |
| **Thành viên** | Lưu danh sách yêu thích, đặt hàng (COD hoặc thanh toán mô phỏng), theo dõi đơn hàng cá nhân, cập nhật hồ sơ, đổi mật khẩu, xem và thu hồi các phiên đăng nhập từ xa, xem lịch sử bảo mật cá nhân |
| **Quản trị viên** | Quản lý sản phẩm, tồn kho, xử lý trạng thái đơn hàng và xuất CSV tại `/shop-admin`; quản lý người dùng, phân quyền, khóa/mở khóa tài khoản, xem nhật ký hệ thống (`audit`), giám sát cấu hình bảo mật và chạy **10 bài kiểm thử bảo mật trực tiếp** tại `/account` |

---

## Kiến trúc & Cơ sở dữ liệu

- `server.mjs`: Máy chủ HTTP Node.js 24, bind `0.0.0.0` và đọc `process.env.PORT`, định tuyến API/tài nguyên tĩnh, thiết lập Security Headers, xác thực phiên, Origin/CSRF, RBAC và endpoint `/healthz`.
- `db.mjs` & `schema-postgres.sql`: Lớp truy cập cơ sở dữ liệu dùng chung cho **PostgreSQL** (`pg`, bắt buộc ở môi trường production/Render) và **SQLite** (`node:sqlite`, dùng cục bộ khi chưa đặt `DATABASE_URL`).
- `store.mjs`: Băm mật khẩu bằng `scrypt`, sinh token 256-bit, băm phiên SHA-256, kiểm tra dữ liệu đầu vào tài khoản và schema SQLite.
- `shop.mjs`: API sản phẩm, báo giá giỏ hàng, kiểm soát tồn kho giao dịch, đặt hàng idempotent, thanh toán mô phỏng, quản lý cửa hàng.
- `rate-limit.mjs`: Giới hạn tần suất đăng nhập, đăng ký và đổi mật khẩu chống brute force.
- `security-suite.mjs` & `check-security.mjs`: Bộ **10 bài kiểm thử bảo mật thực tế** chạy trong môi trường cô lập (`SQLite :memory:` + HTTP loopback nội bộ), không ảnh hưởng dữ liệu thật và không hardcode kết quả PASS.
- `create-admin.mjs`, `migrate-sqlite.mjs`, `seed-demo.mjs`: Công cụ tạo quản trị viên qua stdin, chuyển dữ liệu SQLite → PostgreSQL và tạo dữ liệu demo cục bộ.

Chi tiết 13 bảng, bao gồm `chat_turns`, `product_views` và sơ đồ ERD có tại [docs/database.md](docs/database.md).

## Hỗ trợ khách hàng và quản lý bán hàng

- Website gợi ý mô hình ở trang chi tiết và trang chủ theo lịch sử xem, đơn đã hoàn tất, danh mục, studio và giá. Khách vãng lai dùng bộ nhớ của tab. Thành viên dùng dữ liệu theo tài khoản.
- Trong **Hỏi Lzon Poke**, thành viên có thể xem lại 20 lượt gần nhất và chọn **Xóa lịch sử**. Các thẻ được cập nhật giá và tồn kho khi tải lại.
- Mở **/shop-admin → Sắp hết hàng** để lọc mẫu còn dưới 5 sản phẩm. Mở **Doanh thu** để chọn ngày trong tháng hoặc tháng trong năm, tải Excel và PDF. Báo cáo tính tổng sau giảm giá của đơn hoàn tất theo ngày đặt (UTC+7), ghi rõ phần mô phỏng.
- Để bật AI, đặt `GEMINI_API_KEY` trong Environment của Render, lưu và triển khai lại. Có thể đổi `GEMINI_MODEL` (mặc định `gemini-3.1-flash-lite`). Không lưu khóa trong Git. Trên máy có thể dùng `node --env-file=.env server.mjs` với APP_ORIGIN cục bộ. Xem [Google AI Studio](https://aistudio.google.com/apikey) và [API generateContent](https://ai.google.dev/api/generate-content).
- Khi máy chủ có khóa, chat tự bật **Tư vấn Gemini** cho thành viên đã đăng nhập. Câu hỏi tư vấn cùng thông tin công khai của tối đa 60 mẫu còn hàng được gửi tới Google. Không nhập thông tin riêng tư. Kịch bản nội bộ xử lý tra cứu đơn và chính sách. Giới hạn 12 yêu cầu AI mỗi tài khoản và 100 yêu cầu toàn máy chủ trong 15 phút. Khi quá giới hạn, lỗi hoặc quá 10 giây, dùng lại kịch bản.

---

## 10 cơ chế bảo mật đã triển khai & kiểm thử

1. **SQL Injection:** Toàn bộ truy vấn dùng tham số hóa (`?` / `$1`), cột sắp xếp kiểm tra whitelist `Object.hasOwn`.
2. **Cross-Site Scripting (XSS):** Toàn bộ văn bản động render qua `textContent` (`public/dom-text.js`), không dùng `innerHTML`, kết hợp `Content-Security-Policy` chặn inline script.
3. **Cross-Site Request Forgery (CSRF):** Kiểm tra chặt `Origin`, mã `X-CSRF-Token` theo phiên bằng `timingSafeEqual`, cookie `SameSite=Lax`, sử dụng JSON cho biểu mẫu và dữ liệu nhị phân cho API tải ảnh.
4. **Brute Force:** Giới hạn 10 lượt đăng nhập sai/15 phút theo từng email và ngưỡng phụ theo kết nối, trả HTTP `429`, ghi log `login_failed` vào bảng `audit`.
5. **Password Hashing:** Băm `scrypt` (`N=32768, r=8, p=3`) với salt ngẫu nhiên 16 byte riêng cho mỗi mật khẩu, so sánh hằng thời gian `timingSafeEqual`, không trả `password_hash` qua API.
6. **Role-Based Access Control (RBAC):** Kiểm tra quyền quản trị tại tầng API (`/api/admin/*`) và kiểm tra lại trong giao dịch DB; chặn tự gán `role: "admin"` khi đăng ký; cấm admin tự khóa hoặc tự hạ quyền.
7. **Session Security:** Token phiên 256-bit chỉ gửi qua cookie, DB lưu bản băm SHA-256; hết hạn 8 giờ; xoay vòng phiên khi đăng nhập lại; thu hồi toàn bộ phiên khi đổi mật khẩu, đổi vai trò hoặc khóa tài khoản.
8. **Cookie Security & Security Headers:** Trên HTTPS dùng tiền tố `__Host-vilock`, cờ `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/` (không đặt `Domain`), kèm `Strict-Transport-Security`, `CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `COOP`, `CORP`, `Cache-Control: no-store`.
9. **Insecure Direct Object References (IDOR):** Mọi truy vấn xem đơn hàng, xác nhận thanh toán và thu hồi phiên đều ràng buộc chặt `user_id` của chủ sở hữu hiện tại.
10. **Input Validation:** Kiểm tra kiểu, miền giá trị, độ dài, giới hạn JSON 32 KiB và ảnh 5 MiB, tính lại toàn bộ giá và mã giảm giá trên máy chủ (bỏ qua giá client gửi lên).

Xem kịch bản trình diễn chi tiết cho giảng viên tại [docs/security-demo.md](docs/security-demo.md).

---

## Chạy cục bộ trên Windows

Yêu cầu **Node.js 24.15 trở lên** (dòng `24.x`). Mở PowerShell trong thư mục dự án:

```powershell
node --version
npm.cmd ci
node server.mjs
```

Truy cập [http://127.0.0.1:3000](http://127.0.0.1:3000). Lần chạy đầu tự tạo `data/vilock.sqlite` và khởi tạo 18 mô hình mẫu. Nếu cổng 3000 đang bận, đặt `$env:PORT = '3100'` trước khi chạy `node server.mjs`.

### Tạo tài khoản quản trị viên cục bộ

Mở một cửa sổ **PowerShell 7** khác trong cùng thư mục (mật khẩu từ 15–128 ký tự, nhập qua stdin để không lưu vào lịch sử lệnh):

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Read-Host -Prompt 'Mật khẩu quản trị' -MaskInput | node create-admin.mjs admin@example.test 'Quản trị viên'
```

*(Tùy chọn cục bộ)* Tạo 10 tài khoản thành viên mẫu trên SQLite (thông tin lưu ở `data/tai-khoan-thanh-vien.txt`, đã được `.gitignore` loại trừ khỏi Git):

```powershell
node seed-demo.mjs
```

### Chạy toàn bộ bài kiểm thử

```powershell
npm.cmd test
node check-security.mjs
```

Quản trị viên cũng có thể mở `/account` → **Kiểm thử bảo mật** để xem trạng thái bảo mật thực tế, chạy lại toàn bộ 10 bài kiểm thử trong môi trường cô lập và nhấn **Tải bằng chứng JSON**.

---

## Hướng dẫn redeploy phiên bản mới lên Render (PostgreSQL lâu dài + HTTPS)

> **Nguyên tắc bảo mật:** Tuyệt đối **không** commit mật khẩu, `DATABASE_URL`, file `.env` hay file SQLite lên GitHub. Mọi thông tin kết nối chỉ khai báo trong mục **Environment** của Render (tham khảo mẫu biến tại [.env.example](.env.example)).

### Bước 1: Tạo cơ sở dữ liệu PostgreSQL lưu trữ lâu dài

- **Khuyến nghị (miễn phí lâu dài):** Tạo project PostgreSQL miễn phí trên **Neon** (sau khi xác nhận tài khoản) và sao chép chuỗi kết nối dạng `postgresql://USER:PASSWORD@HOST/DBNAME?sslmode=verify-full`.
- **Hoặc Render PostgreSQL:** Tạo PostgreSQL trên Render (lưu ý gói Free của Render Postgres hết hạn sau 30 ngày; gói trả phí lưu lâu dài). Nếu cùng region với Web Service có thể dùng **Internal Database URL**; nếu kết nối từ ngoài Internet phải dùng External URL kèm `?sslmode=verify-full` (hoặc `?sslmode=require`).

### Bước 2: Cấu hình Web Service trên Render

Mở Web Service `lzon-poke-node-shop` trên Render Dashboard → **Settings** và **Environment**:

1. **Runtime / Node Version:** Node.js 24 (`package.json` đã khai báo `"node": ">=24.15.0 <25"`).
2. **Build Command:** `npm ci`
3. **Start Command:** `node server.mjs` (server tự lắng nghe trên `0.0.0.0` và sử dụng `process.env.PORT`).
4. **Health Check Path:** `/healthz`
5. **Environment Variables:**
   - `DATABASE_URL`: chuỗi kết nối PostgreSQL đã tạo ở Bước 1.
   - `APP_ORIGIN`: `https://lzon-poke-node-shop.onrender.com` (không có dấu `/` ở cuối; nếu bỏ trống, ứng dụng tự dùng `RENDER_EXTERNAL_URL` của Render).

### Bước 3: Đẩy code mới lên GitHub và Redeploy

1. Đảm bảo `git status` không chứa file bí mật (`.env`, `data/`, `demo/tai-khoan-thanh-vien.txt`).
2. Push bản cập nhật lên nhánh `main` của repository `https://github.com/laison25/lzon-poke-web-security`.
3. Trên Render Dashboard, vào **Manual Deploy → Deploy latest commit** (hoặc chờ Auto-Deploy chạy xong). Khi khởi động lần đầu trên PostgreSQL trống, `schema-postgres.sql` và `extensions.sql` tạo đủ 13 bảng và ứng dụng tự nạp 18 sản phẩm mô hình.

### Bước 4: Tạo tài khoản quản trị viên trên PostgreSQL triển khai

Trên máy tính cá nhân (mở PowerShell 7 tại thư mục repo, đặt `DATABASE_URL` tạm thời trong phiên terminal — không lưu vào file):

```powershell
$env:DATABASE_URL = 'postgresql://USER:PASSWORD@HOST/DBNAME?sslmode=verify-full'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Read-Host -Prompt 'Mật khẩu quản trị production (15-128 ký tự)' -MaskInput | node create-admin.mjs admin@lzonpoke.vn 'Quản trị viên Lzon Poke'
Remove-Item Env:DATABASE_URL
```

*(Nếu muốn chuyển dữ liệu từ bản SQLite cũ sang PostgreSQL trống trước khi bật traffic, xem mục Chuyển dữ liệu trong [docs/database.md](docs/database.md)).*

### Bước 5: Xác nhận bản triển khai HTTPS công khai

```powershell
curl.exe --fail --show-error --include https://lzon-poke-node-shop.onrender.com/healthz
```

Kiểm tra:
1. HTTP `200 OK` qua HTTPS hợp lệ, JSON trả về `"ok": true, "database": "postgres"` và đúng `revision`.
2. Đầy đủ Security Headers (`Strict-Transport-Security`, `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`).
3. Đăng nhập tài khoản quản trị tại `https://lzon-poke-node-shop.onrender.com/account`, kiểm tra cookie `__Host-vilock` (`Secure`, `HttpOnly`, `SameSite=Lax`) trong DevTools, mở **Kiểm thử bảo mật** và nhấn **Chạy 10 bài kiểm thử** để xác nhận 10/10 `PASS`.
