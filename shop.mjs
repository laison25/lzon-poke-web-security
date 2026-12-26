import { readFileSync } from 'node:fs';
import { importImages } from './images.mjs';
import { writeAudit, installExtensions } from './db.mjs';
import { customerRoutes } from './customer.mjs';
import { reportRoute } from './reports.mjs';

const seed = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const orderStates = { pending: ['confirmed', 'cancelled'], awaiting_payment: ['pending', 'cancelled'],
  confirmed: ['shipping', 'cancelled'], shipping: ['completed'], completed: [], cancelled: [] };
const paymentMethods = ['COD', 'BANK', 'QR_CODE', 'MOMO', 'CARD'];

export async function initializeShop(db) {
  if (db.engine === 'sqlite') await db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, studio TEXT NOT NULL,
      description TEXT NOT NULL, price INTEGER NOT NULL CHECK(price > 0),
      old_price INTEGER NOT NULL CHECK(old_price >= 0), stock INTEGER NOT NULL CHECK(stock >= 0),
      rating INTEGER NOT NULL DEFAULT 5, reviews INTEGER NOT NULL DEFAULT 0,
      sku TEXT NOT NULL UNIQUE, size_label TEXT NOT NULL, image TEXT NOT NULL,
      featured INTEGER NOT NULL DEFAULT 0 CHECK(featured IN (0,1)), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS shop_orders (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), request_key TEXT NOT NULL,
      customer_name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, address TEXT NOT NULL, note TEXT NOT NULL,
      method TEXT NOT NULL, status TEXT NOT NULL, payment TEXT NOT NULL, subtotal INTEGER NOT NULL,
      discount INTEGER NOT NULL, total INTEGER NOT NULL, coupon TEXT NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE(user_id, request_key)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS shop_orders_user ON shop_orders(user_id, id);
    CREATE TABLE IF NOT EXISTS shop_order_items (
      order_id INTEGER NOT NULL REFERENCES shop_orders(id), product_id INTEGER NOT NULL REFERENCES products(id),
      name TEXT NOT NULL, price INTEGER NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY(order_id, product_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS wishlist (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id), PRIMARY KEY(user_id, product_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS chat_turns (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      question TEXT NOT NULL, reply TEXT NOT NULL, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS chat_user ON chat_turns(user_id, id);
    CREATE TABLE IF NOT EXISTS product_views (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      viewed_at INTEGER NOT NULL, PRIMARY KEY(user_id, product_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS order_reporting ON shop_orders(status, created_at);
  `);
  if (db.engine === 'sqlite') await installExtensions(db);
  await db.transaction(async () => {
    if (!await db.get('SELECT 1 FROM products LIMIT 1')) {
      for (const product of seed) await db.run(`INSERT INTO products (name, category, studio, description, price, old_price,
        stock, rating, reviews, sku, size_label, image, featured) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...product);
    }
    await importImages(db);
  });
}

export function shopRoutes(db, { fail, readJson, requireSession, limit, gemini, publishOrder }) {
  const text = (value) => typeof value === 'string' ? value.trim() : '';
  const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  const isId = (value) => integer(value, 1, Number.MAX_SAFE_INTEGER);
  const productById = (id) => db.get('SELECT * FROM products WHERE id = ?', id);
  const orderById = (id) => db.get('SELECT * FROM shop_orders WHERE id = ?', id);
  const orderItems = (id) => db.all('SELECT product_id, name, price, quantity FROM shop_order_items WHERE order_id = ? ORDER BY product_id', id);

  function findProducts({ q = '', category = '', min = 0, max = 1_000_000_000, sort, available = false, preview = false }) {
    const sorts = { featured: 'featured DESC, id DESC', newest: 'id DESC', low: 'price ASC, id DESC', high: 'price DESC, id DESC' };
    const order = Object.hasOwn(sorts, sort) ? sorts[sort] : sorts.featured;
    const terms = q.trim().split(/\s+/).slice(0, 12);
    const match = "instr(fold_search(name || ' ' || studio || ' ' || sku || ' ' || category), fold_search(?)) > 0";
    return db.all(`SELECT ${preview ? 'id, name, image, price, stock, size_label, studio' : '*'} FROM products
      WHERE archived = 0 AND (? = '' OR category = ?) AND price BETWEEN ? AND ?
      ${available ? 'AND stock > 0' : ''} AND ${terms.map(() => match).join(' AND ')}
      ORDER BY ${order} ${preview ? 'LIMIT 4' : ''}`, category, category, min, max, ...terms);
  }

  async function quote(items, coupon) {
    if (!Array.isArray(items) || !integer(items.length, 1, 30)) fail(400, 'Giỏ hàng cần có từ 1 đến 30 sản phẩm.');
    const seen = new Set();
    const lines = [];
    for (const item of items) {
      const { id, quantity } = item ?? {};
      if (!isId(id) || !integer(quantity, 1, 99) || seen.has(id)) fail(400, 'Giỏ hàng có số lượng không hợp lệ.');
      seen.add(id);
      const product = await productById(id);
      if (!product || product.archived || quantity > product.stock) {
        const subject = product ? ` của ${product.name}` : '';
        fail(409, `Tồn kho${subject} đã thay đổi. Hãy cập nhật giỏ hàng.`);
      }
      lines.push({ id, name: product.name, image: product.image, quantity, price: product.price });
    }
    const subtotal = lines.reduce((sum, item) => sum + item.quantity * item.price, 0);
    const code = text(coupon).toUpperCase();
    let discount = 0;
    if (code === 'LZON10') discount = Math.min(Math.floor(subtotal / 10), 500_000);
    else if (code === 'FREESHIP') discount = 150_000;
    else if (code === 'FIGURE500' && subtotal >= 5_000_000) discount = 500_000;
    else if (code) fail(400, 'Mã giảm giá không hợp lệ hoặc chưa đủ giá trị đơn tối thiểu.');
    discount = Math.min(discount, subtotal);
    return { lines, coupon: code, subtotal, discount, total: subtotal - discount };
  }

  function authenticatedWrite(sessionId, operation, admin = false) {
    return db.transaction(async () => {
      const { user } = await requireSession(sessionId);
      if (admin && user.role !== 'admin') fail(403, 'Khu vực này dành cho quản trị viên.');
      return operation(user);
    });
  }

  return new Map([
    ...customerRoutes(db, { readJson, fail, limit, gemini, findProducts, authenticatedWrite }),
    ['GET /api/admin/revenue', reportRoute(db, { fail, limit })],
    ['GET /api/shop/products', async ({ url }) => {
      const category = text(url.searchParams.get('category')).slice(0, 100);
      const q = text(url.searchParams.get('q')).slice(0, 100);
      const min = Number(url.searchParams.get('min') || 0);
      const max = Number(url.searchParams.get('max') || 1_000_000_000);
      if (!integer(min, 0, 1_000_000_000) || !integer(max, min, 1_000_000_000)) fail(400, 'Khoảng giá không hợp lệ.');
      const products = await findProducts({ q, category, min, max, sort: url.searchParams.get('sort'),
        available: url.searchParams.get('available') === '1' });
      const categories = (await db.all('SELECT DISTINCT category FROM products WHERE archived = 0 ORDER BY category')).map((row) => row.category);
      return { products, categories };
    }],
    ['GET /api/shop/product', async ({ url }) => {
      const id = Number(url.searchParams.get('id'));
      const product = isId(id) ? await productById(id) : null;
      if (!product || product.archived) fail(404, 'Không tìm thấy sản phẩm.');
      return { product };
    }],
    ['GET /api/shop/wishlist', async ({ user }) => ({ products: await db.all(`SELECT p.* FROM wishlist w
      JOIN products p ON p.id = w.product_id WHERE w.user_id = ? AND p.archived = 0 ORDER BY p.id DESC`, user.id) })],
    ['PUT /api/shop/wishlist', async ({ req, sessionId }) => {
      const { id, saved } = await readJson(req);
      if (!isId(id) || typeof saved !== 'boolean') fail(400, 'Yêu cầu lưu sản phẩm không hợp lệ.');
      return authenticatedWrite(sessionId, async (user) => {
        const product = await productById(id);
        if (!product || product.archived) fail(404, 'Không tìm thấy sản phẩm.');
        if (saved) await db.run('INSERT INTO wishlist VALUES (?, ?) ON CONFLICT DO NOTHING', user.id, id);
        else await db.run('DELETE FROM wishlist WHERE user_id = ? AND product_id = ?', user.id, id);
        return { saved };
      });
    }],
    ['POST /api/shop/quote', async ({ req }) => {
      const { items, coupon } = await readJson(req);
      return quote(items, coupon);
    }],
    ['POST /api/shop/orders', async ({ req, sessionId }) => {
      const { name, phone, address, note, method, items, coupon, requestKey, expectedTotal } = await readJson(req);
      if (text(name).length < 2 || text(name).length > 120 || !/^\+?[0-9 .()-]{8,22}$/.test(text(phone)) ||
        text(address).length < 8 || text(address).length > 500 || text(note).length > 500 ||
        !paymentMethods.includes(method) || typeof requestKey !== 'string' || !/^[0-9a-f-]{36}$/.test(requestKey)) {
        fail(400, 'Kiểm tra tên, số điện thoại, địa chỉ và phương thức thanh toán.');
      }
      const result = await authenticatedWrite(sessionId, async (user) => {
        const previous = await db.get('SELECT id FROM shop_orders WHERE user_id = ? AND request_key = ?', user.id, requestKey);
        if (previous) return { id: previous.id };
        const totals = await quote(items, coupon);
        if (expectedTotal !== undefined && expectedTotal !== totals.total) {
          fail(409, 'Tổng tiền đã thay đổi. Hãy kiểm tra lại giỏ hàng trước khi đặt.');
        }
        const status = method === 'COD' ? 'pending' : 'awaiting_payment';
        const { id } = await db.get(`INSERT INTO shop_orders (user_id, request_key, customer_name, email,
          phone, address, note, method, status, payment, subtotal, discount, total, coupon, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?, ?, ?, ?) RETURNING id`, user.id, requestKey, text(name), user.email,
          text(phone), text(address), text(note), method, status, totals.subtotal, totals.discount, totals.total, totals.coupon, Date.now());
        for (const item of totals.lines) {
          const stock = await db.run('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?', item.quantity, item.id, item.quantity);
          if (!stock.changes) fail(409, 'Tồn kho vừa thay đổi.');
          await db.run('INSERT INTO shop_order_items VALUES (?, ?, ?, ?, ?)', id, item.id, item.name, item.price, item.quantity);
        }
        await writeAudit(db, 'order_created', user.email, user.email);
        return { id, created: true };
      });
      if (result.created) publishOrder();
      return { id: result.id };
    }],
    ['GET /api/shop/orders', async ({ user, url }) => {
      const id = url.searchParams.get('id');
      if (id !== null && !isId(Number(id))) fail(400, 'Mã đơn hàng không hợp lệ.');
      const orders = await db.all(`SELECT id, status, payment, method, total, created_at
        FROM shop_orders WHERE user_id = ? ${id === null ? '' : 'AND id = ?'} ORDER BY id DESC LIMIT 100`,
        user.id, ...(id === null ? [] : [Number(id)]));
      return { orders };
    }],
    ['GET /api/shop/order', async ({ user, url }) => {
      const id = Number(url.searchParams.get('id'));
      const order = isId(id) ? await db.get('SELECT * FROM shop_orders WHERE id = ? AND user_id = ?', id, user.id) : null;
      if (!order) fail(404, 'Không tìm thấy đơn hàng.');
      const { request_key, user_id, ...details } = order;
      return { order: details, items: await orderItems(id) };
    }],
    ['POST /api/shop/payment', async ({ req, sessionId }) => {
      const { id } = await readJson(req);
      if (!isId(id)) fail(400, 'Mã đơn hàng không hợp lệ.');
      return authenticatedWrite(sessionId, async (user) => {
        const order = await orderById(id);
        if (!order || order.user_id !== user.id) fail(404, 'Không tìm thấy đơn hàng.');
        if (order.status !== 'awaiting_payment' || order.payment !== 'unpaid') fail(409, 'Đơn không chờ thanh toán.');
        await db.run("UPDATE shop_orders SET status = 'pending', payment = 'demo' WHERE id = ?", id);
        await writeAudit(db, 'payment_demo', user.email, user.email);
        return { ok: true };
      });
    }],
    ['GET /api/admin/shop', async ({ url }) => ({
      products: await db.all('SELECT * FROM products ORDER BY archived, id DESC'),
      images: (await db.all('SELECT image_key FROM product_images ORDER BY created_at DESC, image_key')).map(row => row.image_key),
      latestId: (await db.get('SELECT coalesce(max(id), 0) AS id FROM shop_orders')).id,
      orders: url.searchParams.get('orders') === '0' ? [] : await Promise.all((await db.all(`SELECT id, customer_name, email, phone, address, note, method, status, payment, total,
        created_at FROM shop_orders ORDER BY id DESC LIMIT 100`))
        .map(async (order) => ({ ...order, items: await orderItems(order.id), transitions: orderStates[order.status] }))),
      stats: {
        products: (await db.get('SELECT count(*) AS count FROM products WHERE archived = 0')).count,
        orders: (await db.get('SELECT count(*) AS count FROM shop_orders')).count,
        pending: (await db.get("SELECT count(*) AS count FROM shop_orders WHERE status = 'pending'")).count,
      },
    })],
    ['PUT /api/admin/products', async ({ req, sessionId }) => {
      const body = await readJson(req);
      const { id = null, price, old_price, stock, image, featured, archived } = body;
      const [name, category, studio, description, sku, size] = ['name', 'category', 'studio', 'description', 'sku', 'size_label'].map((key) => text(body[key]));
      if ((id !== null && !isId(id)) || name.length < 2 || name.length > 180 || !category || category.length > 100 ||
        studio.length > 100 || description.length > 3000 || !sku || sku.length > 80 || size.length > 80 ||
        !integer(price, 1, 1_000_000_000) || !integer(old_price, 0, 1_000_000_000) || !integer(stock, 0, 100_000) ||
        typeof image !== 'string' || image.length > 80 || typeof featured !== 'boolean' || typeof archived !== 'boolean') fail(400, 'Kiểm tra thông tin sản phẩm.');
      return authenticatedWrite(sessionId, async (user) => {
        if (!await db.get('SELECT 1 FROM product_images WHERE image_key = ?', image)) fail(400, 'Hãy chọn ảnh hợp lệ.');
        const duplicate = await db.get('SELECT id FROM products WHERE lower(sku) = lower(?)', sku);
        if (duplicate && duplicate.id !== id) fail(409, 'SKU đã tồn tại.');
        const values = [name, category, studio, description, price, old_price, stock, sku, size, image, Number(featured), Number(archived)];
        if (id === null) await db.run(`INSERT INTO products (name, category, studio, description, price, old_price, stock,
          sku, size_label, image, featured, archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...values);
        else {
          const updated = await db.run(`UPDATE products SET name=?, category=?, studio=?, description=?, price=?, old_price=?,
            stock=?, sku=?, size_label=?, image=?, featured=?, archived=? WHERE id=?`, ...values, id);
          if (!updated.changes) fail(404, 'Không tìm thấy sản phẩm.');
        }
        await writeAudit(db, 'product_updated', user.email);
        return { ok: true };
      }, true);
    }],
    ['PATCH /api/admin/orders', async ({ req, sessionId }) => {
      const { id, status } = await readJson(req);
      if (!isId(id) || typeof status !== 'string') fail(400, 'Mã đơn hoặc trạng thái không hợp lệ.');
      return authenticatedWrite(sessionId, async (user) => {
        const order = await orderById(id);
        if (!order) fail(404, 'Không tìm thấy đơn hàng.');
        if (!orderStates[order.status].includes(status)) fail(409, 'Không thể chuyển sang trạng thái này.');
        if (status === 'cancelled') {
          for (const item of await orderItems(id)) {
            await db.run('UPDATE products SET stock = stock + ? WHERE id = ?', item.quantity, item.product_id);
          }
        }
        await db.run('UPDATE shop_orders SET status = ? WHERE id = ?', status, id);
        await writeAudit(db, 'order_status_updated', user.email, order.email);
        return { ok: true };
      }, true);
    }],
  ]);
}
