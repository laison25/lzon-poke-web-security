import { advise } from './gemini.mjs';
import { answerQuestion } from './support.mjs';

const publicFields = 'id, name, image, price, stock, size_label, studio';
const sensitive = /@|(?:\d[ .()-]*){9,}|m[aậ]t kh[aẩ]u|password|\botp\b|địa chỉ|dia chi|số tài khoản|số thẻ|api[_ -]?key/i;
const chatLimit = 20;

export function customerRoutes(db, { readJson, fail, limit, gemini, findProducts, authenticatedWrite }) {
  async function hydrate(reply) {
    const { ids, ...result } = reply;
    if (!ids?.length) return result;
    const rows = await db.all(`SELECT ${publicFields} FROM products WHERE archived = 0 AND id IN (${ids.map(() => '?').join(',')})`, ...ids);
    result.products = ids.map(id => rows.find(item => item.id === id)).filter(Boolean);
    return result;
  }

  async function chat({ req, user, sessionId }) {
    limit(user ? `chat:${user.id}` : `support:${req.socket.remoteAddress}`, user ? 100 : 300);
    const body = await readJson(req);
    if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 240) fail(400, 'Nhập câu hỏi từ 1 đến 240 ký tự.');
    const message = body.message.trim();
    const local = await answerQuestion(message, findProducts);
    if (!user) return local;

    const privateText = sensitive.test(message);
    let reply = local;
    if (body.ai === true && !privateText && (!local.action || local.noMatch)) {
      reply = { ...local, fallback: true };
      if (gemini.key) {
        const catalog = await db.all(`SELECT ${publicFields}, category, description FROM products
          WHERE archived = 0 AND stock > 0 ORDER BY featured DESC, id DESC LIMIT 60`);
        try {
          limit(`gemini:${user.id}`, 12);
          limit('gemini:shop', 100);
          const suggestion = await advise(gemini, message, catalog);
          if (suggestion) {
            const current = await hydrate(suggestion);
            if (current.products.every(p => p.stock > 0) && current.products.length === suggestion.ids.length) {
              reply = { ...current, ai: true };
            }
          }
        } catch { /* The catalog and local rules remain usable if Google is unavailable. */ }
      }
    }
    if (privateText) return { ...reply, unsaved: true };
    const { products, ...saved } = reply;
    if (products) saved.ids = products.map(p => p.id);
    await authenticatedWrite(sessionId, async (owner) => {
      await db.run('INSERT INTO chat_turns (user_id, question, reply, created_at) VALUES (?, ?, ?, ?)',
        owner.id, message, JSON.stringify(saved), Date.now());
      await db.run(`DELETE FROM chat_turns WHERE user_id = ? AND id NOT IN
        (SELECT id FROM chat_turns WHERE user_id = ? ORDER BY id DESC LIMIT ${chatLimit})`, owner.id, owner.id);
    });
    return reply;
  }

  return new Map([
    ['POST /api/shop/support', chat],
    ['POST /api/me/support', chat],
    ['GET /api/me/support', async ({ user }) => {
      const turns = await db.all(`SELECT question, reply, created_at FROM chat_turns WHERE user_id = ? ORDER BY id DESC LIMIT ${chatLimit}`, user.id);
      const history = turns.reverse().map(turn => ({ ...turn, reply: JSON.parse(turn.reply) }));
      const ids = [...new Set(history.flatMap(turn => turn.reply.ids || []))];
      const { products = [] } = await hydrate({ ids });
      for (const { reply } of history) {
        if (reply.ids) {
          reply.products = reply.ids.map(id => products.find(p => p.id === id)).filter(Boolean);
          delete reply.ids;
        }
      }
      return { aiAvailable: Boolean(gemini.key), turns: history };
    }],
    ['DELETE /api/me/support', ({ sessionId }) => authenticatedWrite(sessionId, async user => {
      await db.run('DELETE FROM chat_turns WHERE user_id = ?', user.id);
      return { ok: true };
    })],
    ['POST /api/me/views', async ({ req, sessionId, user }) => {
      limit(`views:${user.id}`, 240);
      const { id } = await readJson(req);
      if (!Number.isSafeInteger(id) || id < 1) fail(400, 'Mã sản phẩm không hợp lệ.');
      return authenticatedWrite(sessionId, async owner => {
        if (!await db.get('SELECT 1 FROM products WHERE id = ? AND archived = 0', id)) fail(404, 'Không tìm thấy sản phẩm.');
        await db.run(`INSERT INTO product_views (user_id, product_id, viewed_at) VALUES (?, ?, ?)
          ON CONFLICT (user_id, product_id) DO UPDATE SET viewed_at = excluded.viewed_at`, owner.id, id, Date.now());
        await db.run(`DELETE FROM product_views WHERE user_id = ? AND product_id NOT IN
          (SELECT product_id FROM product_views WHERE user_id = ? ORDER BY viewed_at DESC, product_id DESC LIMIT 12)`, owner.id, owner.id);
        return { ok: true };
      });
    }],
    ['GET /api/me/preferences', async ({ user }) => {
      const views = await db.all('SELECT product_id FROM product_views WHERE user_id = ? ORDER BY viewed_at DESC LIMIT 12', user.id);
      const bought = await db.all(`SELECT DISTINCT i.product_id FROM shop_order_items i
        JOIN shop_orders o ON i.order_id = o.id WHERE o.user_id = ? AND o.status = 'completed'`, user.id);
      return { viewed: views.map(v => v.product_id), bought: bought.map(b => b.product_id) };
    }],
  ]);
}
