import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hashPassword, randomToken } from './store.mjs';
import { openDatabase, writeAudit } from './db.mjs';

if (process.env.DATABASE_URL || process.env.RENDER === 'true' || process.env.NODE_ENV === 'production') {
  throw new Error('Tài khoản mẫu chỉ dành cho SQLite cục bộ.');
}
const output = new URL('./data/tai-khoan-thanh-vien.txt', import.meta.url);
if (!existsSync(output)) {
  mkdirSync(new URL('.', output), { recursive: true });
  const blocks = Array.from({ length: 10 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0');
    return `Thành viên demo ${number}\nEmail: demo-${number}@example.test\nMật khẩu: ${randomToken()}`;
  });
  writeFileSync(output, blocks.join('\n\n') + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
}
const content = readFileSync(output, 'utf8');
const accounts = [...content.matchAll(/^Thành viên demo (\d{2})\r?\nEmail: (demo-\1@example\.test)\r?\nMật khẩu: ([\w-]{43})\r?$/gm)];
if (new Set(accounts.map(([, , email]) => email)).size !== 10 || accounts.length !== 10) {
  throw new Error('File tài khoản mẫu cục bộ không đúng định dạng.');
}
const db = await openDatabase();
try {
  for (const [, number, email, password] of accounts) {
    if (await db.get('SELECT 1 FROM users WHERE email = ?', email)) continue;
    const hash = await hashPassword(password);
    await db.transaction(async () => {
      const result = await db.run(`INSERT INTO users (name, email, password_hash, role, created_at)
        VALUES (?, ?, ?, 'member', ?) ON CONFLICT(email) DO NOTHING`, `Thành viên demo ${number}`, email, hash, Date.now());
      if (result.changes) await writeAudit(db, 'registered', email, email);
    });
  }
  console.log('Tài khoản thử nghiệm nằm trong data/tai-khoan-thanh-vien.txt.');
} finally { await db.close(); }
