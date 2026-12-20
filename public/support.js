export function setupSupport({ api, link, node, photo, formatMoney, statusLabels, loginUrl }) {
  const launcher = document.querySelector('.support-link');
  const panel = document.querySelector('#support');
  const log = panel.querySelector('.chat-log');
  const form = panel.querySelector('form');
  const input = form.querySelector('input');
  const prompts = panel.querySelector('.chat-prompts');
  const buttons = panel.querySelectorAll('.chat-tools button');
  const contact = panel.querySelector('#chat-contact');
  let busy = false;

  function toggle(open) {
    panel.hidden = !open;
    launcher.hidden = open;
    launcher.setAttribute('aria-expanded', String(open));
    if (open) {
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

  async function ask(question) {
    const message = question.trim();
    if (busy || !message) return;
    busy = true;
    for (const button of buttons) button.disabled = true;
    const pending = node('div', 'Đang tra cứu…', 'chat-reply');
    const reply = node('div', undefined, 'chat-reply');
    log.append(node('div', message, 'chat-question'), pending);
    while (log.childElementCount > 41) log.children[1].remove();
    log.scrollTop = log.scrollHeight;
    try {
      const result = await api('/api/shop/support', 'POST', { message });
      if (result.action === 'orders') {
        await showOrders(reply, result.id);
      } else {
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
      busy = false;
      for (const button of buttons) button.disabled = false;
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
