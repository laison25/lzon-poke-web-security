import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { accountSecurity, authConfig } from './account-security.mjs';
import { orderMonitor } from './monitor.mjs';
import { imageRoutes } from './images.mjs';
import { initializeShop, shopRoutes } from './shop.mjs';
import { digest, hashPassword, normalizeEmail, normalizeName, randomToken,
  validEmail, validName, validPassword, verifyPassword } from './store.mjs';
import { openDatabase, writeAudit } from './db.mjs';
import { createRateLimiter, loginLimit } from './rate-limit.mjs';

const sessionLifetime = 8 * 60 * 60 * 1000;
const publicColumns = 'id, name, email, role, active, created_at';
const assets = new Map([
  ['/account', ['index.html', 'text/html']],
  ...['/', '/product', '/cart', '/checkout', '/orders', '/order', '/wishlist', '/shop-admin'].map((path) => [path, ['shop.html', 'text/html']]),
  ['/shop.css', ['shop.css', 'text/css']],
  ['/admin.js', ['admin.js', 'text/javascript']],
  ['/shop.js', ['shop.js', 'text/javascript']],
  ['/support.js', ['support.js', 'text/javascript']],
  ['/insights.js', ['insights.js', 'text/javascript']],
  ['/app.css', ['app.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/dom-text.js', ['dom-text.js', 'text/javascript']],
].map(([url, [file, type]]) => [url, [type, readFileSync(new URL(`./public/${file}`, import.meta.url))]]));
for (const image of ['logo.webp', 'main-banner.jpg', 'login-lzon-poke.webp', 'login-lzon-poke-portrait.webp']) {
  assets.set(`/shop-images/${image}`, [image.endsWith('.webp') ? 'image/webp' : 'image/jpeg',
    readFileSync(new URL(`./public/shop-images/${image}`, import.meta.url))]);
}
const publicRoutes = new Set(['/api/images', '/api/forgot-password', '/api/reset-password', '/api/register', '/api/login', '/api/shop/products', '/api/shop/product', '/api/shop/quote', '/api/shop/support']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fail(status, message) {
  throw new HttpError(status, message);
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    fail(415, 'Yêu cầu phải gửi dữ liệu JSON.');
  }
  const chunks = [];
  let size = 0;
  // Keep the connection available to send the 413 response before closing it.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32 * 1024) fail(413, 'Dữ liệu gửi lên quá lớn.');
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'Dữ liệu JSON không hợp lệ.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Dữ liệu không hợp lệ.');
  return value;
}

function sameToken(left, right) {
  return typeof left === 'string' && /^[\w-]{43}$/.test(left) &&
    timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function browserName(agent = '') {
  if (/\b(?:Edg|EdgA|EdgiOS)\//.test(agent)) return 'Microsoft Edge';
  if (/\b(?:OPR|Opera)\//.test(agent)) return 'Opera';
  if (/\b(?:Chrome|CriOS)\//.test(agent)) return 'Chrome';
  if (/\b(?:Firefox|FxiOS)\//.test(agent)) return 'Firefox';
  if (/\bSafari\//.test(agent)) return 'Safari';
  return 'Không xác định';
}

const sessionReference = (storedId) => digest(`session-reference:${storedId}`);

export async function createApp({ db, origin, diagnostics = true, gemini = {}, auth = {} }) {
  await initializeShop(db);
  const expectedUrl = new URL(origin);
  const secureCookie = expectedUrl.protocol === 'https:';
  const cookieName = secureCookie ? '__Host-vilock' : 'vilock';
  const attempts = createRateLimiter();
  let hashing = 0;
  let diagnosticRunning = false;
  let nextDiagnosticAt = 0;
  const cookie = (value, age) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secureCookie ? '; Secure' : ''}`;

  const cleanup = setInterval(async () => {
    const now = Date.now();
    attempts.prune();
    try {
      await db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
      await db.run('DELETE FROM password_resets WHERE expires_at <= ?', now);
      await db.run('DELETE FROM authenticators WHERE enabled = 0 AND expires_at <= ?', now);
    }
    catch (error) { console.error('Session cleanup failed', error.code || error.name); }
  }, 60_000).unref();

  function limit(key, maximum) {
    const release = attempts.take(key, maximum);
    if (!release) fail(429, 'Quá nhiều yêu cầu. Vui lòng thử lại sau.');
    return release;
  }

  async function passwordWork(operation) {
    if (hashing >= 3) fail(503, 'Máy chủ đang bận. Vui lòng thử lại sau.');
    hashing += 1;
    try {
      return await operation();
    } finally {
      hashing -= 1;
    }
  }

  const deps = { origin: expectedUrl.origin, fail, readJson, requireSession, limit, passwordWork, auth };
  const security = accountSecurity(db, auth, deps);
  const monitor = orderMonitor(db, deps);
  const routes = new Map([
    ...security.routes,
    ...monitor.routes,
    ...imageRoutes(db, deps),
    ...shopRoutes(db, { ...deps, gemini, publishOrder: monitor.publishOrder }),
    ['POST /api/register', async ({ req }) => {
      limit(`register:${req.socket.remoteAddress}`, 24);
      const body = await readJson(req);
      const name = normalizeName(body.name);
      const email = normalizeEmail(body.email);
      if (!validName(name) || !validEmail(email)) fail(400, 'Họ tên hoặc email không hợp lệ.');
      if (!validPassword(body.password)) fail(400, 'Mật khẩu phải có từ 15 đến 128 ký tự.');
      const hash = await passwordWork(() => hashPassword(body.password));
      // Keep the response identical for existing and new addresses.
      await db.transaction(async () => {
        const result = await db.run(`INSERT INTO users (name, email, password_hash, role, created_at)
          VALUES (?, ?, ?, 'member', ?) ON CONFLICT(email) DO NOTHING`, name, email, hash, Date.now());
        if (result.changes) await writeAudit(db, 'registered', email, email);
      });
      return { message: 'Nếu email có thể đăng ký, tài khoản đã được tạo. Bạn có thể thử đăng nhập.' };
    }],
    ['POST /api/login', async ({ req, res, sessionId }) => {
      const releaseTransport = limit(`login-transport:${req.socket.remoteAddress}`, 120);
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      if (!validEmail(email) || typeof body.password !== 'string' || [...body.password].length > 128) {
        fail(401, 'Email hoặc mật khẩu không đúng, hoặc tài khoản đã bị khóa.');
      }
      const releaseAccount = limit(`login-account:${email}`, loginLimit);
      const user = await db.get('SELECT id, email, password_hash FROM users WHERE email = ?', email);
      const matches = await passwordWork(() => verifyPassword(body.password, user?.password_hash));
      const token = randomToken();
      const allowed = await db.transaction(async () => {
        const current = user && await db.get('SELECT active, password_hash FROM users WHERE id = ?', user.id);
        if (!matches || !current?.active || current.password_hash !== user.password_hash) {
          await writeAudit(db, 'login_failed', null, user?.email);
          return false;
        }
        const second = await security.verifyLogin(user, body.code);
        if (second !== true) return second;
        if (sessionId) await db.run('DELETE FROM sessions WHERE id = ?', sessionId);
        await db.run('INSERT INTO sessions (id, user_id, csrf_token, expires_at, browser) VALUES (?, ?, ?, ?, ?)', digest(token), user.id, randomToken(), Date.now() + sessionLifetime, browserName(req.headers['user-agent']));
        await writeAudit(db, 'login', user.email, user.email);
        return true;
      });
      if (!allowed) fail(401, 'Thông tin đăng nhập hoặc mã xác thực không đúng, hoặc tài khoản đã bị khóa.');
      if (allowed === 'challenge') {
        releaseAccount();
        releaseTransport();
        return { requiresOtp: true };
      }
      // Successful requests do not consume the failed-attempt allowance.
      releaseAccount();
      releaseTransport();
      res.setHeader('Set-Cookie', cookie(token, sessionLifetime / 1000));
      return { ok: true };
    }],
    ['GET /api/me', ({ user, csrf }) => ({ user, csrf })],
    ['GET /api/me/security', async ({ user, sessionId }) => {
      const sessions = (await activeSessions(user.id)).map(({ id, expires_at, browser }) => ({
        reference: sessionReference(id), current: id === sessionId, browser,
        created_at: expires_at - sessionLifetime, expires_at,
      }));
      const events = await db.all(`SELECT event, created_at FROM audit
        WHERE actor = ? OR target = ? ORDER BY id DESC LIMIT 30`, user.email, user.email);
      const lastLogin = (await db.get("SELECT created_at FROM audit WHERE actor = ? AND event = 'login' ORDER BY id DESC LIMIT 1", user.email))?.created_at ?? null;
      return { sessions, events, lastLogin };
    }],
    ['DELETE /api/me/sessions', async ({ req, user, sessionId }) => {
      const { reference } = await readJson(req);
      if (typeof reference !== 'string' || !/^[a-f0-9]{64}$/.test(reference)) fail(400, 'Mã phiên không hợp lệ.');
      await db.transaction(async () => {
        await requireSession(sessionId);
        const target = (await activeSessions(user.id)).find(({ id }) => sessionReference(id) === reference);
        if (!target) fail(404, 'Phiên này đã kết thúc hoặc không tồn tại.');
        if (target.id === sessionId) fail(400, 'Dùng nút Đăng xuất để kết thúc phiên hiện tại.');
        await db.run('DELETE FROM sessions WHERE id = ? AND user_id = ?', target.id, user.id);
        await writeAudit(db, 'session_revoked', user.email, user.email);
      });
      return { message: 'Đã kết thúc phiên đăng nhập.' };
    }],
    ['POST /api/logout', async ({ user, res, sessionId }) => {
      await db.transaction(async () => {
        await db.run('DELETE FROM sessions WHERE id = ?', sessionId);
        await writeAudit(db, 'logout', user.email, user.email);
      });
      res.setHeader('Set-Cookie', cookie('', 0));
      return { ok: true };
    }],
    ['PATCH /api/me', async ({ req, user, sessionId }) => {
      const name = normalizeName((await readJson(req)).name);
      if (!validName(name)) fail(400, 'Họ tên phải có từ 2 đến 80 ký tự hợp lệ.');
      await db.transaction(async () => {
        await requireSession(sessionId);
        await db.run('UPDATE users SET name = ? WHERE id = ?', name, user.id);
        await writeAudit(db, 'profile_updated', user.email, user.email);
      });
      return { message: 'Đã lưu hồ sơ.' };
    }],
    ['POST /api/password', async ({ req, res, user, sessionId }) => {
      limit(`password:${user.id}`, 8);
      const { currentPassword, password } = await readJson(req);
      if (!validPassword(currentPassword) || !validPassword(password)) {
        fail(400, 'Mật khẩu phải có từ 15 đến 128 ký tự.');
      }
      if (password === currentPassword) fail(400, 'Mật khẩu mới phải khác mật khẩu hiện tại.');
      const { password_hash: previousHash } = await db.get('SELECT password_hash FROM users WHERE id = ?', user.id);
      const nextHash = await passwordWork(async () => {
        if (!await verifyPassword(currentPassword, previousHash)) fail(400, 'Mật khẩu hiện tại không đúng.');
        return hashPassword(password);
      });
      await db.transaction(async () => {
        await requireSession(sessionId);
        const result = await db.run('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?', nextHash, user.id, previousHash);
        if (!result.changes) fail(409, 'Mật khẩu đã thay đổi. Hãy đăng nhập lại.');
        await db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
        await db.run('DELETE FROM password_resets WHERE user_id = ?', user.id);
        await writeAudit(db, 'password_changed', user.email, user.email);
      });
      res.setHeader('Set-Cookie', cookie('', 0));
      return { message: 'Đã đổi mật khẩu. Hãy đăng nhập lại.' };
    }],
    ['GET /api/admin/users', async ({ url }) => {
      const search = (url.searchParams.get('q') || '').trim().slice(0, 100);
      const role = url.searchParams.get('role') || '';
      const status = url.searchParams.get('status') || '';
      const page = Math.min(1_000_000, Math.max(1, Number.parseInt(url.searchParams.get('page'), 10) || 1));
      if (!['', 'member', 'admin'].includes(role) || !['', 'active', 'disabled'].includes(status)) {
        fail(400, 'Bộ lọc không hợp lệ.');
      }
      const filter = `WHERE (instr(fold_search(name), fold_search(?)) > 0 OR instr(email, lower(?)) > 0 OR ? = '')
        AND (? = '' OR role = ?) AND (? = '' OR active = ?)`;
      const params = [search, search, search, role, role, status, status === 'active' ? 1 : 0];
      const { total } = await db.get(`SELECT count(*) AS total FROM users ${filter}`, ...params);
      const users = await db.all(`SELECT ${publicColumns} FROM users ${filter} ORDER BY id DESC LIMIT 10 OFFSET ?`, ...params, (page - 1) * 10);
      const stats = await db.get(`SELECT count(*) AS total, count(CASE WHEN active = 1 THEN 1 END) AS active,
        count(CASE WHEN role = 'admin' THEN 1 END) AS admins FROM users`);
      return { users, total, page, stats };
    }],
    ['PATCH /api/admin/users', async ({ req, user, sessionId }) => {
      const { id, role, active } = await readJson(req);
      if (!Number.isSafeInteger(id) || !['member', 'admin'].includes(role) || typeof active !== 'boolean') {
        fail(400, 'Dữ liệu tài khoản không hợp lệ.');
      }
      if (id === user.id) fail(400, 'Bạn không thể đổi quyền hoặc trạng thái của chính mình.');
      await db.transaction(async () => {
        if ((await requireSession(sessionId)).user.role !== 'admin') fail(403, 'Khu vực này dành cho quản trị viên.');
        const target = await db.get('SELECT email, role, active FROM users WHERE id = ?', id);
        if (!target) fail(404, 'Không tìm thấy tài khoản.');
        if (target.role === role && target.active === Number(active)) return;
        await db.run('UPDATE users SET role = ?, active = ? WHERE id = ?', role, Number(active), id);
        await db.run('DELETE FROM sessions WHERE user_id = ?', id);
        await db.run('DELETE FROM password_resets WHERE user_id = ?', id);
        if (target.role !== role) await writeAudit(db, role === 'admin' ? 'role_admin' : 'role_member', user.email, target.email);
        if (target.active !== Number(active)) await writeAudit(db, active ? 'account_enabled' : 'account_disabled', user.email, target.email);
      });
      return { message: 'Đã cập nhật tài khoản.' };
    }],
    ['GET /api/admin/audit', async () => ({ events: await db.all('SELECT * FROM audit ORDER BY id DESC LIMIT 50') })],
    ['GET /api/admin/security-status', async () => {
      const now = Date.now();
      const [activeSessionsRow, failedLoginsRow, lockedAccountsRow, totalAuditRow, totalUsersRow, totalProductsRow, totalOrdersRow, lastCheck] = await Promise.all([
        db.get('SELECT count(*) AS count FROM sessions WHERE expires_at > ?', now),
        db.get("SELECT count(*) AS count FROM audit WHERE event = 'login_failed'"),
        db.get('SELECT count(*) AS count FROM users WHERE active = 0'),
        db.get('SELECT count(*) AS count FROM audit'),
        db.get('SELECT count(*) AS count FROM users'),
        db.get('SELECT count(*) AS count FROM products WHERE archived = 0'),
        db.get('SELECT count(*) AS count FROM shop_orders'),
        db.get("SELECT created_at, actor FROM audit WHERE event = 'security_checks' ORDER BY id DESC LIMIT 1"),
      ]);
      return {
        configuration: {
          database: db.engine,
          origin: expectedUrl.origin,
          https: secureCookie,
          cookieName,
          secureCookie,
          hsts: secureCookie,
          headers: [
            'Content-Security-Policy',
            'X-Frame-Options: DENY',
            'X-Content-Type-Options: nosniff',
            'Referrer-Policy: no-referrer',
            'Permissions-Policy',
            'Cross-Origin-Opener-Policy: same-origin',
            'Cross-Origin-Resource-Policy: same-origin',
            'Cache-Control: no-store',
            ...(secureCookie ? ['Strict-Transport-Security'] : []),
          ],
        },
        metrics: {
          activeSessions: activeSessionsRow.count,
          failedLogins: failedLoginsRow.count,
          lockedAccounts: lockedAccountsRow.count,
          totalAudit: totalAuditRow.count,
          totalUsers: totalUsersRow.count,
          totalProducts: totalProductsRow.count,
          totalOrders: totalOrdersRow.count,
          lastCheck: lastCheck || null,
        },
      };
    }],
    ...(diagnostics ? [['POST /api/admin/security-checks', async ({ user }) => {
      if (diagnosticRunning || performance.now() < nextDiagnosticAt) fail(429, 'Vui lòng thử lại sau 10 giây.');
      diagnosticRunning = true;
      try {
        const { runSecurityChecks } = await import('./security-suite.mjs');
        const report = await runSecurityChecks();
        await writeAudit(db, 'security_checks', user.email);
        return { ...report, configuration: { database: db.engine, origin: expectedUrl.origin, https: secureCookie, cookieName, secureCookie } };
      } finally {
        diagnosticRunning = false;
        nextDiagnosticAt = performance.now() + 10_000;
      }
    }]] : []),
  ]);

  function activeSessions(userId) {
    return db.all('SELECT id, expires_at, browser FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY expires_at DESC', userId, Date.now());
  }

  async function requireSession(sessionId) {
    const row = sessionId && await db.get(`SELECT u.id, u.name, u.email, u.role, u.active, u.created_at, s.csrf_token
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ? AND u.active = 1`, sessionId, Date.now());
    if (!row) fail(401, 'Phiên đăng nhập đã hết hạn.');
    const { csrf_token: csrf, ...user } = row;
    return { csrf, user };
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (secureCookie) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');

    try {
      if ((req.method === 'GET' || req.method === 'HEAD') && req.url === '/healthz') {
        await db.get('SELECT 1 AS ready');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(req.method === 'GET' ? JSON.stringify({ ok: true, database: db.engine, revision: process.env.RENDER_GIT_COMMIT || null }) : undefined);
        return;
      }
      if (req.headers.host !== expectedUrl.host) fail(421, 'Tên máy chủ không hợp lệ.');
      if (!req.url.startsWith('/') || req.url.startsWith('//')) fail(400, 'Đường dẫn không hợp lệ.');
      const url = new URL(req.url, origin);
      const asset = assets.get(url.pathname);
      if (asset && (req.method === 'GET' || req.method === 'HEAD')) {
        res.setHeader('Content-Type', asset[0].startsWith('image/') ? asset[0] : `${asset[0]}; charset=utf-8`);
        res.end(req.method === 'GET' ? asset[1] : undefined);
        return;
      }

      const method = req.method === 'HEAD' && url.pathname === '/api/images' ? 'GET' : req.method;
      const route = routes.get(`${method} ${url.pathname}`);
      if (!route) fail(404, 'Không tìm thấy đường dẫn.');
      const writes = method !== 'GET';
      if (writes && req.headers.origin !== expectedUrl.origin) fail(403, 'Nguồn yêu cầu không hợp lệ.');
      const token = req.headers.cookie?.split(';').map((part) => part.trim())
        .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
      const sessionId = /^[\w-]{43}$/.test(token || '') ? digest(token) : null;
      const publicRoute = publicRoutes.has(url.pathname);
      const session = publicRoute ? {} : await requireSession(sessionId);
      if (!publicRoute && writes && !sameToken(req.headers['x-csrf-token'], session.csrf)) {
        fail(403, 'Yêu cầu bị từ chối. Hãy tải lại trang và thử lại.');
      }
      if (url.pathname.startsWith('/api/admin/') && session.user.role !== 'admin') {
        fail(403, 'Khu vực này dành cho quản trị viên.');
      }
      const result = await route({ req, res, url, sessionId, ...session });
      if (res.headersSent) return;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(result));
    } catch (error) {
      if (!(error instanceof HttpError)) console.error('Request error', error.code || error.name);
      res.statusCode = error instanceof HttpError ? error.status : 500;
      if (!req.complete) res.setHeader('Connection', 'close');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ message: error instanceof HttpError ? error.message : 'Máy chủ gặp lỗi. Vui lòng thử lại.' }));
    }
  });
  server.on('close', () => clearInterval(cleanup));
  server.closeStreams = monitor.closeStreams;
  return server;
}

class ConfigError extends Error {}

export function runtimeConfig(env) {
  const port = Number(env.PORT || 3000);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new ConfigError('Invalid PORT');
  const hosted = env.RENDER === 'true' || env.NODE_ENV === 'production';
  const origin = env.APP_ORIGIN || env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${port}`;
  let url;
  try { url = new URL(origin); } catch { throw new ConfigError('Invalid APP_ORIGIN'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin.replace(/\/$/, '')) throw new ConfigError('Invalid APP_ORIGIN');
  if (hosted && url.protocol !== 'https:') throw new ConfigError('Production requires an HTTPS origin');
  if (hosted && !env.DATABASE_URL) throw new ConfigError('Production requires DATABASE_URL');
  return { port, origin: url.origin };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { port, origin } = runtimeConfig(process.env);
    const db = await openDatabase();
    const server = await createApp({ db, origin, auth: authConfig(process.env, db.engine), gemini: { key: process.env.GEMINI_API_KEY?.trim(), model: process.env.GEMINI_MODEL } });
    server.listen(port, '0.0.0.0', () => console.log(`Lzon Poke · ${origin}`));
    process.once('SIGTERM', () => { server.closeStreams(); server.close(() => { void db.close(); }); });
  } catch (error) {
    console.error('Could not start application', error instanceof ConfigError ? error.message : (error.code || error.name));
    process.exitCode = 1;
  }
}
