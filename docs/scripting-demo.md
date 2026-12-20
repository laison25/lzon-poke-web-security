# Phát triển kịch bản mở rộng chức năng và hỗ trợ khách hàng cho website bán mô hình Lzon Poke

**Môn Ngôn ngữ kịch bản** dùng JavaScript ở cả trình duyệt và Node.js. Thành viên có lịch sử riêng và được tự động bật tư vấn Gemini khi máy chủ đã cấu hình khóa API. Khách chưa đăng nhập dùng kịch bản nội bộ.

## Trình diễn các chức năng mở rộng

1. Xem một mô hình rồi mở **Gợi ý cho bạn** bên dưới hoặc về trang chủ. Giải thích trọng số cho danh mục, studio, khoảng giá và hành vi trong [insights.js](../public/insights.js).
2. Đăng nhập, hỏi giá, tải lại trang rồi mở chat. Thẻ sản phẩm truy vấn lại giá và kho. Dùng tài khoản thử để trình diễn xóa lịch sử. Xem [customer.mjs](../customer.mjs).
3. Khi máy chủ có khóa, mở chat sau khi đăng nhập, kiểm tra dòng **Tư vấn Gemini · Đang bật** rồi hỏi “Mình cần quà màu hồng để bàn, mẫu nào hợp?”. Phân biệt nhãn Gemini dưới câu trả lời với lời đáp dự phòng. Xem [gemini.mjs](../gemini.mjs).
4. Dùng tài khoản quản trị vào **/shop-admin → Sắp hết hàng**. Trên bản cục bộ, thử chỉnh tồn kho từ 4 lên 5 để thấy mẫu biến mất khỏi cảnh báo.
5. Chuyển một đơn COD thử trên máy qua xác nhận, đang giao, hoàn tất. Vào **Doanh thu**, chọn tháng đặt đơn, đối chiếu biểu đồ và tổng trong tệp Excel, PDF. Chuyển sang **Theo tháng** để đối chiếu cả năm. Xem [reports.mjs](../reports.mjs).

## Kịch bản trình diễn trong 3 phút

1. Mở [Lzon Poke](https://lzon-poke-node-shop.onrender.com/), chọn **Hỏi Lzon Poke** ở góc dưới bên phải. Trên điện thoại bấm biểu tượng hội thoại. Mở DevTools → Network → Fetch/XHR để xem các yêu cầu.
2. Nhập **Pikachu còn hàng không?**, sau đó thử **PINK-007**. Đối chiếu thẻ kết quả với trang chi tiết. Nếu shop đổi giá hoặc tồn kho, hãy hỏi lại để lấy dữ liệu hiện tại.
3. Thử **Mini Figure từ 1 đến 2 triệu** và **duoi 2 trieu**. Trợ lý hiển thị tối đa ba thẻ. Khi có thêm mẫu, bấm **Xem tất cả mẫu phù hợp** để mở bộ lọc tương ứng. Tìm **robot pikachu** trên thanh tìm kiếm để minh họa tìm kiếm không phụ thuộc thứ tự từ.
4. Chọn **Thanh toán**, **Mã giảm giá**, **Giao hàng**. Phần trả lời phân biệt COD với thanh toán mô phỏng. Shop xác nhận phí và lịch giao qua Messenger. Đặt câu hỏi ngoài phạm vi để minh họa cách chuyển sang hỗ trợ trực tiếp.
5. Chọn **Đơn của tôi** khi chưa đăng nhập. Đăng nhập bằng tài khoản thử rồi mở chat và hỏi lại. Nếu đã có đơn, nhập **Đơn #12** với số thay bằng mã đơn của bạn. Bot chỉ hiện mã, trạng thái, tổng tiền và liên kết đến trang chi tiết. Mã không thuộc tài khoản này và mã không tồn tại nhận cùng một kết quả.

## Thử thay đổi giỏ và tạo đơn trên máy

Chạy `node server.mjs` bằng Node.js 24.15+ trong môi trường phát triển không đặt `DATABASE_URL`, dùng SQLite riêng cho demo. Mở [trang cục bộ](http://127.0.0.1:3000/) và đăng ký tài khoản thử. Tránh tạo đơn thử trên cửa hàng công khai vì đặt hàng làm giảm tồn kho.

- Với dữ liệu mẫu ban đầu, thêm 3 Pikachu Cherry Robot, áp mã **FIGURE500** rồi giảm xuống 1. Đơn dưới 5 triệu nên giỏ bỏ mã, báo lý do và tính lại tổng. Trình duyệt bỏ qua phản hồi báo giá đã cũ khi số lượng thay đổi liên tiếp.
- Mở bước đặt hàng ở tab A. Thêm mẫu khác ở tab B cùng trình duyệt. Quay lại tab A để xem thông báo và nút đặt hàng bị khóa. Kiểm tra lại giỏ trước khi đặt. Nếu giá thay đổi làm tổng tiền lệch so với báo giá, API trả HTTP 409.
- Đặt một đơn COD thử, hỏi **Đơn của tôi** và hỏi lại số lượng còn trong kho. So sánh với kết quả trước khi mua.

## Mã nguồn và luồng dữ liệu

| Tệp | Nội dung trình bày |
| --- | --- |
| [public/support.js](../public/support.js) | Xử lý sự kiện, chặn gửi trùng trong lúc chờ, hiển thị văn bản và thẻ sản phẩm bằng DOM. |
| [support.mjs](../support.mjs) | Chuẩn hóa tiếng Việt, nhận dạng chủ đề, tách tên và mức giá, trả lời theo quy tắc. Mỗi câu được xử lý độc lập. |
| [shop.mjs](../shop.mjs) | `POST /api/shop/support` cho khách và `POST /api/me/support` cho thành viên nhận JSON `{"message":"Pikachu còn hàng không?"}` tối đa 240 ký tự. Tìm trong các sản phẩm đang hiển thị bằng cùng hàm với danh mục. |
| [server.mjs](../server.mjs) | Kiểm tra Origin và phiên. Khi hỏi về đơn, API chat công khai chỉ trả hành động và mã được nhập. Giao diện gọi riêng `GET /api/shop/orders?id=12` có xác thực và lọc theo chủ đơn. |
| [public/shop.js](../public/shop.js) | Gọi API bằng Fetch, cập nhật giỏ qua sự kiện storage, gửi tổng dự kiến và mã yêu cầu khi đặt hàng. Máy chủ tự tính lại giá. |

Chạy `node --test` trong thư mục dự án để kiểm tra bằng HTTP và SQLite trong bộ nhớ. Các tình huống nằm trong [test/app.test.mjs](../test/app.test.mjs).
