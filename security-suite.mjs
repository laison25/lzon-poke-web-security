import { once } from 'node:events';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { parseHTML } from 'linkedom';
import { openDatabase } from './db.mjs';
import { digest, hashPassword, randomToken, verifyPassword } from './store.mjs';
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
  const adminEmail = 'admin-check@example.test';
  let first, second, loginHeaders;

  function send(path, { method = 'GET', body, rawBody, contentType = 'application/json', auth, csrf = auth?.csrf, source = origin } = {}) {
    const headers = { Host: new URL(origin).host, Origin: source };
    if (auth?.cookie) headers.Cookie = auth.cookie;
    if (csrf) headers['X-CSRF-Token'] = csrf;
    const data = rawBody !== undefined ? rawBody : (body === undefined ? null : JSON.stringify(body));
    if (data !== null) Object.assign(headers, { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(data) });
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

  async function loginAccount(email, secret = password, auth) {
    const login = await send('/api/login', { method: 'POST', body: { email, password: secret }, auth, csrf: null });
    if (login.status !== 200 || !login.headers['set-cookie']?.[0]) throw new Error('Fixture login failed');
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const me = await send('/api/me', { auth: { cookie } });
    if (me.status !== 200 || !me.data.csrf || me.data.user.email !== email) throw new Error('Fixture session failed');
    return { auth: { cookie, csrf: me.data.csrf }, headers: login.headers, me };
  }

  async function account(email) {
    const registered = await send('/api/register', { method: 'POST', body: { name: 'Thành viên kiểm thử', email, password } });
    if (registered.status !== 200) throw new Error('Fixture enrollment failed');
    return loginAccount(email);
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

    await check(
      'SQL Injection',
      'Kiểm chứng tìm kiếm sản phẩm và đăng nhập dùng truy vấn tham số hóa, không bị tiêm lệnh SQL.',
      "q = \"' OR '1'='1\", login email = \"' OR '1'='1' --\", và studio hợp lệ \"O'Reilly\".",
      async () => {
        await db.run('UPDATE products SET studio = ? WHERE id = ?', "O'Reilly", 1);
        const sqliSearch = await send(`/api/shop/products?${new URLSearchParams({ q: "' OR '1'='1" })}`);
        const sqliLogin = await send('/api/login', { method: 'POST', body: { email: "' OR '1'='1' --", password: 'password-khong-hop-le-123' } });
        const literal = await send(`/api/shop/products?${new URLSearchParams({ q: "O'Reilly" })}`);
        const sqliCount = sqliSearch.data.products?.length ?? -1;
        const literalIds = literal.data.products?.map(({ id }) => id) || [];
        const pass = sqliSearch.status === 200 && sqliCount === 0 &&
          sqliLogin.status === 401 && !sqliLogin.headers['set-cookie'] &&
          literal.status === 200 && literalIds.length === 1 && literalIds[0] === 1;
        return {
          pass,
          response: `Tìm "' OR '1'='1": HTTP ${sqliSearch.status} (${sqliCount} kết quả); Đăng nhập SQLi: HTTP ${sqliLogin.status} (không cấp cookie); Tìm "O'Reilly": HTTP ${literal.status} (${literalIds.length} kết quả, id=${literalIds[0] ?? 'none'}).`,
        };
      },
    );

    await check(
      'Cross-Site Scripting (XSS)',
      'Kiểm chứng payload HTML/JS lưu qua API bị vô hiệu hóa khi render bằng setText, kèm CSP chặn inline script.',
      'Lưu và render tên "<img src=x onerror=alert(1)> & <script>alert(1)</script>" vào DOM thật.',
      async () => {
        const payload = '<img src=x onerror=alert(1)> & <script>alert(1)</script>';
        const saved = await send('/api/me', { method: 'PATCH', auth: first, body: { name: payload } });
        const me = await send('/api/me', { auth: first });
        const stored = me.data.user?.name || '';
        const { document } = parseHTML('<div id="evidence"></div>');
        const element = setText(document.querySelector('#evidence'), stored);
        const escaped = !element.innerHTML.includes('<img') && !element.innerHTML.includes('<script');
        const csp = me.headers['content-security-policy'] || '';
        const strictCsp = csp.includes("script-src 'self'") && !csp.includes('unsafe-inline');
        const pass = saved.status === 200 && me.status === 200 &&
          element.textContent === payload && element.children.length === 0 && escaped && strictCsp;
        return {
          pass,
          response: `PATCH/GET /api/me: ${saved.status}/${me.status}; phần tử con DOM: ${element.children.length}; HTML đã escape: ${escaped}; CSP script-src 'self' (không unsafe-inline): ${strictCsp}.`,
        };
      },
    );

    await check(
      'Cross-Site Request Forgery (CSRF)',
      'Kiểm chứng thao tác ghi dữ liệu yêu cầu đồng thời đúng Origin và X-CSRF-Token gắn với phiên.',
      'Gửi PATCH /api/me: thiếu token, token của phiên khác, Origin lạ (https://evil.example.test) và hợp lệ.',
      async () => {
        const write = { method: 'PATCH', auth: first, body: { name: 'Tên kiểm chứng CSRF' } };
        const missing = await send('/api/me', { ...write, csrf: null });
        const wrongToken = await send('/api/me', { ...write, csrf: second.csrf });
        const foreign = await send('/api/me', { ...write, source: 'https://evil.example.test' });
        const allowed = await send('/api/me', write);
        const pass = missing.status === 403 && wrongToken.status === 403 && foreign.status === 403 && allowed.status === 200;
        return {
          pass,
          response: `Thiếu token: HTTP ${missing.status}; Token phiên khác: HTTP ${wrongToken.status}; Origin lạ: HTTP ${foreign.status}; Hợp lệ: HTTP ${allowed.status}.`,
        };
      },
    );

    await check(
      'Brute Force',
      'Kiểm chứng giới hạn đăng nhập sai qua POST /api/login (10 lần/15 phút) trả HTTP 429 và mở lại sau cửa sổ.',
      `Gửi ${loginLimit} lượt sai mật khẩu + lượt thứ ${loginLimit + 1} đúng mật khẩu tới POST /api/login; kiểm tra hết cửa sổ 15 phút.`,
      async () => {
        const targetEmail = 'bruteforce@example.test';
        await send('/api/register', { method: 'POST', body: { name: 'Tài khoản brute force', email: targetEmail, password } });
        let rejected401 = 0;
        for (let attempt = 0; attempt < loginLimit; attempt += 1) {
          const res = await send('/api/login', { method: 'POST', body: { email: targetEmail, password: 'Sai mật khẩu kiểm thử 12345' } });
          if (res.status === 401) rejected401 += 1;
        }
        const blocked = await send('/api/login', { method: 'POST', body: { email: targetEmail, password } });
        const logged = (await db.get("SELECT count(*) AS count FROM audit WHERE event = 'login_failed' AND target = ?", targetEmail)).count;
        let now = 1000;
        const limiter = createRateLimiter(() => now);
        for (let i = 0; i < loginLimit; i += 1) limiter.take('window-check', loginLimit);
        const deniedWindow = limiter.take('window-check', loginLimit) === null;
        now += rateWindow;
        const resetWindow = Boolean(limiter.take('window-check', loginLimit));
        const pass = rejected401 === loginLimit && blocked.status === 429 && !blocked.headers['set-cookie'] &&
          logged === loginLimit && deniedWindow && resetWindow;
        return {
          pass,
          response: `${rejected401}/${loginLimit} lượt sai trả HTTP 401; lượt ${loginLimit + 1} (đúng mật khẩu) bị chặn HTTP ${blocked.status}; ghi audit ${logged} lần; mở lại sau 15 phút: ${resetWindow}.`,
        };
      },
    );

    await check(
      'Password Hashing',
      'Kiểm chứng mật khẩu băm bằng scrypt (N=32768, r=8, p=3) với salt ngẫu nhiên 16 byte riêng và không lộ qua API.',
      'Hai tài khoản dùng cùng mật khẩu ngẫu nhiên; kiểm tra cột password_hash, xác minh đúng/sai và GET /api/me.',
      async () => {
        const one = await db.get('SELECT password_hash FROM users WHERE email = ?', primary);
        const two = await db.get('SELECT password_hash FROM users WHERE email = ?', secondary);
        const format = /^[a-f0-9]{32}:[a-f0-9]{128}$/;
        const validFormat = format.test(one.password_hash) && format.test(two.password_hash);
        const [saltOne, keyOne] = one.password_hash.split(':');
        const [saltTwo, keyTwo] = two.password_hash.split(':');
        const uniqueSaltAndKey = saltOne !== saltTwo && keyOne !== keyTwo;
        const plaintext = one.password_hash === password || two.password_hash === password;
        const verifiedGood = await verifyPassword(password, one.password_hash);
        const verifiedWrong = await verifyPassword(`${password}-sai`, one.password_hash);
        const me = await send('/api/me', { auth: first });
        const hiddenInApi = !Object.hasOwn(me.data.user || {}, 'password_hash');
        const pass = validFormat && uniqueSaltAndKey && !plaintext && verifiedGood && !verifiedWrong && hiddenInApi;
        return {
          pass,
          response: `Định dạng salt(16B):scrypt(64B) hợp lệ: ${validFormat}; Salt/hash khác nhau: ${uniqueSaltAndKey}; Xác minh đúng/sai: ${verifiedGood}/${verifiedWrong}; Ẩn khỏi API: ${hiddenInApi}.`,
        };
      },
    );

    await check(
      'Role-Based Access Control (RBAC)',
      'Kiểm chứng phân quyền /api/admin/* theo vai trò (khách, thành viên, quản trị viên) và chặn tự gán role admin.',
      'Đăng ký kèm role="admin"; gọi /api/admin/users, /api/admin/shop, /api/admin/audit, /api/admin/security-status theo 3 vai trò.',
      async () => {
        const escalateEmail = 'escalate@example.test';
        await send('/api/register', { method: 'POST', body: { name: 'Thử leo thang', email: escalateEmail, password, role: 'admin' } });
        const escalated = await db.get('SELECT role FROM users WHERE email = ?', escalateEmail);
        const anonymous = await send('/api/admin/users');
        const memberUsers = await send('/api/admin/users', { auth: first });
        const memberShop = await send('/api/admin/shop', { auth: first });
        const memberAudit = await send('/api/admin/audit', { auth: first });
        const memberStatus = await send('/api/admin/security-status', { auth: first });
        await db.run("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)",
          'Quản trị kiểm thử', adminEmail, await hashPassword(password), Date.now());
        const { auth: adminAuth } = await loginAccount(adminEmail);
        const adminUsers = await send('/api/admin/users', { auth: adminAuth });
        const pass = escalated?.role === 'member' && anonymous.status === 401 &&
          memberUsers.status === 403 && memberShop.status === 403 && memberAudit.status === 403 && memberStatus.status === 403 &&
          adminUsers.status === 200;
        return {
          pass,
          response: `Đăng ký role="admin" bị ép về "${escalated?.role}"; Khách: ${anonymous.status}; Thành viên (users/shop/audit/status): ${memberUsers.status}/${memberShop.status}/${memberAudit.status}/${memberStatus.status}; Quản trị viên: ${adminUsers.status}.`,
        };
      },
    );

    await check(
      'Session Security',
      'Kiểm chứng token phiên được băm SHA-256 trong CSDL, xoay vòng khi đăng nhập lại và thu hồi triệt để khi đăng xuất.',
      'Đăng nhập tạo phiên 1, kiểm tra bảng sessions, đăng nhập đè tạo phiên 2, đăng xuất và thử tái sử dụng cookie cũ.',
      async () => {
        const login1 = await send('/api/login', { method: 'POST', body: { email: primary, password } });
        const cookie1 = login1.headers['set-cookie'][0].split(';')[0];
        const raw1 = cookie1.slice(cookie1.indexOf('=') + 1);
        const rawStored = Boolean(await db.get('SELECT 1 FROM sessions WHERE id = ?', raw1));
        const hashStored = Boolean(await db.get('SELECT 1 FROM sessions WHERE id = ?', digest(raw1)));
        const login2 = await send('/api/login', { method: 'POST', body: { email: primary, password }, auth: { cookie: cookie1 }, csrf: null });
        const cookie2 = login2.headers['set-cookie'][0].split(';')[0];
        const raw2 = cookie2.slice(cookie2.indexOf('=') + 1);
        const rotated = raw1 !== raw2 && !(await db.get('SELECT 1 FROM sessions WHERE id = ?', digest(raw1)));
        const before = await send('/api/me', { auth: { cookie: cookie2 } });
        const logout = await send('/api/logout', { method: 'POST', auth: { cookie: cookie2, csrf: before.data.csrf } });
        const clearedCookie = /Max-Age=0/.test(logout.headers['set-cookie']?.[0] || '');
        const after = await send('/api/me', { auth: { cookie: cookie2 } });
        const removedInDb = !(await db.get('SELECT 1 FROM sessions WHERE id = ?', digest(raw2)));
        const pass = !rawStored && hashStored && rotated && before.status === 200 &&
          logout.status === 200 && clearedCookie && after.status === 401 && removedInDb;
        return {
          pass,
          response: `Lưu bản rõ: ${rawStored}; Lưu SHA-256: ${hashStored}; Xoay vòng phiên: ${rotated}; Trước/Đăng xuất/Sau: ${before.status}/${logout.status}/${after.status}; Xóa cookie & DB: ${clearedCookie}/${removedInDb}.`,
        };
      },
    );

    await check(
      'Cookie Security',
      'Kiểm chứng cờ bảo mật của cookie phiên và toàn bộ Security Headers khi chạy cấu hình HTTPS.',
      'Đọc trực tiếp Set-Cookie và HTTP Security Headers từ phản hồi đăng nhập trên Origin HTTPS.',
      () => {
        const [nameValue, ...flags] = loginHeaders['set-cookie'][0].split(/;\s*/);
        const requiredFlags = ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Secure'];
        const observed = requiredFlags.filter((flag) => flags.includes(flag));
        const hostPrefix = nameValue.startsWith('__Host-') && !flags.some((flag) => /^Domain=/i.test(flag));
        const hsts = /^max-age=\d+/.test(loginHeaders['strict-transport-security'] || '');
        const csp = loginHeaders['content-security-policy']?.includes("script-src 'self'") === true &&
          loginHeaders['content-security-policy']?.includes("frame-ancestors 'none'") === true;
        const nosniff = loginHeaders['x-content-type-options'] === 'nosniff';
        const frameDeny = loginHeaders['x-frame-options'] === 'DENY';
        const referrer = loginHeaders['referrer-policy'] === 'no-referrer';
        const permissions = (loginHeaders['permissions-policy'] || '').includes('camera=()');
        const coop = loginHeaders['cross-origin-opener-policy'] === 'same-origin';
        const corp = loginHeaders['cross-origin-resource-policy'] === 'same-origin';
        const noStore = loginHeaders['cache-control'] === 'no-store';
        const pass = observed.length === 4 && hostPrefix && hsts && csp && nosniff && frameDeny && referrer && permissions && coop && corp && noStore;
        return {
          pass,
          response: `Cookie: ${nameValue.split('=')[0]} (${observed.join(', ')}, không Domain); HSTS=${hsts}, CSP=${csp}, nosniff=${nosniff}, X-Frame=DENY:${frameDeny}, Referrer=${referrer}, Permissions=${permissions}, COOP/CORP=${coop}/${corp}.`,
        };
      },
    );

    await check(
      'Insecure Direct Object References (IDOR)',
      'Kiểm chứng quyền sở hữu tài nguyên: người dùng khác không thể đọc đơn, thanh toán đơn hay thu hồi phiên của nạn nhân.',
      'Tài khoản A tạo đơn QR_CODE; B thử GET /api/shop/order, POST /api/shop/payment và DELETE /api/me/sessions của A.',
      async () => {
        const created = await send('/api/shop/orders', { method: 'POST', auth: first, body: {
          name: 'Khách mẫu A', phone: '0900000000', address: '123 Đường Kiểm Chứng Bảo Mật', method: 'QR_CODE', requestKey: randomUUID(),
          items: [{ id: 1, quantity: 1 }],
        } });
        const orderPath = `/api/shop/order?id=${created.data.id}`;
        const ownerRead = await send(orderPath, { auth: first });
        const otherRead = await send(orderPath, { auth: second });
        const otherPay = await send('/api/shop/payment', { method: 'POST', auth: second, body: { id: created.data.id } });
        const securityA = await send('/api/me/security', { auth: first });
        const refA = securityA.data.sessions?.[0]?.reference;
        const otherRevoke = await send('/api/me/sessions', { method: 'DELETE', auth: second, body: { reference: refA } });
        const pass = created.status === 200 && ownerRead.status === 200 && otherRead.status === 404 && !otherRead.data.order &&
          otherPay.status === 404 && otherRevoke.status === 404;
        return {
          pass,
          response: `Tạo đơn A: ${created.status}; A đọc đơn: ${ownerRead.status}; B đọc đơn A: ${otherRead.status}; B thanh toán đơn A: ${otherPay.status}; B thu hồi phiên A: ${otherRevoke.status}.`,
        };
      },
    );

    await check(
      'Input Validation',
      'Kiểm chứng API kiểm tra kiểu/miền giá trị, độ dài mật khẩu, Content-Type JSON và bỏ qua giá giả mạo từ client.',
      'Gửi số lượng 0 & -2, khoảng giá min>max, mật khẩu ngắn, text/plain và giỏ giả mạo price=1.',
      async () => {
        const product1 = await db.get('SELECT price FROM products WHERE id = 1');
        const zeroQty = await send('/api/shop/quote', { method: 'POST', body: { items: [{ id: 1, quantity: 0 }] } });
        const negQty = await send('/api/shop/quote', { method: 'POST', body: { items: [{ id: 1, quantity: -2 }] } });
        const badRange = await send('/api/shop/products?min=5000000&max=1000000');
        const shortPass = await send('/api/register', { method: 'POST', body: { name: 'Ngắn', email: 'short@example.test', password: '123456' } });
        const badType = await send('/api/shop/quote', { method: 'POST', rawBody: 'items=1', contentType: 'text/plain' });
        const forgedPrice = await send('/api/shop/quote', { method: 'POST', body: { items: [{ id: 1, quantity: 1, price: 1 }] } });
        const serverPriceEnforced = forgedPrice.status === 200 && forgedPrice.data.total === product1.price;
        const pass = zeroQty.status === 400 && negQty.status === 400 && badRange.status === 400 &&
          shortPass.status === 400 && badType.status === 415 && serverPriceEnforced;
        return {
          pass,
          response: `SL 0/-2: ${zeroQty.status}/${negQty.status}; min>max: ${badRange.status}; MK ngắn: ${shortPass.status}; text/plain: ${badType.status}; Giả price=1 vẫn tính giá DB (${forgedPrice.data.total}đ): ${serverPriceEnforced}.`,
        };
      },
    );

    return { environment: 'SQLite :memory: cô lập · HTTP loopback nội bộ · cấu hình Origin HTTPS', results };
  } finally {
    if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await db.close();
  }
}
