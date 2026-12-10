# Thiết lập các tính năng bảo mật trên nền tảng website bán mô hình

Đồ án môn **Phát triển web an toàn**. Lzon Poke dùng frontend HTML, CSS và JavaScript, backend/API Node.js 24 và database PostgreSQL khi triển khai. Bản cục bộ dùng SQLite nếu chưa cấu hình PostgreSQL.

## Chạy trên Windows

Mở PowerShell trong thư mục repo vừa clone. Dùng Node.js 24.15 trở lên trong dòng 24.x.

```powershell
node --version
npm.cmd ci
node server.mjs
```

Giữ cửa sổ này mở và truy cập [http://127.0.0.1:3000](http://127.0.0.1:3000). Tệp SQLite được tạo tại `data/vilock.sqlite` trong lần chạy đầu tiên.

Máy chủ Node.js phục vụ giao diện tại `public/`. Chạy `node server.mjs` để dùng bản đồ án.

Đăng ký trên trang web để tạo tài khoản thành viên. Lệnh `node seed-demo.mjs` tạo 10 tài khoản mẫu và lưu thông tin đăng nhập vào `data/tai-khoan-thanh-vien.txt` trên máy. Thư mục `data/` được Git bỏ qua. Lệnh chỉ dành cho SQLite cục bộ.

Để có tài khoản quản trị, mở một cửa sổ **PowerShell 7** khác tại cùng thư mục và chạy lệnh sau. Nhập mật khẩu do bạn chọn khi được hỏi, với độ dài 15–128 ký tự.

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Read-Host -Prompt 'Mật khẩu quản trị' -MaskInput | node create-admin.mjs admin@example.test 'Quản trị viên'
```

Đăng nhập với `admin@example.test` và mật khẩu vừa nhập. Dùng một email riêng cho tài khoản thành viên khi trình diễn. Nếu cổng 3000 đã được sử dụng, đặt `$env:PORT = '3100'` trong PowerShell trước khi chạy máy chủ rồi mở `http://127.0.0.1:3100`.

## Chức năng

| Vai trò | Chức năng |
| --- | --- |
| Khách | Duyệt, tìm và lọc mô hình, xem chi tiết, thêm giỏ hàng, áp mã giảm giá, đăng ký và đăng nhập |
| Thành viên | Lưu sản phẩm yêu thích, đặt và theo dõi đơn của mình, chọn COD hoặc thanh toán mô phỏng, quản lý hồ sơ, mật khẩu và các phiên đăng nhập |
| Quản trị viên | Quản lý sản phẩm, tồn kho và đơn hàng tại `/shop-admin`, xuất CSV, phân quyền, xem nhật ký và chạy kiểm chứng bảo mật tại `/account` |

## Kiến trúc

Giao diện gọi API JSON cùng nguồn. `server.mjs` định tuyến, kiểm tra phiên và phân quyền. `db.mjs` điều phối SQLite hoặc PostgreSQL. `store.mjs` quản lý băm mật khẩu và schema tài khoản SQLite. `shop.mjs` xử lý sản phẩm, giỏ hàng, đơn hàng và tồn kho. `create-admin.mjs` tạo tài khoản quản trị từ dòng lệnh. [ERD và hướng dẫn chuyển dữ liệu](docs/database.md)

Danh mục khởi tạo gồm 18 mô hình lấy từ bản SQL của shop PHP, cùng ảnh sản phẩm được sao chép sang `public/shop-images`. Bản clone mới tạo cơ sở dữ liệu riêng và cần tạo tài khoản quản trị theo hướng dẫn trên. Bản Node.js không nhập dữ liệu khách hàng và đơn hàng từ MySQL. Thanh toán trực tuyến chạy ở chế độ mô phỏng. Các tích hợp Google/Facebook, trợ lý AI và tải ảnh lên từ trang quản trị chưa được chuyển, biểu mẫu sản phẩm cho phép chọn ảnh có sẵn.

| Bảng | Nội dung |
| --- | --- |
| `users` | Tên, email duy nhất, băm mật khẩu, vai trò, trạng thái và thời điểm tạo |
| `sessions` | Băm mã phiên, người dùng, mã CSRF, thời điểm hết hạn và tên trình duyệt |
| `audit` | Loại sự kiện, người thực hiện, tài khoản liên quan và thời điểm ghi |
| `products` | Danh mục, giá, tồn kho và trạng thái hiển thị |
| `shop_orders`, `shop_order_items` | Chủ đơn, giao nhận, thanh toán, trạng thái, giá và số lượng tại thời điểm mua |
| `wishlist` | Sản phẩm được từng tài khoản lưu yêu thích |

## Cơ chế bảo vệ

- **Mật khẩu** được băm bằng scrypt với salt ngẫu nhiên riêng. Tham số là `N=2^15`, `r=8`, `p=3` theo một cấu hình OWASP công bố. [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- **Phiên** có mã ngẫu nhiên 256 bit và hết hạn sau 8 giờ. Cookie dùng `HttpOnly` và `SameSite=Lax`. Khi ứng dụng chạy sau proxy HTTPS với `APP_ORIGIN` tương ứng, cookie dùng thêm `Secure` và tiền tố `__Host-`. Đổi mật khẩu, đổi vai trò hoặc đổi trạng thái sẽ thu hồi các phiên của tài khoản liên quan. [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- **Kiểm soát truy cập** nằm ở API. Mọi yêu cầu thay đổi dữ liệu đều kiểm tra `Origin`. Các thao tác cần đăng nhập còn kiểm tra mã CSRF theo phiên. Quản trị viên không thể tự khóa hoặc tự hạ quyền qua giao diện quản trị.
- **Giới hạn thử mật khẩu** bằng ngưỡng 10 lượt thất bại theo tài khoản trong 15 phút và ngưỡng phụ theo địa chỉ kết nối trực tiếp. Đăng ký và đổi mật khẩu có giới hạn riêng. Bộ đếm nằm trong bộ nhớ tiến trình, nên được đặt lại khi tiến trình khởi động lại.
- **Bảo vệ dữ liệu đầu vào** bằng kiểm tra kiểu và độ dài, truy vấn có tham số, chèn nội dung người dùng qua `textContent` và đặt Content Security Policy.
- **Bảo vệ giao dịch** bằng kiểm tra chủ đơn, tính lại giá và ưu đãi trên máy chủ và trừ tồn kho trong cùng giao dịch cơ sở dữ liệu. Gửi lặp cùng mã yêu cầu trả lại đơn đã tạo. Khi quản trị viên hủy đơn, tồn kho được hoàn một lần.

## Kiểm thử và trình diễn

```powershell
node --test
node check-security.mjs
```

Các bài kiểm thử tạo SQLite trong bộ nhớ và gọi máy chủ thật trên một cổng tạm. Quản trị viên có thể mở **Kiểm chứng bảo mật** để chạy lại và tải bằng chứng JSON. [Kịch bản demo và giới hạn của từng kiểm tra](docs/security-demo.md)

1. **Tự bảo vệ tài khoản.** Đăng nhập cùng một tài khoản thành viên trên hai hồ sơ trình duyệt. Ở trang **Phiên đăng nhập**, kết thúc phiên còn lại. Tải lại trang ở trình duyệt thứ hai để thấy yêu cầu đăng nhập lại. Kiểm tra sự kiện trong **Lịch sử bảo mật**.
2. **Quản trị và phân quyền.** Đăng nhập bằng tài khoản quản trị trong một cửa sổ riêng và khóa tài khoản thành viên. Tải lại trang thành viên để thấy phiên bị thu hồi. Mở khóa tài khoản và kiểm tra hai thao tác trong **Nhật ký hoạt động** của quản trị viên.
3. **Đặt hàng an toàn.** Là khách mua, chọn sản phẩm, áp mã `LZON10` và tạo đơn. Mở cùng đường dẫn đơn hàng ở hồ sơ trình duyệt của khách hàng khác để xác nhận họ không truy cập được. Tại **Quản lý cửa hàng**, kiểm tra tồn kho sau khi tạo và hủy đơn.

## Triển khai lại trên Render

1. Dùng Web Service Node.js hiện có. Tạo PostgreSQL lưu trữ bên ngoài máy chủ web, rồi đặt `DATABASE_URL` trong **Environment** của Render. Dùng URL kết nối có TLS xác minh chứng chỉ khi kết nối ra Internet. Không lưu URL, mật khẩu, file `.env` hoặc file SQLite trong Git. Render Postgres Free hết hạn sau 30 ngày. Muốn lưu lâu dài có thể dùng PostgreSQL bên ngoài như Neon Free sau khi đã nhận quyền sở hữu, hoặc Render Postgres trả phí. [Giới hạn Render Free](https://render.com/docs/free)
2. Cấu hình **Build Command** là `npm ci`, **Start Command** là `node server.mjs`, **Health Check Path** là `/healthz` và Node.js dòng 24 (từ `24.15.0`). Server bind `0.0.0.0` và dùng `PORT` do Render cấp. Đặt `APP_ORIGIN` bằng địa chỉ HTTPS công khai, không có đường dẫn. Nếu thiếu biến này, ứng dụng dùng `RENDER_EXTERNAL_URL`. [Biến môi trường Render](https://render.com/docs/environment-variables)
3. Nếu cần dữ liệu SQLite cũ, nhập vào một database trống trước khi cho ứng dụng kết nối. Để tạo quản trị viên trên PostgreSQL, chạy `create-admin.mjs` với `DATABASE_URL` của database triển khai được đặt riêng trong môi trường terminal. Dùng mật khẩu mới do bạn chọn. Khi mở app lần đầu trên database trống, danh mục 18 mô hình được tạo tự động.
4. Chọn nhánh chứa bản nâng cấp trong Settings của Web Service. Chạy **Manual Deploy → Deploy latest commit** sau khi lưu cấu hình. Kiểm tra `/healthz` qua HTTPS để xác nhận PostgreSQL và revision đang chạy. Render kết thúc TLS tại proxy của nền tảng. [Triển khai trên Render](https://render.com/docs/deploys) · [TLS trên Render](https://render.com/docs/tls)

Đăng ký dùng email làm tên đăng nhập. Bản đồ án chưa có xác minh email hoặc đặt lại mật khẩu qua email.
