import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { writeAudit } from './db.mjs';

const maxBytes = 5 * 1024 * 1024;
const formats = new Map([['image/jpeg', 'jpeg'], ['image/png', 'png'], ['image/webp', 'webp']]);

// Only import missing references. Never overwrite a shop's uploads on redeploy.
export async function importImages(db) {
  const missing = await db.all(`SELECT DISTINCT p.image FROM products p LEFT JOIN product_images i
    ON p.image = i.image_key WHERE i.image_key IS NULL`);
  for (const { image } of missing) {
    if (!/^(?:product-)?\d+\.jpg$/.test(image)) throw new Error('Missing uploaded product image');
    const bytes = await readFile(new URL('./seed-images/' + image, import.meta.url));
    await db.run('INSERT INTO product_images (image_key, mime, bytes, created_at) VALUES (?, ?, ?, ?)',
      image, 'image/jpeg', bytes, Date.now());
    const stored = await db.get('SELECT bytes FROM product_images WHERE image_key = ?', image);
    if (!bytes.equals(stored.bytes)) throw new Error('Image verification failed');
  }
}

export function imageRoutes(db, { requireSession, fail, limit }) {
  let decoding = 0;
  async function adminWrite(sessionId, work) {
    return db.transaction(async () => {
      const { user } = await requireSession(sessionId);
      if (user.role !== 'admin') fail(403, 'Chỉ quản trị viên được quản lý ảnh.');
      return work(user);
    });
  }
  const readImage = async ({ url, req, res, user }) => {
    const key = url.searchParams.get('id');
    if (!key || key.length > 80) fail(404, 'Không tìm thấy ảnh.');
    const row = await db.get(`SELECT mime, bytes FROM product_images i WHERE image_key = ?
      ${user?.role === 'admin' ? '' : 'AND EXISTS (SELECT 1 FROM products p WHERE p.image = i.image_key AND p.archived = 0)'}`, key);
    if (!row) fail(404, 'Không tìm thấy ảnh.');
    res.setHeader('Content-Type', row.mime);
    res.setHeader('Content-Length', row.bytes.length);
    res.end(req.method === 'HEAD' ? undefined : row.bytes);
  };
  return new Map([
    ['GET /api/images', readImage],
    ['GET /api/admin/image', readImage],
    ['GET /api/admin/images', async () => ({ images: await db.all(`SELECT image_key, mime, length(bytes) AS size, created_at,
      (SELECT count(*) FROM products p WHERE p.image = i.image_key) AS uses
      FROM product_images i ORDER BY created_at DESC, image_key`) })],
    ['POST /api/admin/images', async ({ req, sessionId, user }) => {
      limit('image:' + user.id, 60);
      const mime = req.headers['content-type'];
      if (!formats.has(mime)) fail(415, 'Chỉ nhận ảnh JPG, PNG hoặc WebP.');
      if (decoding >= 2) fail(503, 'Đang xử lý ảnh khác. Vui lòng thử lại.');
      decoding++;
      let bytes;
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += chunk.length;
          if (size > maxBytes) fail(413, 'Ảnh tối đa 5 MB.');
          chunks.push(chunk);
        }
        const bytesIn = Buffer.concat(chunks);
        const signatures = {
          'image/jpeg': bytesIn.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
          'image/png': bytesIn.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
          'image/webp': bytesIn.toString('latin1', 0, 4) === 'RIFF' && bytesIn.toString('latin1', 8, 12) === 'WEBP',
        };
        if (!signatures[mime]) fail(400, 'Loại ảnh không khớp nội dung.');
        try {
          const input = sharp(bytesIn, { limitInputPixels: 16_000_000, failOn: 'warning' });
          const info = await input.metadata();
          if (info.format !== formats.get(mime) || (info.pages || 1) !== 1) throw new Error('Unsupported');
          bytes = await input.rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 84 }).toBuffer();
        } catch { fail(400, 'Ảnh bị lỗi, sai định dạng, là ảnh động hoặc vượt 16 triệu điểm ảnh.'); }
      } finally { decoding--; }
      const key = randomUUID() + '.webp';
      return adminWrite(sessionId, async (actor) => {
        await db.run('INSERT INTO product_images (image_key, mime, bytes, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?)',
          key, 'image/webp', bytes, actor.id, Date.now());
        await writeAudit(db, 'image_uploaded', actor.email, key);
        return { image: key, size: bytes.length };
      });
    }],
    ['DELETE /api/admin/images', async ({ sessionId, url }) => adminWrite(sessionId, async (actor) => {
      const key = url.searchParams.get('id');
      if (!key || key.length > 80) fail(400, 'Mã ảnh không hợp lệ.');
      if (await db.get('SELECT 1 FROM products WHERE image = ?', key)) fail(409, 'Ảnh đang được dùng. Hãy thay ảnh trên sản phẩm trước.');
      if (!(await db.run('DELETE FROM product_images WHERE image_key = ?', key)).changes) fail(404, 'Ảnh không còn tồn tại.');
      await writeAudit(db, 'image_deleted', actor.email, key);
      return { ok: true };
    })],
  ]);
}
