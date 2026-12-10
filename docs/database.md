# Cơ sở dữ liệu Lzon Poke

Khi thiết lập `DATABASE_URL`, Node.js dùng PostgreSQL qua `pg`. Chạy cục bộ với `node:sqlite` khi không đặt biến này. Hai chế độ dùng chung API, kiểm tra quyền và quy tắc nghiệp vụ. SQL PostgreSQL nằm tại [schema-postgres.sql](../schema-postgres.sql).

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : uses
    USERS ||--o{ SHOP_ORDERS : places
    USERS ||--o{ WISHLIST : saves
    PRODUCTS ||--o{ WISHLIST : appears_in
    SHOP_ORDERS ||--o{ SHOP_ORDER_ITEMS : contains
    PRODUCTS ||--o{ SHOP_ORDER_ITEMS : references
    USERS {
        bigint id PK
        text email UK
        text password_hash
        text role
        integer active
    }
    SESSIONS {
        text id PK
        bigint user_id FK
        text csrf_token
        bigint expires_at
    }
    PRODUCTS {
        bigint id PK
        text sku UK
        bigint price
        integer stock
        integer archived
    }
    SHOP_ORDERS {
        bigint id PK
        bigint user_id FK
        text request_key
        text status
        bigint total
    }
    SHOP_ORDER_ITEMS {
        bigint order_id PK,FK
        bigint product_id PK,FK
        bigint price
        integer quantity
    }
    WISHLIST {
        bigint user_id PK,FK
        bigint product_id PK,FK
    }
    AUDIT {
        bigint id PK
        text event
        text actor
        text target
        bigint created_at
    }
```

- `audit.actor` và `audit.target` là định danh được ghi tại thời điểm sự kiện. Các cột này không có khóa ngoại, có thể rỗng.
- `sessions.id` là SHA-256 của token ngẫu nhiên. Cookie giữ token gốc. `users.password_hash` lưu salt và kết quả scrypt, mỗi lần tạo mật khẩu có salt riêng.
- Đơn hàng giữ tên, giá tại thời điểm đặt. Khóa `(user_id, request_key)` dùng để nhận diện yêu cầu đặt hàng gửi lại. Cập nhật tồn kho, đơn hàng và sự kiện liên quan nằm trong cùng giao dịch.
- Thời gian được ghi bằng millisecond Unix. Giá và tổng tiền là số nguyên VND. Khóa chính và số tiền dùng `bigint` trên PostgreSQL.

## Chuyển dữ liệu từ SQLite

Nếu cần giữ dữ liệu cũ, ngừng ghi vào SQLite, tạo bản sao lưu nhất quán và dùng **PostgreSQL trống**. Chạy trước khi khởi động app trên database đích để tránh việc danh mục mẫu được chèn trước. Đặt `DATABASE_URL` bằng phương thức cấu hình bí mật cục bộ rồi chạy:

```powershell
node migrate-sqlite.mjs 'C:\duong-dan\ban-sao-vilock.sqlite'
```

Lệnh giữ ID, hash mật khẩu, sản phẩm, đơn, mục đơn, danh sách yêu thích và nhật ký. Sau khi chuyển, phiên cũ hết hiệu lực. Các thành viên demo cũ có mật khẩu từng nằm trong Git được nhập ở trạng thái khóa. Kiểm tra số bản ghi được in ra trước khi chuyển traffic. Mỗi lượt nhập yêu cầu đích trống và dùng một giao dịch.
