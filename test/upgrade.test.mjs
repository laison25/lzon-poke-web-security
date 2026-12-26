import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { TOTP, Secret } from 'otpauth';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { digest, hashPassword, openStore, randomToken } from '../store.mjs';
import { sqliteDatabase } from '../db.mjs';
import { initializeShop } from '../shop.mjs';

async function setup(t) {
  const db = sqliteDatabase(openStore(':memory:'));
  const password = randomToken();
  const hash = await hashPassword(password);
  const mail = [];
  const auth = { key: randomToken(), send: (email, link) => mail.push({ email, link }) };
  for (const role of ['member', 'admin']) {
    await db.run('INSERT INTO users (name,email,password_hash,role,created_at) VALUES (?,?,?,?,?)',
      role, role + '@example.test', hash, role, Date.now());
  }
  const origin = 'http://localhost:3000';
  const server = await createApp({ db, origin, auth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeStreams();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await db.close();
  });
  // Node fetch manages the Host header, so use http.request for an ephemeral test port.
  const { request } = await import('node:http');
  function call(path, method = 'GET', session, body, type, stream = false) {
    const headers = { Host: 'localhost:3000', Origin: origin, ...session };
    if (body !== undefined) headers['Content-Type'] = type || 'application/json';
    return new Promise((resolve, reject) => {
      const req = request({ host:'127.0.0.1', port:server.address().port, path:'/api/' + path, method, headers }, res => {
        if (stream && res.statusCode === 200) { resolve(res); return; }
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers,
            data: res.headers['content-type']?.includes('json') ? JSON.parse(raw.toString()) : raw });
        });
      });
      req.on('error', reject);
      req.end(type ? body : JSON.stringify(body));
    });
  }
  const login = (role, code, secret = password) => call('login', 'POST', null, { email: role + '@example.test', password: secret, code });
  async function session(role, code) {
    const res = await login(role, code);
    const Cookie = res.headers['set-cookie'][0].split(';')[0];
    return { Cookie, 'X-CSRF-Token': (await call('me','GET',{ Cookie })).data.csrf };
  }
  return { db, call, login, session, password, mail, auth };
}

test('Ảnh gốc được nhập đúng một lần, giữ liên kết khi hai sản phẩm dùng chung', async t => {
  const { call, db } = await setup(t);
  await initializeShop(db);
  const rows = await db.all('SELECT image_key, bytes FROM product_images');
  assert.equal(rows.length, 17);
  for (const row of rows) assert.ok((await readFile(new URL('../seed-images/' + row.image_key, import.meta.url))).equals(row.bytes));
  const path = 'images?id=product-2.jpg';
  assert.equal((await call(path)).headers['content-type'], 'image/jpeg');
  await db.run("UPDATE products SET archived=1 WHERE image='product-2.jpg'");
  assert.equal((await call(path)).status,404);
  await db.run("UPDATE products SET archived=0 WHERE id=2");
  assert.equal((await call(path)).status,200);
});

test('Ảnh chỉ do admin tải, kiểm tra nội dung, tái mã hóa, thay ảnh, ẩn và xóa khi không còn dùng', async t => {
  const { call, session, db } = await setup(t);
  const member = await session('member'), admin = await session('admin');
  const img = sharp({ create:{ width:25,height:25,channels:3,background:'#123456' } });
  const png = await img.png().withMetadata().toBuffer();
  const upload = (s, body = png, mime = 'image/png') => call('admin/images','POST',s,body,mime);
  assert.equal((await upload(member)).status,403);
  assert.equal((await upload({ Cookie:admin.Cookie })).status,403);
  assert.equal((await upload(admin,png,'image/jpeg')).status,400);
  assert.equal((await upload(admin,Buffer.from('Văn bản'))).status,400);
  assert.equal((await upload(admin,png,'text/plain')).status,415);
  assert.equal((await upload(admin,Buffer.alloc(5242881))).status,413);
  const { data:{image} } = await upload(admin);
  const path = 'images?id=' + image;
  assert.equal((await call(path)).status,404);
  const product = (await call('shop/product?id=1')).data.product;
  const save = (key, archived) => call('admin/products','PUT',admin,{ ...product,image:key,featured:false,archived });
  assert.equal((await save(image,false)).status,200);
  const meta = await sharp((await call(path)).data).metadata();
  assert.equal(meta.format,'webp');
  assert.equal(meta.exif,undefined);
  assert.equal((await save(image,true)).status,200);
  assert.equal((await call(path)).status,404);
  assert.equal((await call('admin/image?id=' + image,'GET',admin)).status,200);
  assert.equal((await call('admin/' + path,'DELETE',admin)).status,409);
  assert.equal((await save(product.image,false)).status,200);
  assert.equal((await call('admin/' + path,'DELETE',admin)).status,200);
  assert.equal((await db.get("SELECT count(*) AS n FROM audit WHERE event IN ('image_uploaded','image_deleted')")).n,2);
});

test('2FA yêu cầu mật khẩu, khóa thiết lập theo phiên, mã TOTP và mã dự phòng chỉ dùng một lần', async t => {
  const { call, login, session, password, db } = await setup(t);
  const member = await session('member'), other = await session('member');
  const post = (op, body, user = member) => call('me/2fa/' + op,'POST',user,body);
  assert.equal((await post('setup',{ password:randomToken() })).status,400);
  const { secret, qr } = (await post('setup',{password})).data;
  assert.ok(qr.startsWith('data:image/png;base64,'));
  assert.ok(!(await db.get('SELECT sealed FROM authenticators')).sealed.includes(secret));
  const generator = new TOTP({secret:Secret.fromBase32(secret)});
  const code = generator.generate({ timestamp: Date.now() - 15000 });
  assert.equal((await post('confirm',{code},other)).status,409);
  const { codes } = (await post('confirm',{code})).data;
  assert.equal(codes.length,6);
  assert.equal((await call('me','GET',other)).status,401);
  const challenge = await login('member');
  assert.equal(challenge.data.requiresOtp,true);
  assert.equal(challenge.headers['set-cookie'],undefined);
  assert.equal((await login('member',code)).status,401);
  const current = await session('member',generator.generate({timestamp:Date.now()+30000}));
  assert.equal((await login('member',codes[0])).status,200);
  assert.equal((await login('member',codes[0])).status,401);
  assert.equal((await post('disable',{password,code:codes[1]},current)).status,200);
  assert.ok((await login('member')).headers['set-cookie']);
});

test('Khôi phục qua email dùng liên kết ngắn hạn, vô hiệu hóa phiên cũ, giữ nguyên 2FA', async t => {
  const { mail, call, session, db, login, password } = await setup(t);
  const member = await session('member');
  const { secret } = (await call('me/2fa/setup','POST',member,{password})).data;
  const otp = new TOTP({ secret: Secret.fromBase32(secret) });
  await call('me/2fa/confirm','POST',member,{ code:otp.generate() });
  const forgot = name => call('forgot-password','POST',null,{ email:name + '@example.test' });
  const unknown = await forgot('unknown');
  assert.deepEqual((await forgot('admin')).data,unknown.data);
  assert.deepEqual((await forgot('member')).data,unknown.data);
  await wait(10);
  assert.equal(mail.length,1);
  const token = new URL(mail[0].link).hash.slice(7);
  assert.equal((await db.get('SELECT token_hash FROM password_resets')).token_hash,digest(token));
  const next = randomToken();
  const reset = value => call('reset-password','POST',null,{ token:value,password:next });
  await db.run('UPDATE password_resets SET expires_at=0');
  assert.equal((await reset(token)).status,400);
  await forgot('member');
  await wait(10);
  const newToken = new URL(mail[1].link).hash.slice(7);
  assert.equal((await reset(newToken)).status,200);
  assert.equal((await reset(newToken)).status,400);
  assert.equal((await call('me','GET',member)).status,401);
  assert.equal((await login('member')).status,401);
  assert.equal((await login('member',undefined,next)).data.requiresOtp,true);
});

test('Dashboard và luồng đơn chỉ dành cho admin, thông báo đơn đã ghi thành công', {timeout:15000}, async t => {
  const { call, session } = await setup(t);
  const admin = await session('admin'), member = await session('member');
  const path = 'admin/order-events?after=0';
  assert.equal((await call(path,'GET',member)).status,403);
  assert.equal((await call('admin/dashboard','GET',member)).status,403);
  const stream = await call(path,'GET',admin,undefined,undefined,true);
  assert.match(stream.headers['content-type'],/event-stream/);
  const messages = [];
  stream.setEncoding('utf8');
  let body = '';
  stream.on('data',chunk => {
    body += chunk;
    const frames = body.split('\n\n');
    body = frames.pop();
    for (const frame of frames) if (frame.includes('data: ')) messages.push(JSON.parse(frame.split('data: ')[1]));
  });
  const order = { requestKey:randomUUID(),items:[{id:1,quantity:1}],name:'Khách thử',phone:'0000000000',address:'Địa chỉ thử nghiệm',method:'COD' };
  const result = await call('shop/orders','POST',member,order);
  assert.equal(result.status,200);
  await call('shop/orders','POST',member,order);
  const dash = (await call('admin/dashboard','GET',admin)).data;
  assert.equal(dash.recent.length,1);
  assert.equal(dash.users.accounts,2);
  for(let i=0;i<100 && !messages.length;i++) await wait(10);
  assert.deepEqual(messages,[{id:result.data.id,total:dash.recent[0].total,status:'pending'}]);
  stream.destroy();
});
