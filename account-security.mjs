import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';
import { digest, hashPassword, normalizeEmail, randomToken, validEmail, validPassword, verifyPassword } from './store.mjs';
import { writeAudit } from './db.mjs';

export function authConfig(env, engine) {
  let key = env.TOTP_KEY?.trim();
  if (!key && engine === 'sqlite' && env.NODE_ENV !== 'production' && env.RENDER !== 'true') {
    const path = new URL('./data/totp.key', import.meta.url);
    mkdirSync(new URL('.', path), { recursive: true });
    try { writeFileSync(path, randomToken(), { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    key = readFileSync(path, 'utf8').trim();
  }
  if (key && !/^[\w-]{43}$/.test(key)) throw new Error('Invalid TOTP_KEY');
  const send = env.RESEND_API_KEY && env.MAIL_FROM ? async (email, link) => {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [email], subject: 'Lzon Poke · Đặt lại mật khẩu',
        text: 'Liên kết này có hiệu lực 15 phút và chỉ dùng được một lần.\n\n' + link +
          '\n\nNếu bạn không yêu cầu, hãy bỏ qua thư. Không chia sẻ liên kết này với bất kỳ ai.' }),
    });
    if (!response.ok) throw new Error('Mail provider rejected delivery');
  } : null;
  return { key, send, adminEmail: normalizeEmail(env.ADMIN_RESET_EMAIL) };
}

// Bind each encrypted secret to its owner. A database backup alone cannot generate OTPs.
function seal(key, userId, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), iv);
  cipher.setAAD(Buffer.from(String(userId)));
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function open(key, row) {
  const bytes = Buffer.from(row.sealed, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(String(row.user_id)));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
}

export function checkFactorKey(key, row) {
  if (!key || !open(key, row)) throw new Error('TOTP_KEY không khớp với tài khoản.');
}

export function accountSecurity(db, { key, send, adminEmail }, { origin, fail, requireSession, passwordWork, readJson, limit }) {
  const factor = id => db.get('SELECT * FROM authenticators WHERE user_id = ?', id);
  const canSend = user => user?.active && (user.role !== 'admin' || user.email === adminEmail);
  const canReset = async hash => db.get(`SELECT u.* FROM users u JOIN password_resets r ON r.user_id = u.id
    WHERE r.token_hash = ? AND r.expires_at > ?`, hash, Date.now());

  async function consume(row, input, allowRecovery) {
    const code = typeof input === 'string' ? input.trim() : '';
    if (allowRecovery && /^[0-9a-f]{24}$/i.test(code)) {
      return Boolean((await db.run('DELETE FROM recovery_codes WHERE user_id = ? AND code_hash = ?',
        row.user_id, digest(code.toLowerCase()))).changes);
    }
    if (!/^\d{6}$/.test(code)) return false;
    if (!key) fail(503, 'Máy chủ chưa có khóa xác thực. Liên hệ quản trị viên.');
    const otp = new TOTP({ secret: Secret.fromBase32(open(key, row)) });
    const timestamp = Date.now();
    const delta = otp.validate({ token: code, timestamp, window: 1 });
    if (delta === null) return false;
    const step = Math.floor(timestamp / 30000) + delta;
    const result = await db.run('UPDATE authenticators SET last_step = ? WHERE user_id = ? AND last_step < ?', step, row.user_id, step);
    return Boolean(result.changes);
  }

  // Called after password verification inside the same transaction as session issuance.
  async function verifyLogin(user, code) {
    const row = await factor(user.id);
    if (!row?.enabled) return true;
    if (code === undefined || code === '') return 'challenge';
    if (await consume(row, code, true)) return true;
    await writeAudit(db, 'otp_failed', user.email, user.email);
    return false;
  }

  async function confirmPassword(user, value) {
    const current = await db.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!validPassword(value) || !await passwordWork(() => verifyPassword(value, current.password_hash))) {
      fail(400, 'Mật khẩu hiện tại không đúng.');
    }
  }

  const routes = new Map([
    ['GET /api/me/2fa', async ({ user }) => ({
      enabled: Boolean((await factor(user.id))?.enabled), available: Boolean(key),
      remaining: (await db.get('SELECT count(*) AS n FROM recovery_codes WHERE user_id = ?', user.id)).n,
    })],
    ['POST /api/me/2fa/setup', async ({ user, sessionId, req }) => {
      limit('setup:' + user.id, 6);
      if (!key) fail(503, 'Quản trị viên cần cấu hình TOTP_KEY trước.');
      await confirmPassword(user, (await readJson(req)).password);
      const otp = new TOTP({ issuer: 'Lzon Poke', label: user.email, secret: new Secret({ size: 20 }) });
      const qr = await QRCode.toDataURL(otp.toString(), { width: 280, margin: 4 });
      await db.transaction(async () => {
        await requireSession(sessionId);
        if ((await factor(user.id))?.enabled) fail(409, 'Xác thực hai lớp đã bật.');
        await db.run('DELETE FROM authenticators WHERE user_id = ?', user.id);
        await db.run('INSERT INTO authenticators (user_id, sealed, expires_at, setup_session) VALUES (?, ?, ?, ?)',
          user.id, seal(key, user.id, otp.secret.base32), Date.now() + 600000, sessionId);
      });
      return { qr, secret: otp.secret.base32 };
    }],
    ['POST /api/me/2fa/confirm', async ({ user, sessionId, req }) => {
      limit('confirm:' + user.id, 8);
      const { code } = await readJson(req);
      return db.transaction(async () => {
        await requireSession(sessionId);
        const row = await factor(user.id);
        if (!row || row.enabled || row.setup_session !== sessionId || row.expires_at <= Date.now()) fail(409, 'Hãy bắt đầu lại thiết lập.');
        if (!await consume(row, code, false)) fail(400, 'Mã xác thực không đúng.');
        await db.run('UPDATE authenticators SET enabled = 1, expires_at = 0, setup_session = NULL WHERE user_id = ?', user.id);
        const codes = Array.from({ length: 6 }, () => randomBytes(12).toString('hex'));
        for (const item of codes) await db.run('INSERT INTO recovery_codes VALUES (?, ?)', user.id, digest(item));
        await db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', user.id, sessionId);
        await db.run('DELETE FROM password_resets WHERE user_id = ?', user.id);
        await writeAudit(db, 'otp_enabled', user.email);
        return { codes };
      });
    }],
    ['POST /api/me/2fa/disable', async ({ user, sessionId, req }) => {
      limit('disable:' + user.id, 6);
      const { password, code } = await readJson(req);
      await confirmPassword(user, password);
      return db.transaction(async () => {
        await requireSession(sessionId);
        const row = await factor(user.id);
        if (!row?.enabled || !await consume(row, code, true)) fail(400, 'Cần mã mới hoặc mã dự phòng hợp lệ.');
        await db.run('DELETE FROM recovery_codes WHERE user_id = ?', user.id);
        await db.run('DELETE FROM authenticators WHERE user_id = ?', user.id);
        await db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', user.id, sessionId);
        await db.run('DELETE FROM password_resets WHERE user_id = ?', user.id);
        await writeAudit(db, 'otp_disabled', user.email);
        return { ok: true };
      });
    }],
    ['POST /api/forgot-password', async ({ req }) => {
      if (!send) fail(503, 'Shop chưa cấu hình gửi email. Vui lòng liên hệ quản trị viên.');
      limit('forgot:' + req.socket.remoteAddress, 30);
      const email = normalizeEmail((await readJson(req)).email);
      if (!validEmail(email)) fail(400, 'Email không hợp lệ.');
      limit('mail:' + email, 3);
      // Do not vary the HTTP response by account existence or provider latency.
      void deliver(email).catch(() => console.error('Password reset delivery failed'));
      return { message: 'Nếu tài khoản đủ điều kiện, bạn sẽ nhận được liên kết qua email trong ít phút. Hãy kiểm tra cả thư rác.' };
    }],
    ['POST /api/reset-password', async ({ req }) => {
      limit('reset:' + req.socket.remoteAddress, 40);
      const { token, password } = await readJson(req);
      const invalid = () => fail(400, 'Liên kết không hợp lệ hoặc đã hết hạn.');
      if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) invalid();
      if (!validPassword(password)) fail(400, 'Mật khẩu phải có từ 15 đến 128 ký tự.');
      const hash = digest(token);
      if (!canSend(await canReset(hash))) invalid();
      const next = await passwordWork(() => hashPassword(password));
      await db.transaction(async () => {
        const user = await canReset(hash);
        if (!canSend(user)) invalid();
        await db.run('DELETE FROM password_resets WHERE token_hash = ?', hash);
        await db.run('UPDATE users SET password_hash = ? WHERE id = ?', next, user.id);
        await db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
        await writeAudit(db, 'password_reset', user.email);
      });
      return { message: 'Đã đặt lại mật khẩu và kết thúc các phiên cũ. Hãy đăng nhập lại.' };
    }],
  ]);

  async function deliver(email) {
    const token = randomToken();
    const ready = await db.transaction(async () => {
      const user = await db.get('SELECT id, active, role, email FROM users WHERE email = ?', email);
      if (!canSend(user)) return false;
      await db.run('DELETE FROM password_resets WHERE user_id = ?', user.id);
      await db.run('INSERT INTO password_resets VALUES (?, ?, ?)', digest(token), user.id, Date.now() + 900000);
      await writeAudit(db, 'reset_requested', email);
      return true;
    });
    if (!ready) return;
    try {
      await send(email, origin + '/account#reset=' + token);
    } catch {
      await db.run('DELETE FROM password_resets WHERE token_hash = ?', digest(token));
      await writeAudit(db, 'reset_delivery_failed', email);
    }
  }
  return { routes, verifyLogin };
}
