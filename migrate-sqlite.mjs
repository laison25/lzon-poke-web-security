import { DatabaseSync } from 'node:sqlite';
import { checkFactorKey } from './account-security.mjs';
import { openDatabase } from './db.mjs';

const sourcePath = process.argv[2];
if (!sourcePath || !process.env.DATABASE_URL) throw new Error('Cần đường dẫn SQLite và DATABASE_URL cho PostgreSQL đích.');
const tables = {
  users: 'id name email password_hash role active created_at',
  products: 'id name category studio description price old_price stock rating reviews sku size_label image featured archived',
  product_images: 'image_key mime bytes uploaded_by created_at',
  authenticators: 'user_id sealed enabled expires_at last_step setup_session',
  recovery_codes: 'user_id code_hash',
  shop_orders: 'id user_id request_key customer_name email phone address note method status payment subtotal discount total coupon created_at',
  shop_order_items: 'order_id product_id name price quantity',
  wishlist: 'user_id product_id',
  chat_turns: 'id user_id question reply created_at',
  product_views: 'user_id product_id viewed_at',
  audit: 'id event actor target created_at',
};
const source = new DatabaseSync(sourcePath, { readOnly: true });
try {
  if (source.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('SQLite không qua kiểm tra toàn vẹn.');
  source.exec('BEGIN');
  const target = await openDatabase();
  try {
    const summary = await target.transaction(async () => {
      for (const name of [...Object.keys(tables), 'sessions']) {
        if (await target.get(`SELECT 1 FROM ${name} LIMIT 1`)) throw new Error(`PostgreSQL đích phải trống (${name}).`);
      }
      const counts = {};
      for (const [name, list] of Object.entries(tables)) {
        const columns = list.split(' ');
        const available = source.prepare('SELECT 1 FROM sqlite_schema WHERE name = ? AND type = ?').get(name, 'table');
        counts[name] = 0;
        if (!available) continue;
        const sql = `INSERT INTO ${name} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
        for (const row of source.prepare(`SELECT ${columns.join(', ')} FROM ${name}`).iterate()) {
          if (name === 'authenticators') {
            if (!row.enabled) continue;
            checkFactorKey(process.env.TOTP_KEY?.trim(), row);
          }
          // Legacy demo passwords were tracked in an earlier Git revision.
          if (name === 'users' && /^thanhvien\d+@example\.test$/i.test(row.email)) row.active = 0;
          await target.run(sql, ...columns.map((column) => row[column]));
          counts[name]++;
        }
        if (columns[0] === 'id' && counts[name]) {
          await target.get(`SELECT setval(pg_get_serial_sequence(?, 'id'), max(id)) FROM ${name}`, name);
        }
      }
      return counts;
    });
    console.log(JSON.stringify(summary));
  } finally { await target.close(); }
} catch (error) {
  console.error('Nhập dữ liệu thất bại', error.code || error.name);
  process.exitCode = 1;
} finally { source.close(); }
