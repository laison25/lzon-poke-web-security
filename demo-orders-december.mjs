import { hashPassword, randomToken } from './store.mjs';
import { writeAudit } from './db.mjs';

// One historical classroom batch. The disabled owner isolates it from customer history.
const tag = 'classroom-dec26-';
const marker = 'demo_orders_dec26_27';
const first = Date.parse('2026-12-01T00:00:00+07:00');
const day = 86400000;
const plans = [
  [1, 7], [2, 14, 15], [2, 10], [3, 9], [4, 17], [5, 2], [5, 3, 12],
  [6, 4], [7, 11], [7, 18], [8, 1], [9, 16, 7], [10, 13], [10, 14],
  [11, 12], [12, 8], [12, 15, 18], [13, 6], [14, 2, 11], [14, 3],
  [15, 5], [16, 10], [16, 16], [17, 9, 17], [18, 7], [18, 14, 12], [19, 1],
];

export async function seedDecember(db) {
  const password = await hashPassword(randomToken());
  return db.transaction(async () => {
    const batch = () => db.get(`SELECT count(*) AS n, CAST(coalesce(sum(total), 0) AS BIGINT) AS total FROM shop_orders
      WHERE request_key LIKE ? AND status = 'completed' AND payment = 'demo'`, tag + '%');
    if (await db.get('SELECT 1 FROM audit WHERE event = ?', marker)) {
      const previous = await batch();
      if (previous.n !== 27) throw Error('Incomplete previous demo batch');
      return previous;
    }
    if (await db.get('SELECT 1 FROM shop_orders WHERE request_key LIKE ?', tag + '%')) throw Error('Batch already exists');
    const catalog = await db.all('SELECT id, name, price, stock FROM products WHERE archived = 0 ORDER BY id');
    const items = new Map(catalog.map(p => [p.id, p]));
    const before = await db.get('SELECT count(*) AS n FROM shop_orders');
    const email = 'demo-dec26-' + randomToken().slice(0, 12).toLowerCase() + '@example.invalid';
    const owner = await db.get(`INSERT INTO users(name,email,password_hash,role,active,created_at)
      VALUES (?, ?, ?, 'member', 0, ?) RETURNING id`, 'Đơn mẫu tháng 12/2026', email, password, first);
    let expected = 0;
    let lineCount = 0;
    for (const [index, [date, ...ids]] of plans.entries()) {
      const code = String(index + 1).padStart(2, '0');
      const products = ids.map(id => items.get(id));
      const subtotal = products.reduce((sum, item) => sum + item.price, 0);
      const coupon = index % 4 === 0 ? 'LZON10' : index % 4 === 2 ? 'FREESHIP' : '';
      const discount = coupon === 'LZON10' ? Math.min(Math.floor(subtotal / 10), 500000)
        : coupon ? Math.min(subtotal, 150000) : 0;
      const created = first + (date - 1) * day + (8 * 60 + (index * 197) % 780) * 60000;
      const method = ['QR_CODE', 'MOMO', 'BANK', 'CARD'][index % 4];
      const order = await db.get(`INSERT INTO shop_orders (user_id,request_key,customer_name,email,phone,address,note,
        method,status,payment,subtotal,discount,total,coupon,created_at)
        VALUES (?,?,?,?,?,?,?,?,'completed','demo',?,?,?,?,?) RETURNING id`,
        owner.id, tag + code, 'Đơn mẫu ' + code, email, '—', 'Không giao hàng',
        'Dữ liệu trình diễn · Không thu tiền, không trừ kho', method, subtotal, discount, subtotal - discount, coupon, created);
      for (const product of products) {
        await db.run('INSERT INTO shop_order_items (order_id,product_id,name,price,quantity) VALUES (?,?,?,?,1)',
          order.id, product.id, product.name, product.price);
        lineCount++;
      }
      expected += subtotal - discount;
    }
    const result = await batch();
    const after = await db.get('SELECT count(*) AS n FROM shop_orders');
    const lines = await db.get(`SELECT count(*) AS n FROM shop_order_items i JOIN shop_orders o ON i.order_id=o.id
      WHERE o.user_id = ?`, owner.id);
    const stock = await db.all('SELECT id,stock FROM products WHERE archived = 0 ORDER BY id');
    if (result.n !== 27 || after.n !== before.n + 27 || lines.n !== lineCount || result.total !== expected ||
        stock.length !== catalog.length || stock.some(row => row.stock !== items.get(row.id)?.stock)) {
      throw Error('Demo orders verification failed');
    }
    await writeAudit(db, marker, null, email);
    return result;
  });
}
