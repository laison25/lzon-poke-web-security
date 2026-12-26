const eventNames = {
  otp_enabled: 'Bật xác thực hai lớp', otp_disabled: 'Tắt xác thực hai lớp', otp_failed: 'Sai mã xác thực',
  login_failed: 'Đăng nhập thất bại', password_reset: 'Đặt lại mật khẩu', reset_delivery_failed: 'Gửi thư thất bại',
  account_disabled: 'Khóa tài khoản', role_admin: 'Cấp quyền quản trị', security_checks: 'Kiểm thử bảo mật',
};

export function overview(data, { node, link, formatMoney, date, statusLabels }) {
  const { sales, users, online, security, best, events, recent } = data;
  const wrap = node('section', undefined, 'admin-grid');
  function panel(title, subtitle) {
    const card = node('section', undefined, 'panel admin-card');
    card.append(node('h2', title));
    if (subtitle) card.append(node('p', subtitle, 'muted'));
    wrap.append(card);
    return card;
  }
  function line(box, label, value) {
    const row = node('div', undefined, 'admin-line');
    row.append(node('span', label), node('strong', value));
    box.append(row);
  }
  const salesPanel = panel('Doanh thu sau giảm giá', sales.completed + ' đơn hoàn tất · Tất cả thời gian');
  salesPanel.append(node('strong', formatMoney(sales.revenue), 'admin-total'));
  line(salesPanel, 'Trong đó mô phỏng', formatMoney(sales.demo));
  line(salesPanel, 'Lượt chat còn lưu trong 24 giờ', data.chats);
  const logins = panel('Đăng nhập', '24 giờ gần nhất');
  line(logins, 'Thành công', security.successful);
  line(logins, 'Đăng nhập thất bại', security.failed);
  line(logins, 'Sai mã xác thực', security.otp_failed);
  line(logins, 'Phiên đang hoạt động', online);
  const accounts = panel('Bảo vệ tài khoản', users.accounts + ' tài khoản · ' + users.locked + ' bị khóa');
  line(accounts, 'Đã bật xác thực hai lớp', users.protected);
  line(accounts, 'Google Authenticator', data.otpReady ? 'Đã cấu hình' : 'Chưa cấu hình');
  line(accounts, 'Email đặt lại mật khẩu', data.mailReady ? 'Đã cấu hình' : 'Chưa cấu hình');
  accounts.append(link('Bảo mật tài khoản của tôi →', '/account?view=twofactor'));
  const orders = panel('Đơn mới nhất');
  if (!recent.length) orders.append(node('p', 'Chưa có đơn hàng.', 'muted'));
  for (const order of recent) line(orders, '#' + order.id + ' · ' + statusLabels[order.status], formatMoney(order.total));
  const products = panel('Bán chạy', 'Số lượng trong các đơn hoàn tất');
  if (!best.length) products.append(node('p', 'Chưa có sản phẩm bán ra.', 'muted'));
  for (const item of best) line(products, item.name, item.units);
  const audit = panel('Sự kiện bảo mật');
  if (!events.length) audit.append(node('p', 'Chưa có sự kiện.', 'muted'));
  for (const event of events) line(audit, eventNames[event.event] || event.event, date.format(event.created_at));
  audit.append(link('Xem nhật ký →', '/account?view=audit'));
  return wrap;
}

let stream;
let indicator;
let delivery;
export function connectOrders(after, status, onOrder) {
  indicator = status;
  delivery = onOrder;
  function mark(connected) {
    indicator.textContent = connected ? 'Đang nhận đơn trực tiếp' : 'Đang kết nối lại…';
    indicator.dataset.live = connected;
  }
  if (stream && stream.readyState !== EventSource.CLOSED) return mark(stream.readyState === EventSource.OPEN);
  stream = new EventSource('/api/admin/order-events?after=' + after);
  stream.onopen = () => mark(true);
  stream.onerror = () => {
    mark(false);
    if (stream.readyState === EventSource.CLOSED) indicator.textContent = 'Đã ngắt kết nối · Tải lại trang';
  };
  stream.onmessage = event => delivery(JSON.parse(event.data));
}

export function imagePicker({ node, field, selectField, images, api, notice }) {
  const box = node('div', undefined, 'image-picker');
  const preview = node('img');
  preview.alt = 'Ảnh xem trước';
  const fields = node('div', undefined, 'stack');
  const existing = selectField('Chọn từ thư viện', 'image', [['', 'Chọn ảnh…'], ...images.map(name => [name, name])]);
  const select = existing.lastChild;
  const upload = field('Hoặc tải ảnh mới', '', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
  const input = upload.lastChild;
  fields.append(existing, upload, node('small', 'JPG, PNG, WebP · Tối đa 5 MB, 16 triệu điểm ảnh. Ảnh mới sẽ được chuyển thành WebP.', 'muted'));
  box.append(preview, fields);
  let local;
  function update() {
    if (local) URL.revokeObjectURL(local);
    const file = input.files[0];
    preview.hidden = !file && !select.value;
    if (file) preview.src = local = URL.createObjectURL(file);
    else if (select.value) preview.src = '/api/admin/image?id=' + encodeURIComponent(select.value);
    else preview.removeAttribute('src');
  }
  select.onchange = () => { input.value = ''; update(); };
  input.onchange = () => {
    const file = input.files[0];
    notice.textContent = '';
    if (file && (file.size > 5242880 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type))) {
      input.value = '';
      notice.dataset.error = 'true';
      notice.textContent = 'Chọn ảnh JPG, PNG hoặc WebP không quá 5 MB.';
    }
    update();
  };
  async function save() {
    if (input.files.length) {
      const { image } = await api('/api/admin/images', 'POST', input.files[0]);
      select.add(new Option(image, image));
      select.value = image;
      input.value = '';
      update();
    }
    if (!select.value) throw new Error('Vui lòng chọn hoặc tải ảnh lên.');
    return select.value;
  }
  return { box, update, save, dispose() { if (local) URL.revokeObjectURL(local); } };
}

export function library(images, { node, button, api, refresh, error }) {
  const grid = node('div', undefined, 'library');
  for (const image of images) {
    const card = node('article', undefined, 'panel stack');
    const preview = node('img');
    preview.src = '/api/admin/image?id=' + encodeURIComponent(image.image_key);
    preview.alt = image.image_key;
    preview.loading = 'lazy';
    const remove = button('Xóa ảnh');
    remove.disabled = Boolean(image.uses);
    remove.onclick = async () => {
      if (!confirm('Xóa vĩnh viễn ảnh chưa sử dụng này khỏi thư viện?')) return;
      remove.disabled = true;
      try {
        await api('/api/admin/images?id=' + encodeURIComponent(image.image_key), 'DELETE');
        await refresh();
      } catch (e) { remove.disabled = false; error(e.message); }
    };
    card.append(preview, node('small', image.image_key), node('p', Math.ceil(image.size / 1024) + ' KB · ' + image.uses + ' sản phẩm', 'muted'), remove);
    grid.append(card);
  }
  return grid;
}
