export function setupSupport({ api, link, node, photo, formatMoney, statusLabels, loginUrl, signedIn }) {
  const launcher = document.querySelector('.support-link');
  const panel = document.querySelector('#support');
  const log = panel.querySelector('.chat-log');
  const form = panel.querySelector('form');
  const input = form.querySelector('input');
  const prompts = panel.querySelector('.chat-prompts');
  const buttons = panel.querySelectorAll('.chat-tools button');
  const contact = panel.querySelector('#chat-contact');
  const clear = panel.querySelector('#chat-clear');
  const mode = panel.querySelector('#chat-mode');
  const info = panel.querySelector('#chat-info');
  const defaultInfo = info.textContent;
  const welcome = log.firstElementChild;
  const historyPath = '/api/me/support';
  let busy = false;
  let loaded = false;
  let useGemini = false;

  function lock(value) {
    busy = value;
    for (const button of buttons) button.disabled = value;
    clear.disabled = value;
  }

  async function loadHistory() {
    lock(true);
    panel.querySelector('.chat-account').hidden = false;
    info.textContent = 'Đang tải lịch sử…';
    try {
      const { turns, aiAvailable } = await api(historyPath);
      useGemini = aiAvailable === true;
      mode.textContent = useGemini ? 'Tư vấn Gemini · Đang bật' : 'Lịch sử của bạn';
      info.textContent = useGemini
        ? 'Câu hỏi tư vấn được gửi tới Google. Shop lưu 20 lượt gần nhất. Đừng nhập thông tin cá nhân.'
        : defaultInfo;
      for (const turn of turns) {
        const reply = node('div', undefined, 'chat-reply');
        if (turn.reply.action === 'orders') {
          reply.append(link('Xem đơn hàng của tôi →', '/orders'));
        } else renderReply(reply, turn.reply);
        reply.append(node('small', new Date(turn.created_at).toLocaleString('vi-VN'), 'chat-stamp'));
        log.append(node('div', turn.question, 'chat-question'), reply);
      }
      loaded = true;
      log.scrollTop = log.scrollHeight;
    } catch { info.textContent = 'Chưa tải được lịch sử. Đóng rồi mở lại để thử lại.'; }
    finally { lock(false); }
  }

  clear.addEventListener('click', async () => {
    if (busy || !confirm('Xóa lịch sử trò chuyện của bạn trên mọi thiết bị?')) return;
    lock(true);
    try {
      await api(historyPath, 'DELETE');
      log.replaceChildren(welcome);
      input.value = '';
    } catch (error) { log.append(node('div', error.message, 'chat-reply')); }
    finally { lock(false); }
  });

  function toggle(open) {
    panel.hidden = !open;
    launcher.hidden = open;
    launcher.setAttribute('aria-expanded', String(open));
    if (open) {
      if (signedIn && !loaded && !busy) loadHistory();
      input.focus({ preventScroll: true });
      log.scrollTop = log.scrollHeight;
    } else launcher.focus({ preventScroll: true });
  }
  launcher.hidden = false;
  launcher.addEventListener('click', () => toggle(true));
  panel.querySelector('#chat-close').addEventListener('click', () => toggle(false));
  document.addEventListener('keydown', (event) => {
    if (!panel.hidden && event.key === 'Escape') toggle(false);
  });

  function productCard(product) {
    const card = link('', `/product?id=${product.id}`, 'chat-card');
    const info = node('div');
    info.append(node('strong', product.name), node('small', [product.studio, product.size_label].filter(Boolean).join(' · ')),
      node('b', formatMoney(product.price)), node('span', product.stock ? `Còn ${product.stock}` : 'Hết hàng'));
    const image = photo(product.image, '');
    image.loading = 'eager';
    card.append(image, info);
    return card;
  }

  async function showOrders(reply, id) {
    const { orders } = await api(id ? `/api/shop/orders?id=${id}` : '/api/shop/orders');
    if (!orders.length) {
      reply.textContent = id ? 'Mình không tìm thấy mã đơn này trong tài khoản của bạn.' : 'Bạn chưa có đơn hàng nào.';
    } else {
      reply.textContent = id ? 'Thông tin đơn của bạn' : 'Đơn gần đây của bạn';
      for (const order of orders.slice(0, 3)) {
        const summary = `#${order.id} · ${statusLabels[order.status]} · ${formatMoney(order.total)}`;
        reply.append(link(summary, `/order?id=${order.id}`, 'chat-card'));
      }
    }
    reply.append(link('Xem đơn hàng của tôi →', '/orders'));
  }

  function renderReply(reply, result) {
    reply.textContent = result.text;
    for (const product of result.products || []) reply.append(productCard(product));
    if (result.filters) reply.append(link('Xem tất cả mẫu phù hợp →', '/?' + new URLSearchParams(result.filters) + '#catalog'));
    if (result.action === 'cart') reply.append(link('Mở giỏ hàng →', '/cart'));
    if (result.action === 'contact') {
      const messenger = contact.cloneNode(true);
      messenger.removeAttribute('id');
      messenger.textContent = 'Mở Messenger ↗';
      reply.append(messenger);
    }
    if (result.ai) reply.append(node('small', 'Gemini · Kiểm tra lại thông tin trên thẻ sản phẩm.', 'chat-stamp'));
    if (result.fallback) reply.append(node('small', 'Gemini chưa phản hồi. Đang dùng kịch bản của shop.', 'chat-stamp'));
    if (result.unsaved) reply.append(node('small', 'Lượt này không lưu vào lịch sử.', 'chat-stamp'));
  }

  async function ask(question) {
    const message = question.trim();
    if (busy || !message) return;
    lock(true);
    const pending = node('div', 'Đang tra cứu…', 'chat-reply');
    const reply = node('div', undefined, 'chat-reply');
    log.append(node('div', message, 'chat-question'), pending);
    while (log.childElementCount > 41) log.children[1].remove();
    log.scrollTop = log.scrollHeight;
    try {
      const result = await api(signedIn ? historyPath : '/api/shop/support', 'POST', { message, ai: useGemini });
      if (result.action === 'orders') {
        await showOrders(reply, result.id);
      } else {
        renderReply(reply, result);
      }
    } catch (error) {
      if (error.status === 401) {
        reply.textContent = 'Bạn cần đăng nhập để xem đơn hàng của mình.';
        reply.append(link('Đăng nhập để tra cứu →', loginUrl('/orders')));
      } else {
        reply.textContent = error.status ? error.message : 'Chưa kết nối được với shop. Bạn thử lại nhé.';
        if (!input.value) input.value = message;
      }
    } finally {
      pending.replaceWith(reply);
      lock(false);
      log.scrollTop = Math.min(reply.offsetTop - 8, log.scrollHeight - log.clientHeight);
    }
  }

  prompts.addEventListener('click', (event) => {
    if (event.target.matches('button')) ask(event.target.textContent);
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy || !input.value.trim()) return;
    const question = input.value;
    input.value = '';
    input.focus();
    ask(question);
  });
}
