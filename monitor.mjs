// SSE streams carry only order IDs, amounts and status. Re-check admin rights before every batch.
export function orderMonitor(db, { fail, requireSession, auth }) {
  const clients = new Set();
  function publishOrder() {
    for (const client of clients) client.pump();
  }
  function closeStreams() {
    for (const client of clients) client.res.end();
  }

  async function stream({ sessionId, req, res, url }) {
    const start = req.headers['last-event-id'] || url.searchParams.get('after');
    let cursor = Number(start);
    if (start === null || !Number.isSafeInteger(cursor) || cursor < 0) fail(400, 'Thiếu mốc đơn hàng.');
    if (clients.size >= 64 || [...clients].filter(c => c.sessionId === sessionId).length >= 6) fail(429, 'Quá nhiều kết nối.');
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no',
      'Cache-Control': 'no-store, no-transform' });
    res.write('retry: 4000\n\n');
    let running = false;
    let dirty = false;
    const client = { res, sessionId, pump };
    clients.add(client);
    const timer = setInterval(pump, 20000).unref();
    res.once('close', () => { clients.delete(client); clearInterval(timer); });
    async function pump() {
      if (running) { dirty = true; return; }
      running = true;
      try {
        do {
          dirty = false;
          if ((await requireSession(sessionId)).user.role !== 'admin') return res.end();
          const orders = await db.all('SELECT id, total, status FROM shop_orders WHERE id > ? ORDER BY id LIMIT 50', cursor);
          for (const order of orders) {
            if (res.destroyed || !res.write('id: ' + order.id + '\ndata: ' + JSON.stringify(order) + '\n\n')) return res.end();
            cursor = order.id;
          }
          if (!orders.length) res.write(': alive\n\n');
          if (orders.length === 50) dirty = true;
        } while (dirty && !res.destroyed);
      } catch { res.end(); }
      finally { running = false; }
    }
    void pump();
  }

  async function dashboard() {
    const since = Date.now() - 86400000;
    const [sales, security, users, online, best, recent, events, chats] = await Promise.all([
      db.get(`SELECT count(*) AS completed, coalesce(sum(total),0) AS revenue,
        coalesce(sum(CASE WHEN payment = 'demo' THEN total ELSE 0 END),0) AS demo
        FROM shop_orders WHERE status = 'completed'`),
      db.get(`SELECT count(CASE WHEN event = 'login_failed' THEN 1 END) AS failed,
        count(CASE WHEN event = 'otp_failed' THEN 1 END) AS otp_failed,
        count(CASE WHEN event = 'login' THEN 1 END) AS successful FROM audit WHERE created_at >= ?`, since),
      db.get(`SELECT count(*) AS accounts, count(CASE WHEN active = 0 THEN 1 END) AS locked,
        (SELECT count(*) FROM authenticators WHERE enabled = 1) AS protected FROM users`),
      db.get('SELECT count(*) AS n FROM sessions WHERE expires_at > ?', Date.now()),
      db.all(`SELECT p.name, sum(i.quantity) AS units FROM shop_order_items i JOIN shop_orders o ON o.id = i.order_id
        JOIN products p ON p.id = i.product_id WHERE o.status = 'completed'
        GROUP BY p.id, p.name ORDER BY units DESC, p.id LIMIT 5`),
      db.all('SELECT id, status, total, created_at FROM shop_orders ORDER BY id DESC LIMIT 5'),
      db.all(`SELECT event, created_at FROM audit WHERE event IN ('login_failed','otp_failed','otp_enabled','otp_disabled',
        'password_reset','reset_delivery_failed','account_disabled','role_admin','security_checks') ORDER BY id DESC LIMIT 6`),
      db.get('SELECT count(*) AS n FROM chat_turns WHERE created_at >= ?', since),
    ]);
    return { sales, security, users, online: online.n, best, recent, events, chats: chats.n,
      mailReady: Boolean(auth.send), otpReady: Boolean(auth.key) };
  }
  return { routes: [['GET /api/admin/dashboard', dashboard], ['GET /api/admin/order-events', stream]], publishOrder, closeStreams };
}
