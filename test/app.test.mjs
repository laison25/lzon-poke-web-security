import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { sqliteDatabase } from '../db.mjs';
import { hashPassword, openStore } from '../store.mjs';

const origin = 'http://127.0.0.1:3000';
const password = 'Mật khẩu dùng riêng cho kiểm thử';

async function fixture(t, appOrigin = origin, gemini) {
  appOrigin = new URL(appOrigin).origin;
  const db = openStore(':memory:');
  const server = await createApp({ db: sqliteDatabase(db), origin: appOrigin, gemini });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  function send(path, { method = 'GET', body, cookie, csrf, source = appOrigin, agent } = {}) {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: new URL(appOrigin).host, Origin: source };
    if (cookie) headers.Cookie = cookie;
    if (csrf) headers['X-CSRF-Token'] = csrf;
    if (agent) headers['User-Agent'] = agent;
    if (payload) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: server.address().port, path, method, headers }, (res) => {
        res.setEncoding('utf8');
        let content = '';
        res.on('data', (chunk) => { content += chunk; });
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data: content && res.headers['content-type']
          ?.startsWith('application/json') ? JSON.parse(content) : content }));
      });
      req.on('error', reject);
      req.end(payload);
    });
  }

  async function login(email, secret = password, agent) {
    const response = await send('/api/login', { method: 'POST', body: { email, password: secret }, agent });
    assert.equal(response.status, 200);
    const header = response.headers['set-cookie'][0];
    assert.match(header, /HttpOnly; SameSite=Lax; Max-Age=28800/);
    const cookie = header.split(';')[0];
    const { status, data } = await send('/api/me', { cookie });
    assert.equal(status, 200);
    return { cookie, csrf: data.csrf, user: data.user, header };
  }
  return { db, send, login };
}

test('đăng ký, đăng nhập, cập nhật hồ sơ, đổi mật khẩu và đăng xuất', async (t) => {
  const { db, send, login } = await fixture(t);
  const email = 'an@example.test';
  assert.match((await send('/account')).data, /<title>Lzon Poke · Tài khoản cửa hàng<\/title>/);
  assert.match((await send('/')).headers['content-security-policy'], /script-src 'self'/);
  assert.equal((await send('/api/me')).status, 401);
  const registration = await send('/api/register', { method: 'POST', body: { name: 'Nguyễn An', email, password, role: 'admin' } });
  assert.equal(registration.status, 200);
  const duplicate = await send('/api/register', { method: 'POST', body: { name: 'Tên khác', email, password } });
  assert.deepEqual(duplicate.data, registration.data);
  assert.notEqual(db.prepare('SELECT password_hash FROM users').get().password_hash, password);
  const account = await login(email);
  const secondSession = await login(email);
  assert.equal(account.user.role, 'member');
  assert.equal(account.user.name, 'Nguyễn An');
  assert.equal(account.user.password_hash, undefined);
  assert.equal((await send('/api/admin/users', account)).status, 403);
  const profile = { method: 'PATCH', cookie: account.cookie, body: { name: 'An Nguyễn' } };
  assert.equal((await send('/api/me', profile)).status, 403);
  assert.equal((await send('/api/me', { ...profile, csrf: account.csrf, source: 'https://other.example' })).status, 403);
  assert.equal((await send('/api/me', { ...profile, csrf: account.csrf })).status, 200);
  assert.equal((await send('/api/me', account)).data.user.name, 'An Nguyễn');
  const nextPassword = `${password} mới`;
  assert.equal((await send('/api/password', { ...account, method: 'POST', body: { currentPassword: password, password: nextPassword } })).status, 200);
  assert.equal((await send('/api/me', account)).status, 401);
  assert.equal((await send('/api/me', secondSession)).status, 401);
  assert.equal((await send('/api/login', { method: 'POST', body: { email, password } })).status, 401);
  const newSession = await login(email, nextPassword);
  assert.equal((await send('/api/logout', { ...newSession, method: 'POST' })).status, 200);
  assert.equal((await send('/api/me', newSession)).status, 401);
});

test('quản trị viên lọc người dùng, khóa, mở khóa, đổi vai trò và xem nhật ký', async (t) => {
  const { db, send, login } = await fixture(t);
  const adminEmail = 'admin@example.test';
  const email = 'dat@example.test';
  db.prepare("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)")
    .run('Quản trị', adminEmail, await hashPassword(password), Date.now());
  await send('/api/register', { method: 'POST', body: { name: 'Đỗ Thành Đạt', email, password } });
  const admin = await login(adminEmail);
  const member = await login(email);
  const result = await send('/api/admin/users?q=do%20thanh&role=member&status=active', admin);
  assert.equal(result.status, 200);
  assert.equal(result.data.total, 1);
  assert.equal(result.data.users[0].email, email);
  assert.equal(result.data.stats.admins, 1);
  const edit = (id, role, active) => send('/api/admin/users', { ...admin, method: 'PATCH', body: { id, role, active } });
  assert.equal((await edit(admin.user.id, 'member', false)).status, 400);
  assert.equal((await edit(member.user.id, 'member', false)).status, 200);
  assert.equal((await send('/api/me', member)).status, 401);
  assert.equal((await send('/api/login', { method: 'POST', body: { email, password } })).status, 401);
  assert.equal((await edit(member.user.id, 'member', true)).status, 200);
  const restored = await login(email);
  assert.equal((await edit(member.user.id, 'admin', true)).status, 200);
  assert.equal((await send('/api/me', restored)).status, 401);
  const promoted = await login(email);
  assert.equal((await send('/api/admin/users', promoted)).status, 200);
  const { data } = await send('/api/admin/audit', admin);
  for (const event of ['account_disabled', 'account_enabled', 'role_admin']) {
    assert.ok(data.events.some((row) => row.event === event && row.actor === adminEmail && row.target === email));
  }
});

test('giới hạn đăng nhập và gắn thuộc tính Secure khi dùng origin HTTPS', async (t) => {
  const { db, send, login } = await fixture(t, 'https://lzön.example');
  const email = 'admin@example.test';
  db.prepare("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)")
    .run('Quản trị', email, await hashPassword(password), Date.now());
  const { header } = await login(email);
  assert.match(header, /^__Host-vilock=.*; Secure$/);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await send('/api/login', { method: 'POST', body: { email, password: 'Sai mật khẩu' } })).status, 401);
  }
  assert.equal((await send('/api/login', { method: 'POST', body: { email, password } })).status, 429);
});

test('thành viên xem lịch sử của mình và chỉ được kết thúc phiên khác của chính mình', async (t) => {
  const { send, login } = await fixture(t);
  const email = 'minh@example.test';
  const otherEmail = 'an@example.test';
  for (const address of [email, otherEmail]) {
    await send('/api/register', { method: 'POST', body: { name: 'Thành viên', email: address, password } });
  }
  const first = await login(email, password, 'Mozilla/5.0 Chrome/145.0');
  const second = await login(email, password, 'Mozilla/5.0 Firefox/141.0');
  const other = await login(otherEmail);
  const security = (session) => send('/api/me/security', session);
  const revoke = (session, reference) => send('/api/me/sessions', { ...session, method: 'DELETE', body: { reference } });

  const { data } = await security(first);
  assert.equal(data.sessions.length, 2);
  assert.equal(data.events.length, 3);
  assert.ok(data.lastLogin > 0);
  const browser = data.sessions.find(({ current }) => current);
  const remote = data.sessions.find(({ current }) => !current);
  assert.equal(browser.browser, 'Chrome');
  assert.equal(remote.browser, 'Firefox');
  assert.equal(Object.hasOwn(remote, 'csrf_token'), false);
  assert.equal((await revoke(other, remote.reference)).status, 404);
  assert.equal((await revoke({ cookie: first.cookie }, remote.reference)).status, 403);
  assert.equal((await revoke(first, browser.reference)).status, 400);
  assert.equal((await revoke(first, remote.reference)).status, 200);
  assert.equal((await send('/api/me', second)).status, 401);
  assert.equal((await send('/api/me', first)).status, 200);
  assert.equal((await send('/api/me', other)).status, 200);
  const latest = (await security(first)).data;
  assert.equal(latest.sessions.length, 1);
  assert.equal(latest.events[0].event, 'session_revoked');
  assert.equal((await security(other)).data.events.length, 2);
});

test('đặt hàng dùng giá máy chủ, giới hạn quyền sở hữu và hoàn tồn kho khi hủy', async (t) => {
  const { db, send, login } = await fixture(t);
  const adminEmail = 'admin@example.test';
  const buyerEmail = 'buyer@example.test';
  const otherEmail = 'other@example.test';
  db.prepare("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)")
    .run('Quản trị', adminEmail, await hashPassword(password), Date.now());
  for (const email of [buyerEmail, otherEmail]) {
    await send('/api/register', { method: 'POST', body: { name: 'Người mua', email, password } });
  }
  const buyer = await login(buyerEmail);
  const other = await login(otherEmail);
  const admin = await login(adminEmail);
  const storefront = (await send('/')).data;
  for (const label of ['Lzon Poke', 'Danh mục sản phẩm', 'Flash Sale Figure', 'Sản phẩm đang bán', 'Giao hàng an toàn']) {
    assert.ok(storefront.includes(label));
  }
  const { data: catalog } = await send('/api/shop/products');
  assert.equal(catalog.products.length, 18);
  const { data: range } = await send('/api/shop/products?min=950000&max=2500000&sort=low');
  assert.ok(range.products.length > 1);
  assert.ok(range.products.every(({ price }, index) => price >= 950000 && price <= 2500000 &&
    (index === 0 || price >= range.products[index - 1].price)));
  assert.equal((await send('/api/shop/products?min=5000000&max=1000000')).status, 400);
  const product = catalog.products[0];
  const items = [{ id: product.id, quantity: 1, price: 1 }];
  const wishlist = { ...buyer, method: 'PUT', body: { id: product.id, saved: true } };
  assert.equal((await send('/api/shop/wishlist', wishlist)).status, 200);
  assert.equal((await send('/api/shop/wishlist', other)).data.products.length, 0);
  const body = { items, requestKey: randomUUID(), name: 'Người mua', phone: '0901234567', address: '123 Đường Mô Hình', method: 'QR_CODE', coupon: 'LZON10', total: 1 };
  const place = (input = body) => send('/api/shop/orders', { ...buyer, method: 'POST', body: input });
  assert.equal((await place({ ...body, items: [null] })).status, 400);
  assert.equal((await place({ ...body, items: [{ id: product.id, quantity: product.stock + 1 }] })).status, 409);
  assert.equal((await place({ ...body, expectedTotal: 1 })).status, 409);
  assert.equal((await send('/api/shop/orders', buyer)).data.orders.length, 0);
  const { status, data } = await place();
  assert.equal(status, 200);
  assert.equal((await place()).data.id, data.id);
  assert.equal((await send('/api/shop/orders', buyer)).data.orders.length, 1);
  const detail = `/api/shop/order?id=${data.id}`;
  const own = (await send(detail, buyer)).data;
  assert.equal(own.items[0].price, product.price);
  assert.equal(own.order.total, product.price - Math.min(Math.floor(product.price / 10), 500_000));
  assert.equal((await send(detail, other)).status, 404);
  const lookup = `/api/shop/orders?id=${data.id}`;
  assert.equal((await send(lookup)).status, 401);
  assert.deepEqual((await send(lookup, other)).data.orders, []);
  const summary = (await send(lookup, buyer)).data.orders[0];
  assert.equal(summary.id, data.id);
  assert.equal(summary.status, 'awaiting_payment');
  assert.equal(summary.address, undefined);
  assert.equal((await send('/api/shop/orders?id=abc', buyer)).status, 400);
  const pay = (session) => send('/api/shop/payment', { ...session, method: 'POST', body: { id: data.id } });
  assert.equal((await pay(other)).status, 404);
  assert.equal((await pay(buyer)).status, 200);
  assert.equal((await pay(buyer)).status, 409);
  assert.equal((await send(detail, buyer)).data.order.payment, 'demo');
  assert.equal((await send('/api/admin/shop', buyer)).status, 403);
  const cancel = (session) => send('/api/admin/orders', { ...session, method: 'PATCH', body: { id: data.id, status: 'cancelled' } });
  assert.equal((await cancel(other)).status, 403);
  assert.equal((await send(`/api/shop/product?id=${product.id}`)).data.product.stock, product.stock - 1);
  assert.equal((await cancel(admin)).status, 200);
  assert.equal((await cancel(admin)).status, 409);
  assert.equal((await send(`/api/shop/product?id=${product.id}`)).data.product.stock, product.stock);
  const editProduct = (session, entry) => send('/api/admin/products', { ...session, method: 'PUT', body: entry });
  const edited = { ...product, archived: true, featured: Boolean(product.featured) };
  assert.equal((await editProduct(other, edited)).status, 403);
  assert.equal((await editProduct(admin, edited)).status, 200);
  assert.equal((await send(`/api/shop/product?id=${product.id}`)).status, 404);
  assert.equal((await send(detail, buyer)).data.items[0].name, product.name);
  assert.equal((await editProduct(admin, { ...edited, id: null })).status, 409);
});

test('trợ lý tra tồn kho hiện tại, tìm SKU, loại mẫu bị ẩn và không đoán sản phẩm', async (t) => {
  const { db, send } = await fixture(t);
  const ask = async (message) => (await send('/api/shop/support', { method: 'POST', body: { message } })).data;
  assert.match((await send('/')).data, /Hỏi Lzon Poke/);
  assert.equal((await send('/support.js')).status, 200);
  const { products } = await ask('Pikachu còn hàng không?');
  assert.equal(products.length, 1);
  const { id, stock } = products[0];
  assert.ok(stock > 0);
  db.prepare('UPDATE products SET stock = 0, price = 987654 WHERE id = ?').run(id);
  const current = (await ask('kiem tra ton kho PINK-007')).products[0];
  assert.equal(current.stock, 0);
  assert.equal(current.price, 987654);
  assert.equal((await ask('Pikachu dưới 2 triệu')).products, undefined);
  db.prepare('UPDATE products SET archived = 1 WHERE id = ?').run(id);
  assert.equal((await ask('Pikachu')).products, undefined);
  assert.equal((await ask('Mẫu không tồn tại XYZ123')).action, 'contact');
  assert.equal((await send('/api/shop/products?q=Pikachu')).data.products.length, 0);
});

test('trợ lý hiểu khoảng giá, tìm tên và danh mục không dấu, khớp bộ lọc cửa hàng', async (t) => {
  const { send } = await fixture(t);
  const ask = async (message) => (await send('/api/shop/support', { method: 'POST', body: { message } })).data;
  const result = await ask('Gợi ý mô hình dưới 2 triệu');
  assert.equal(result.products.length, 3);
  assert.equal(result.filters.max, 1999999);
  const catalog = (await send('/api/shop/products?' + new URLSearchParams(result.filters))).data.products;
  assert.deepEqual(result.products.map(p => p.id), catalog.slice(0, 3).map(p => p.id));
  assert.ok(catalog.every(p => p.stock && p.price < 2_000_000));
  for (const amount of ['1,5tr', '1.500.000đ', '1500k']) {
    const { products } = await ask('mini figure tu 1 trieu den ' + amount);
    assert.equal(products.length, 1);
    assert.equal(products[0].name, 'Squirtle Water Squad');
  }
  assert.equal((await ask('Pika Studio')).products[0].name, 'Pikachu Cherry Robot');
  assert.equal((await ask('Các mẫu mini từ 1 đến 2 triệu')).products[0].name, 'Squirtle Water Squad');
  assert.equal((await send('/api/shop/products?q=robot%20pikachu')).data.products[0].name, 'Pikachu Cherry Robot');
});

test('hỏi đáp chính sách, giới hạn dữ liệu và tách tra cứu đơn khỏi API công khai', async (t) => {
  const { send } = await fixture(t);
  const ask = (message, source) => send('/api/shop/support', { method: 'POST', body: { message }, source });
  assert.match((await ask('thanh toan')).data.text, /mô phỏng/);
  assert.match((await ask('mã giảm giá')).data.text, /FIGURE500/);
  assert.equal((await ask('phí ship bao nhiêu?')).data.action, 'contact');
  assert.deepEqual((await ask('Đơn của tôi')).data, { action: 'orders', id: null });
  assert.deepEqual((await ask('Đơn #42 đến đâu rồi?')).data, { action: 'orders', id: 42 });
  assert.equal((await ask('Hủy đơn #42')).data.action, 'contact');
  assert.equal((await ask('Đơn #0')).data.action, undefined);
  for (const message of [null, 123, '  ', 'x'.repeat(241)]) assert.equal((await ask(message)).status, 400);
  assert.equal((await ask('Pikachu', 'https://other.example')).status, 403);
  assert.equal((await send('/api/shop/support', { method: 'POST' })).status, 415);
});

test('endpoint kiểm chứng bảo mật yêu cầu admin và không sửa dữ liệu cửa hàng', async (t) => {
  const { db, send, login } = await fixture(t);
  const memberEmail = 'checks-member@example.test';
  const adminEmail = 'checks-admin@example.test';
  db.prepare("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)")
    .run('Quản trị thử nghiệm', adminEmail, await hashPassword(password), Date.now());
  await send('/api/register', { method: 'POST', body: { name: 'Thành viên thử nghiệm', email: memberEmail, password } });
  const member = await login(memberEmail);
  const admin = await login(adminEmail);
  const run = (session) => send('/api/admin/security-checks', { ...session, method: 'POST' });
  const status = (session) => send('/api/admin/security-status', session);
  assert.equal((await status()).status, 401);
  assert.equal((await status(member)).status, 403);
  const statusOk = await status(admin);
  assert.equal(statusOk.status, 200);
  assert.equal(statusOk.data.configuration.database, 'sqlite');
  assert.equal(statusOk.data.metrics.totalUsers, 2);
  assert.equal(statusOk.data.metrics.totalProducts, 18);
  assert.equal((await send('/healthz')).status, 200);
  assert.equal((await send('/healthz')).data.ok, true);
  assert.equal((await send('/healthz', { method: 'HEAD' })).status, 200);
  assert.equal((await run()).status, 401);
  assert.equal((await run(member)).status, 403);
  assert.equal((await run({ cookie: admin.cookie })).status, 403);
  const before = db.prepare('SELECT count(*) AS total FROM users').get().total;
  const report = await run(admin);
  assert.equal(report.status, 200);
  assert.equal(report.data.results.length, 10);
  assert.ok(report.data.results.every(({ result }) => result === 'PASS'));
  assert.equal(db.prepare('SELECT count(*) AS total FROM users').get().total, before);
  assert.equal(db.prepare('SELECT count(*) AS total FROM shop_orders').get().total, 0);
  assert.equal(db.prepare("SELECT count(*) AS total FROM audit WHERE event = 'security_checks'").get().total, 1);
  assert.equal((await run(admin)).status, 429);
});

async function accounts(t, gemini) {
  const { db, send, login } = await fixture(t, origin, gemini);
  const hash = await hashPassword(password);
  const add = db.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)');
  add.run('shop@example.test', 'Chủ shop', hash, 'admin', 1);
  add.run('member@example.test', 'Thành viên', hash, 'member', 2);
  return { db, send, admin: await login('shop@example.test'), member: await login('member@example.test') };
}

test('lịch sử cá nhân giữ 20 lượt, làm mới giá, cho phép xóa và không ghi câu nhạy cảm', async t => {
  const { db, send, member, admin } = await accounts(t);
  const path = '/api/me/support';
  const ask = (message, auth = member) => send(path, { ...auth, method: 'POST', body: { message } });
  assert.equal((await send(path)).status, 401);
  assert.equal((await ask('hello', { cookie: member.cookie })).status, 403);
  for (let i = 0; i < 21; i++) await ask('Đơn #' + (i + 1));
  await ask('Pikachu');
  assert.equal((await ask('test@example.test')).data.unsaved, true);
  db.prepare('UPDATE products SET price=123456 WHERE id=7').run();
  const history = (await send(path, member)).data;
  assert.equal(history.aiAvailable, false);
  assert.equal(history.turns.length, 20);
  assert.equal(history.turns[0].question, 'Đơn #3');
  assert.equal(history.turns.at(-1).reply.products[0].price, 123456);
  assert.equal((await send(path, admin)).data.turns.length, 0);
  assert.equal((await send(path, { cookie: member.cookie, method: 'DELETE' })).status, 403);
  await ask('Pikachu', admin);
  await send(path, { ...member, method: 'DELETE' });
  assert.equal((await send(path, member)).data.turns.length, 0);
  assert.equal((await send(path, admin)).data.turns.length, 1);
});

test('Gemini dùng bộ giả lập HTTP cô lập, cần bật rõ ràng, lọc ID và dự phòng khi lỗi', async t => {
  const calls = [];
  const gemini = { key: randomUUID(), request: async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 3) throw new Error('offline');
    const text = JSON.stringify({ text: 'Gợi ý có kích thước gọn.', ids: [calls.length === 1 ? 7 : 99999] });
    return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  } };
  const { send, member } = await accounts(t, gemini);
  const ask = async (message, ai = true) => (await send('/api/me/support', { ...member, method: 'POST', body: { message, ai } })).data;
  await ask('Đơn #1');
  await ask('Pikachu', false);
  await ask('thanh toán');
  await ask('email tôi là member@example.test');
  assert.equal(calls.length, 0);
  const result = await ask('Tặng bạn thích màu hồng');
  assert.equal(result.ai, true);
  assert.equal(result.products[0].id, 7);
  assert.equal(calls[0].options.headers['x-goog-api-key'], gemini.key);
  assert.ok(!calls[0].options.body.includes(member.user.email));
  assert.ok(!JSON.stringify(result).includes(gemini.key));
  for (let n = 0; n < 2; n++) {
    const reply = await ask('Pikachu');
    assert.equal(reply.fallback, true);
    assert.equal(reply.products[0].id, 7);
    assert.equal(reply.ai, undefined);
  }
});

test('báo cáo đúng ngày Việt Nam, loại đơn hủy, tách thanh toán mô phỏng và bảo vệ tệp tải', async t => {
  const { db, send, member, admin } = await accounts(t);
  const path = '/api/admin/revenue?period=2024-02';
  const sale = db.prepare(`INSERT INTO shop_orders
    (user_id, request_key, customer_name, email, phone, address, note, method, status, payment, subtotal, discount, total, coupon, created_at)
    VALUES (?, ?, 'Tên', 'local@example.test', '', '', '', 'COD', ?, ?, 120000, 20000, 100000, '', ?)`);
  const insert = (date, status = 'completed', payment = 'unpaid') =>
    sale.run(member.user.id, randomUUID(), status, payment, Date.parse(date));
  insert('2024-01-31T16:59:59Z');
  insert('2024-01-31T17:00:00Z');
  insert('2024-02-29T16:59:59Z', 'completed', 'demo');
  insert('2024-02-29T17:00:00Z');
  insert('2024-02-12T01:00:00Z', 'cancelled');
  insert('2024-02-15T01:00:00Z', 'pending');
  const report = (await send(path, admin)).data;
  assert.equal(report.rows.length, 29);
  assert.equal(report.rows[0].revenue, 100000);
  assert.equal(report.rows[28].demo, 100000);
  assert.equal(report.totals.revenue, 200000);
  assert.equal(report.totals.discount, 40000);
  assert.equal((await send('/api/admin/revenue?period=2024', admin)).data.totals.orders, 4);
  assert.equal((await send('/api/admin/revenue?period=2024-13', admin)).status, 400);
  for (const format of ['pdf', 'xlsx']) {
    const file = path + '&format=' + format;
    assert.equal((await send(file)).status, 401);
    assert.equal((await send(file, member)).status, 403);
    const response = await send(file, admin);
    assert.equal(response.status, 200);
    assert.ok(response.headers['content-disposition'].includes('2024-02.' + format));
    assert.ok(response.data.startsWith(format === 'pdf' ? '%PDF' : 'PK'));
  }
  const preferences = (await send('/api/me/preferences', member)).data;
  assert.equal(preferences.bought.length, 0);
  db.prepare("INSERT INTO shop_order_items SELECT id, 7, 'Mẫu', 120000, 1 FROM shop_orders WHERE status='completed'").run();
  assert.deepEqual((await send('/api/me/preferences', member)).data.bought, [7]);
  assert.deepEqual((await send('/api/me/preferences', admin)).data.bought, []);
});

test('gợi ý dựa trên lượt xem từng thành viên, ưu tiên mẫu cùng dòng, bỏ mẫu đã mua, hết hàng và bị ẩn', async t => {
  const { recommend } = await import('../public/insights.js');
  const { db, send, member, admin } = await accounts(t);
  const view = (id, auth = member) => send('/api/me/views', { ...auth, method: 'POST', body: { id } });
  assert.equal((await view(1, { cookie: member.cookie })).status, 403);
  for (let i = 1; i < 15; i++) await view(i);
  const preferences = (await send('/api/me/preferences', member)).data;
  assert.equal(preferences.viewed.length, 12);
  assert.deepEqual((await send('/api/me/preferences', admin)).data.viewed, []);
  db.prepare('UPDATE products SET archived=1 WHERE id=1').run();
  assert.equal((await view(1)).status, 404);
  const products = [1, 2, 3, 4, 5, 6].map(id => ({ id, stock: id === 4 ? 0 : 1, price: 100, category: id === 2 ? 'A' : 'B', archived: id === 5 }));
  assert.deepEqual(recommend(products, { viewed: [1], bought: [3] }, 1).map(p => p.id), [6, 2]);
});
