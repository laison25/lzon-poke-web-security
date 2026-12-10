import { once } from 'node:events';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { parseHTML } from 'linkedom';
import { openDatabase } from './db.mjs';
import { randomToken, verifyPassword } from './store.mjs';
import { createRateLimiter, loginLimit, rateWindow } from './rate-limit.mjs';
import { setText } from './public/dom-text.js';

export async function runSecurityChecks() {
  const db = await openDatabase({ connectionString: '', path: ':memory:' });
  const { createApp } = await import('./server.mjs');
  const origin = 'https://security-check.example.test';
  let server;
  const results = [];
  const password = randomToken();
  const primary = 'member-a@example.test';
  const secondary = 'member-b@example.test';
  let first, second, loginHeaders;

  function send(path, { method = 'GET', body, auth, csrf = auth?.csrf, source = origin } = {}) {
    const headers = { Host: new URL(origin).host, Origin: source };
    if (auth?.cookie) headers.Cookie = auth.cookie;
    if (csrf) headers['X-CSRF-Token'] = csrf;
    const data = body === undefined ? null : JSON.stringify(body);
    if (data) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
    return new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers, agent: false, timeout: 5000 }, (res) => {
        res.setEncoding('utf8');
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('error', reject);
        res.on('end', () => {
          try { resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(text) }); }
          catch (error) { reject(error); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('Fixture HTTP timeout')));
      req.on('error', reject);
      req.end(data);
    });
  }

  async function account(email) {
    const registered = await send('/api/register', { method: 'POST', body: { name: 'Thành viên kiểm thử', email, password } });
    const login = await send('/api/login', { method: 'POST', body: { email, password } });
    if (registered.status !== 200 || login.status !== 200 || !login.headers['set-cookie']?.[0]) throw new Error('Fixture enrollment failed');
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const me = await send('/api/me', { auth: { cookie } });
    if (me.status !== 200 || !me.data.csrf || me.data.user.email !== email) throw new Error('Fixture session failed');
    return { auth: { cookie, csrf: me.data.csrf }, headers: login.headers };
  }

  async function check(name, purpose, input, execute) {
    const startedAt = new Date().toISOString();
    const start = performance.now();
    let observation;
    try { observation = await execute(); }
    catch (error) { observation = { pass: false, response: `Không thu thập được bằng chứng (${error.code || error.name}).` }; }
    results.push({ name, purpose, input, response: observation.response, startedAt,
      durationMs: Math.round(performance.now() - start), result: observation.pass === true ? 'PASS' : 'FAIL' });
  }

  try {
    server = await createApp({ db, origin, diagnostics: false });
    const ready = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await ready;
    ({ auth: first, headers: loginHeaders } = await account(primary));
    ({ auth: second } = await account(secondary));

    await check('SQL Injection', 'Kiểm chứng tham số tìm kiếm được truyền như dữ liệu.', "Tên studio O'Reilly; đối chiếu tập kết quả tìm kiếm.", async () => {
      await db.run('UPDATE products SET studio = ? WHERE id = ?', "O'Reilly", 1);
      const query = new URLSearchParams({ q: "O'Reilly" });
      const response = await send(`/api/shop/products?${query}`);
      const ids = response.data.products?.map(({ id }) => id) || [];
      return { pass: response.status === 200 && ids.length === 1 && ids[0] === 1,
        response: `HTTP ${response.status}; số kết quả ${ids.length}; mã khớp ${ids[0] === 1}.` };
    });
    await check('Cross-Site Scripting (XSS)', 'Kiểm chứng hàm render chung tạo văn bản trong DOM.', 'Nhãn văn bản có dấu <, > và & của danh mục.', () => {
      const { document } = parseHTML('<div id="evidence"></div>');
      const value = 'Resin <catalog-note> & Figure';
      const element = setText(document.querySelector('#evidence'), value);
      return { pass: element.textContent === value && element.children.length === 0,
        response: `Văn bản khớp ${element.textContent === value}; số phần tử con ${element.children.length}.` };
    });
    await check('Cross-Site Request Forgery (CSRF)', 'Thay đổi hồ sơ cần Origin đúng và mã CSRF.', 'Tên hồ sơ mẫu; so sánh thiếu mã, Origin khác và yêu cầu hợp lệ.', async () => {
      const write = { method: 'PATCH', auth: first, body: { name: 'Tên kiểm chứng' } };
      const missing = await send('/api/me', { ...write, csrf: null });
      const foreign = await send('/api/me', { ...write, source: 'https://other.example.test' });
      const allowed = await send('/api/me', write);
      return { pass: missing.status === 403 && foreign.status === 403 && allowed.status === 200,
        response: `Thiếu mã ${missing.status}; Origin khác ${foreign.status}; hợp lệ ${allowed.status}.` };
    });
    await check('Brute Force', 'Kiểm chứng giới hạn của bộ đếm đăng nhập và thời điểm mở lại.', `Gọi bộ đếm nội bộ với ${loginLimit} lượt và một lượt vượt ngưỡng.`, () => {
      let now = 1000;
      const limiter = createRateLimiter(() => now);
      const accepted = Array.from({ length: loginLimit }, () => limiter.take('fixture', loginLimit)).filter(Boolean).length;
      const denied = limiter.take('fixture', loginLimit) === null;
      now += rateWindow;
      const reset = Boolean(limiter.take('fixture', loginLimit));
      return { pass: accepted === loginLimit && denied && reset,
        response: `Lượt được nhận ${accepted}; vượt ngưỡng bị chặn ${denied}; hết cửa sổ được nhận ${reset}.` };
    });
    await check('Password Hashing', 'Kiểm chứng hash có salt riêng và xác minh bằng scrypt.', 'Hai tài khoản mẫu cùng mật khẩu tạo ngẫu nhiên trong RAM.', async () => {
      const one = await db.get('SELECT password_hash FROM users WHERE email = ?', primary);
      const two = await db.get('SELECT password_hash FROM users WHERE email = ?', secondary);
      const different = one.password_hash.split(':')[0] !== two.password_hash.split(':')[0];
      const verified = await verifyPassword(password, one.password_hash);
      const plaintext = one.password_hash === password || two.password_hash === password;
      return { pass: different && verified && !plaintext,
        response: `Salt khác nhau ${different}; xác minh thành công ${verified}; có lưu bản rõ ${plaintext}.` };
    });
    await check('Role-Based Access Control (RBAC)', 'Kiểm chứng API quản trị yêu cầu đúng vai trò.', 'Một yêu cầu không đăng nhập và một yêu cầu từ thành viên mẫu.', async () => {
      const anonymous = await send('/api/admin/users');
      const member = await send('/api/admin/users', { auth: first });
      return { pass: anonymous.status === 401 && member.status === 403,
        response: `Khách ${anonymous.status}; thành viên ${member.status}.` };
    });
    await check('Session Security', 'Kiểm chứng đăng xuất xóa hiệu lực phiên trên máy chủ.', 'Tạo một phiên riêng, đăng xuất và kiểm tra lại trạng thái.', async () => {
      const login = await send('/api/login', { method: 'POST', body: { email: primary, password } });
      const cookie = login.headers['set-cookie'][0].split(';')[0];
      const before = await send('/api/me', { auth: { cookie } });
      const logout = await send('/api/logout', { method: 'POST', auth: { cookie, csrf: before.data.csrf } });
      const after = await send('/api/me', { auth: { cookie } });
      return { pass: before.status === 200 && logout.status === 200 && after.status === 401,
        response: `Trước ${before.status}; đăng xuất ${logout.status}; phiên sau đăng xuất ${after.status}.` };
    });
    await check('Cookie Security', 'Kiểm chứng thuộc tính phiên ở cấu hình HTTPS.', 'Chỉ đọc cờ Set-Cookie và header từ phản hồi của fixture.', () => {
      const [nameValue, ...flags] = loginHeaders['set-cookie'][0].split(/;\s*/);
      const observed = flags.filter((flag) => ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/'].includes(flag));
      const host = nameValue.startsWith('__Host-') && !flags.some((flag) => /^Domain=/i.test(flag));
      const hsts = /^max-age=\d+/.test(loginHeaders['strict-transport-security'] || '');
      const csp = loginHeaders['content-security-policy']?.includes("script-src 'self'") === true;
      return { pass: observed.length === 4 && host && hsts && csp,
        response: `${observed.join(', ')}; __Host hợp lệ ${host}; HSTS ${hsts}; CSP ${csp}.` };
    });
    await check('Insecure Direct Object References (IDOR)', 'Kiểm chứng API chỉ trả đơn cho chủ sở hữu.', 'Tài khoản A đặt đơn COD mẫu; A và B truy vấn cùng mã đơn.', async () => {
      const created = await send('/api/shop/orders', { method: 'POST', auth: first, body: {
        name: 'Khách mẫu', phone: '0900000000', address: 'Địa chỉ kiểm chứng', method: 'COD', requestKey: randomUUID(),
        items: [{ id: 1, quantity: 1 }],
      } });
      const path = `/api/shop/order?id=${created.data.id}`;
      const owner = await send(path, { auth: first });
      const other = await send(path, { auth: second });
      return { pass: created.status === 200 && owner.status === 200 && other.status === 404 && !other.data.order,
        response: `Tạo đơn ${created.status}; chủ đơn ${owner.status}; tài khoản khác ${other.status}.` };
    });
    await check('Input Validation', 'Kiểm chứng API kiểm tra kiểu và phạm vi của số lượng.', 'Giỏ mẫu với số lượng bằng 0 và một giỏ hợp lệ.', async () => {
      const quote = (quantity) => send('/api/shop/quote', { method: 'POST', body: { items: [{ id: 1, quantity }] } });
      const invalid = await quote(0);
      const valid = await quote(1);
      return { pass: invalid.status === 400 && valid.status === 200 && valid.data.total > 0,
        response: `Số lượng 0 trả ${invalid.status}; số lượng 1 trả ${valid.status}.` };
    });
    return { environment: 'SQLite :memory: · HTTP nội bộ · cấu hình Origin HTTPS cho kiểm chứng cookie', results };
  } finally {
    if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await db.close();
  }
}
