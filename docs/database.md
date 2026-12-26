# Cơ sở dữ liệu Lzon Poke

Lzon Poke sử dụng cơ sở dữ liệu quan hệ thực tế cho toàn bộ tài khoản, phiên đăng nhập, sản phẩm mô hình, ảnh, đơn hàng, danh sách yêu thích và nhật ký bảo mật (`audit`):

- **Môi trường triển khai (Render / Production):** Sử dụng **PostgreSQL** qua thư viện `pg` khi biến môi trường `DATABASE_URL` được thiết lập (bắt buộc khi `RENDER=true` hoặc `NODE_ENV=production`). Cấu trúc nằm trong [schema-postgres.sql](../schema-postgres.sql) và [extensions.sql](../extensions.sql). Giỏ hàng lưu ở trình duyệt cho đến khi khách đặt đơn.
- **Môi trường phát triển cục bộ:** Sử dụng **SQLite** tích hợp sẵn trong Node.js 24 (`node:sqlite`, file `data/vilock.sqlite`, chế độ `WAL` và bật `FOREIGN KEY`) khi chưa cấu hình `DATABASE_URL`.
- **Lớp điều phối dùng chung:** [db.mjs](../db.mjs) cung cấp cùng một giao diện bất đồng bộ (`get`, `all`, `run`, `exec`, `transaction`, `close`) cho cả SQLite và PostgreSQL, đảm bảo toàn bộ API, kiểm soát quyền và giao dịch trừ/hoàn tồn kho vận hành nhất quán giữa hai hệ quản trị.

> **Lưu ý về lưu trữ lâu dài trên Render Free:** Ổ đĩa của Render Web Service gói Free là tạm thời (ephemeral) — file SQLite sẽ bị xóa mỗi khi redeploy hoặc khởi động lại container. Vì vậy, bản triển khai công khai bắt buộc dùng PostgreSQL bên ngoài (khuyến nghị **Neon PostgreSQL Free** để lưu trữ lâu dài, hoặc Render PostgreSQL trả phí; lưu ý Render Postgres gói Free sẽ hết hạn sau 30 ngày).

## Sơ đồ thực thể liên kết (ERD)

```mermaid
erDiagram
    USERS ||--o| AUTHENTICATORS : "enrolls"
    USERS ||--o{ RECOVERY_CODES : "owns"
    USERS ||--o| PASSWORD_RESETS : "requests"
    USERS o|--o{ PRODUCT_IMAGES : "uploads"
    PRODUCT_IMAGES ||..o{ PRODUCTS : "image key"
    AUTHENTICATORS {
        bigint user_id PK,FK
        text sealed
        integer enabled
        bigint expires_at
        bigint last_step
        text setup_session
    }
    RECOVERY_CODES {
        bigint user_id PK,FK
        text code_hash PK
    }
    PASSWORD_RESETS {
        text token_hash PK
        bigint user_id UK,FK
        bigint expires_at
    }
    PRODUCT_IMAGES {
        text image_key PK
        text mime
        bytea bytes
        bigint uploaded_by FK
        bigint created_at
    }
    USERS ||--o{ SESSIONS : "has active"
    USERS ||--o{ CHAT_TURNS : "asks"
    USERS ||--o{ PRODUCT_VIEWS : "views"
    PRODUCTS ||--o{ PRODUCT_VIEWS : "viewed"
    USERS ||--o{ SHOP_ORDERS : "places"
    USERS ||--o{ WISHLIST : "saves"
    PRODUCTS ||--o{ WISHLIST : "saved_in"
    SHOP_ORDERS ||--o{ SHOP_ORDER_ITEMS : "contains"
    PRODUCTS ||--o{ SHOP_ORDER_ITEMS : "ordered_as"

    USERS {
        bigint id PK
        text name
        text email UK
        text password_hash
        text role "member | admin"
        integer active "0 | 1"
        bigint created_at
    }

    CHAT_TURNS {
        bigint id PK
        bigint user_id FK
        text question
        text reply
        bigint created_at
    }
    PRODUCT_VIEWS {
        bigint user_id PK,FK
        bigint product_id PK,FK
        bigint viewed_at
    }
    SESSIONS {
        text id PK "SHA-256(session_token)"
        bigint user_id FK
        text csrf_token
        bigint expires_at
        text browser
    }

    AUDIT {
        bigint id PK
        text event
        text actor
        text target
        bigint created_at
    }

    PRODUCTS {
        bigint id PK
        text name
        text category
        text studio
        text description
        bigint price "CHECK > 0"
        bigint old_price "CHECK >= 0"
        integer stock "CHECK >= 0"
        integer rating
        integer reviews
        text sku UK
        text size_label
        text image
        integer featured "0 | 1"
        integer archived "0 | 1"
    }

    SHOP_ORDERS {
        bigint id PK
        bigint user_id FK
        text request_key "UNIQUE(user_id, request_key)"
        text customer_name
        text email
        text phone
        text address
        text note
        text method
        text status
        text payment
        bigint subtotal
        bigint discount
        bigint total
        text coupon
        bigint created_at
    }

    SHOP_ORDER_ITEMS {
        bigint order_id PK,FK
        bigint product_id PK,FK
        text name
        bigint price
        integer quantity
    }

    WISHLIST {
        bigint user_id PK,FK
        bigint product_id PK,FK
    }
```

## Mô tả chi tiết các bảng

| Bảng | Khóa & Chỉ mục | Mục đích và ràng buộc bảo mật |
| --- | --- | --- |
| `users` | `PK(id)`, `UNIQUE(email)` | Lưu tài khoản người dùng. `password_hash` lưu `salt(16B hex):scrypt(64B hex)` (không bao giờ lưu bản rõ). `role` bị ràng buộc `CHECK (role IN ('member', 'admin'))`, `active` ràng buộc `0/1`. |
| `sessions` | `PK(id)`, `FK(user_id → users.id ON DELETE CASCADE)`, `INDEX(user_id)`, `INDEX(expires_at)` | Lưu phiên đăng nhập trên máy chủ. `id` là băm **SHA-256** của cookie token 256-bit (token gốc chỉ giữ trong cookie `HttpOnly`). Mỗi phiên có `csrf_token` 256-bit riêng và thời hạn 8 giờ (`expires_at`). |
| `audit` | `PK(id)`, `INDEX(actor, id)`, `INDEX(target, id)` | Nhật ký bảo mật lưu các sự kiện: `registered`, `admin_created`, `login`, `login_failed`, `logout`, `profile_updated`, `password_changed`, `role_admin`, `role_member`, `account_enabled`, `account_disabled`, `session_revoked`, `order_created`, `payment_demo`, `product_updated`, `order_status_updated`, `security_checks`. Cột `actor` và `target` lưu định danh tại thời điểm phát sinh (không đặt FK để giữ nguyên lịch sử). |
| `product_images` | `PK(image_key)`, `FK(uploaded_by)` | Ảnh JPEG gốc và WebP mới, dữ liệu BYTEA trên PostgreSQL hoặc BLOB trên SQLite. Nhiều sản phẩm có thể dùng chung một ảnh. |
| `authenticators` | `PK,FK(user_id)` | Khóa TOTP mã hóa AES-256-GCM gắn với tài khoản. Lưu bước thời gian đã dùng. Phiên đăng ký tạm hết hạn sau 10 phút. |
| `recovery_codes` | `PK(user_id,code_hash)` | Chỉ lưu băm mã dự phòng, xóa mã trong giao dịch khi dùng thành công. |
| `password_resets` | `PK(token_hash)`, `UNIQUE(user_id)` | Một liên kết còn hiệu lực cho mỗi tài khoản, tối đa 15 phút. |
| `products` | `PK(id)`, `UNIQUE(sku)` | Danh mục mô hình đồ chơi (khởi tạo tự động 18 sản phẩm từ `catalog.json` nếu bảng trống). Ràng buộc `price > 0`, `old_price >= 0`, `stock >= 0`, `featured/archived ∈ {0,1}`. |
| `shop_orders` | `PK(id)`, `FK(user_id → users.id)`, `UNIQUE(user_id, request_key)`, `INDEX(user_id, id)` | Lưu đơn hàng. Ràng buộc `UNIQUE(user_id, request_key)` chống tạo trùng đơn khi gửi lặp yêu cầu. Toàn bộ tiền hàng (`subtotal`, `discount`, `total`) được tính lại trên máy chủ từ giá bảng `products`. |
| `shop_order_items` | `PK(order_id, product_id)`, `FK(order_id)`, `FK(product_id)` | Chi tiết từng sản phẩm trong đơn, lưu cố định `name` và `price` tại thời điểm mua để không bị sai lệch nếu giá sản phẩm đổi sau này. |
| `wishlist` | `PK(user_id, product_id)`, `FK(user_id ON DELETE CASCADE)`, `FK(product_id)` | Danh sách sản phẩm yêu thích riêng của từng tài khoản. |
| `chat_turns` | `PK(id)`, `INDEX(user_id, id)` | 20 lượt hỏi đáp gần nhất mỗi tài khoản. Câu trả lời dạng JSON lưu mã sản phẩm để lấy lại thông tin hiện tại. Người dùng được xóa lịch sử của mình. |
| `product_views` | `PK(user_id, product_id)` | Lưu lần xem gần nhất của tối đa 12 sản phẩm mỗi tài khoản để xếp hạng gợi ý. |

## Ảnh và xác thực

Lần khởi động đầu sau nâng cấp, máy chủ nhập các ảnh còn thiếu mà sản phẩm tham chiếu từ `seed-images/`. Thư mục này nằm ngoài vùng phục vụ tĩnh. Ứng dụng so sánh từng bản ghi với file gốc trước khi chấp nhận giao dịch. Ảnh mới tải lên chỉ lưu trong database. Tránh đưa ảnh riêng tư vào kho Git kể cả khi đặt ngoài public.

Liên kết `products.image → product_images.image_key` được ứng dụng kiểm tra trong giao dịch ghi sản phẩm và xóa ảnh. `GET /api/images?id=...` chỉ trả ảnh nếu có ít nhất một sản phẩm đang hiển thị dùng ảnh đó. Ảnh ẩn và ảnh chưa gắn sản phẩm chỉ xem được qua API quản trị. Xóa ảnh đã dùng chung đòi hỏi gỡ mọi liên kết trước. Truy vấn dưới đây phải trả về 0 sau khi khởi động.

```sql
SELECT COUNT(*) AS missing_images
FROM products p LEFT JOIN product_images i ON i.image_key = p.image
WHERE i.image_key IS NULL;
```

Nếu đang dùng SQLite có 2FA, chuyển cùng khóa `TOTP_KEY` sang máy chủ mới qua kho bí mật. Không ghi khóa lên Git. Script chuyển sang PostgreSQL bỏ qua yêu cầu đặt lại mật khẩu và phiên đăng nhập. Các tài khoản đã bật 2FA giữ khóa đã mã hóa và các mã dự phòng còn lại.

## Quy ước dữ liệu và giao dịch

- **Hàm tìm kiếm tiếng Việt không dấu:** Cả SQLite (`store.mjs`) và PostgreSQL (`schema-postgres.sql`) đều cài đặt hàm `fold_search(text)` chuẩn hóa NFD, bỏ dấu thanh và chuyển `đ/Đ → d`, giúp tìm kiếm mượt mà mà vẫn dùng truy vấn tham số hóa (`?` / `$1`).
- **Tính nguyên tử (ACID Transactions):** Tạo đơn hàng, kiểm tra & trừ tồn kho (`UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?`), hủy đơn hoàn tồn kho, đổi mật khẩu/đổi quyền thu hồi phiên đều chạy trong cùng giao dịch (`BEGIN IMMEDIATE` trên SQLite, `BEGIN` + `pg_advisory_xact_lock` trên PostgreSQL).
- **Kiểu thời gian và tiền tệ:** Thời gian lưu theo Unix millisecond (`bigint` trên PostgreSQL, `INTEGER` trên SQLite). Giá tiền là số nguyên VND (`bigint`).

## Chuyển dữ liệu từ SQLite sang PostgreSQL

Nếu cần giữ dữ liệu đang có ở SQLite cục bộ khi chuyển lên PostgreSQL:

1. Dừng máy chủ cục bộ để ngừng ghi vào `data/vilock.sqlite`, tạo bản sao lưu nhất quán.
2. Chuẩn bị một database **PostgreSQL trống** (chưa khởi động app kết nối vào đó trước, tránh danh mục mẫu bị chèn trùng).
3. Đặt biến môi trường `DATABASE_URL` (chỉ trong phiên PowerShell hiện tại, không commit lên Git) rồi chạy:

```powershell
$env:DATABASE_URL = 'postgresql://USER:PASSWORD@HOST/DBNAME?sslmode=verify-full'
node migrate-sqlite.mjs 'C:\duong-dan\ban-sao-vilock.sqlite'
```

Script `migrate-sqlite.mjs` thực hiện toàn bộ trong **một giao dịch**: kiểm tra toàn vẹn SQLite (`PRAGMA quick_check`), xác nhận PostgreSQL đích đang trống, chuyển giữ nguyên `id` và cập nhật lại sequence (`setval`), tự động vô hiệu hóa các tài khoản demo cũ từng tồn tại trong lịch sử Git cũ (`active = 0`), và bỏ qua bảng `sessions` để mọi phiên cũ hết hiệu lực an toàn.
