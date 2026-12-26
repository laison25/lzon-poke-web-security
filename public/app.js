import { setText } from './dom-text.js';

const app = document.querySelector('#app');
const $ = (selector) => document.querySelector(selector);
const template = (name) => $(`#${name}-template`).content.cloneNode(true);
const roleLabel = { admin: 'Quản trị viên', member: 'Thành viên' };
const viewLabel = { twofactor: 'Xác thực hai lớp', users: 'Người dùng', audit: 'Nhật ký hoạt động', checks: 'Quản lý & Kiểm thử bảo mật', overview: 'Tổng quan',
  profile: 'Hồ sơ cá nhân', sessions: 'Phiên đăng nhập', activity: 'Lịch sử bảo mật', password: 'Đổi mật khẩu' };
const eventLabel = {
  otp_enabled: 'Bật xác thực hai lớp', otp_failed: 'Sai mã xác thực', otp_disabled: 'Tắt xác thực hai lớp',
  reset_requested: 'Yêu cầu đặt lại mật khẩu', password_reset: 'Đặt lại mật khẩu qua email',
  reset_delivery_failed: 'Không gửi được thư đặt lại mật khẩu', image_uploaded: 'Tải ảnh lên', image_deleted: 'Xóa ảnh',
  admin_created: 'Tạo quản trị viên', registered: 'Đăng ký tài khoản', login: 'Đăng nhập',
  login_failed: 'Đăng nhập thất bại', logout: 'Đăng xuất', profile_updated: 'Cập nhật hồ sơ',
  password_changed: 'Đổi mật khẩu', role_admin: 'Cấp quyền quản trị', role_member: 'Chuyển về thành viên',
  account_enabled: 'Mở khóa tài khoản', account_disabled: 'Khóa tài khoản', session_revoked: 'Kết thúc phiên khác',
  order_created: 'Đặt đơn hàng', payment_demo: 'Xác nhận thanh toán mô phỏng',
  product_updated: 'Cập nhật sản phẩm', order_status_updated: 'Cập nhật trạng thái đơn hàng',
  security_checks: 'Chạy kiểm chứng bảo mật',
};
const date = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium' });
const dateTime = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium', timeStyle: 'short' });
let session;
const requestedPage = new URLSearchParams(location.search).get('next');
const nextPage = ['/checkout', '/orders', '/wishlist', '/shop-admin'].includes(requestedPage) ? requestedPage : null;
const requestedView = new URLSearchParams(location.search).get('view');
const initialMode = new URLSearchParams(location.search).get('mode') === 'register' ? 'register' : 'login';

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  if (className) node.className = className;
  return node;
}

function notice(node, message, error = false) {
  if (!node?.isConnected) return;
  node.dataset.error = error;
  node.textContent = message;
  node.hidden = !message;
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session && method !== 'GET') headers['X-CSRF-Token'] = session.csrf;
  let response;
  try {
    response = await fetch(path, { method, headers, body: JSON.stringify(body) });
  } catch {
    throw new Error('Không kết nối được với máy chủ. Vui lòng thử lại.');
  }
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && session) renderAuth('login', '', data.message, true);
    throw Object.assign(new Error(data.message), { status: response.status });
  }
  return data;
}

function bindForm(form, messageNode, submit) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    notice(messageNode, '');
    try {
      await submit(Object.fromEntries(new FormData(form)));
    } catch (error) {
      notice(messageNode, error.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

function renderAuth(mode = 'login', email = '', message = '', error = false) {
  session = undefined;
  const register = mode === 'register';
  app.replaceChildren(template('auth'));
  app.removeAttribute('aria-busy');
  const form = $('#auth-form');
  const password = $('#auth-password');
  const messageNode = $('#auth-notice');
  const toggle = $('.reveal');
  const switchButton = $('#auth-switch');
  $('#forgot').hidden = register;
  $('#forgot').onclick = () => recoveryForm(null, form.elements.email.value);
  $('#auth-title').textContent = register ? 'Tạo tài khoản' : 'Đăng nhập';
  $('#auth-intro').textContent = register ? 'Tạo tài khoản để đặt hàng và lưu những mẫu figure bạn thích.' : 'Đăng nhập để xem bộ sưu tập yêu thích và theo dõi đơn hàng.';
  $('#auth-submit').textContent = register ? 'Tạo tài khoản' : 'Đăng nhập';
  $('#register-name').hidden = !register;
  form.elements.name.required = register;
  form.elements.email.value = email;
  password.autocomplete = register ? 'new-password' : 'current-password';
  $('#password-hint').hidden = !register;
  if (register) password.setAttribute('aria-describedby', 'password-hint');
  $('#switch-label').textContent = register ? 'Đã có tài khoản?' : 'Chưa có tài khoản?';
  switchButton.textContent = register ? 'Đăng nhập' : 'Đăng ký';
  switchButton.addEventListener('click', () => {
    renderAuth(register ? 'login' : 'register', form.elements.email.value);
    $('#auth-title').focus();
  });
  toggle.addEventListener('click', () => {
    const hidden = password.type === 'password';
    password.type = hidden ? 'text' : 'password';
    toggle.textContent = hidden ? 'Ẩn' : 'Hiện';
    toggle.setAttribute('aria-pressed', String(hidden));
  });
  notice(messageNode, message, error);
  bindForm(form, messageNode, async (body) => {
    switchButton.disabled = true;
    try {
      const result = await api(`/api/${mode}`, { method: 'POST', body });
      if (result.requiresOtp) {
        $('#login-code').hidden = false;
        form.elements.code.disabled = false;
        form.elements.code.required = true;
        form.elements.code.focus();
        $('#auth-submit').textContent = 'Xác nhận đăng nhập';
        $('#auth-intro').textContent = 'Nhập mã từ Google Authenticator hoặc mã dự phòng. Nếu vừa dùng mã trên điện thoại, hãy chờ mã mới.';
        return;
      }
      if (register) {
        renderAuth('login', body.email, result.message);
        $('#auth-title').focus();
      } else {
        session = await api('/api/me');
        renderShell();
      }
    } finally {
      switchButton.disabled = false;
    }
  });
}

function recoveryForm(token, email = '') {
  session = undefined;
  app.replaceChildren(template('auth'));
  app.removeAttribute('aria-busy');
  const form = $('#auth-form');
  const info = $('#auth-notice');
  $('#auth-title').textContent = token ? 'Đặt lại mật khẩu' : 'Quên mật khẩu';
  $('#auth-intro').textContent = token ? 'Mật khẩu mới cần từ 15 đến 128 ký tự.' : 'Nhập email của tài khoản để nhận liên kết có hiệu lực trong 15 phút.';
  $('#switch-label').textContent = '';
  $('#auth-switch').textContent = 'Quay lại đăng nhập';
  $('#auth-switch').onclick = () => renderAuth('login', email);
  const submit = $('#auth-submit');
  form.replaceChildren();
  function add(label, name, type, autocomplete) {
    const wrap = element('label', label);
    const input = Object.assign(element('input'), { name, type, autocomplete, required: true });
    wrap.append(input);
    form.append(wrap);
    return input;
  }
  if (token) {
    add('Mật khẩu mới', 'password', 'password', 'new-password');
    add('Nhập lại mật khẩu', 'confirmation', 'password', 'new-password');
  } else add('Email', 'email', 'email', 'username').value = email;
  submit.textContent = token ? 'Đặt lại mật khẩu' : 'Gửi liên kết';
  form.append(submit);
  bindForm(form, info, async body => {
    if (token && body.password !== body.confirmation) throw new Error('Hai mật khẩu chưa khớp.');
    const result = await api(token ? '/api/reset-password' : '/api/forgot-password',
      { method: 'POST', body: token ? { token, password: body.password } : { email: body.email } });
    if (form.isConnected) renderAuth('login', body.email || '', result.message);
  });
}

async function renderFactor(messageNode) {
  const form = $('#factor-form');
  const submit = form.querySelector('button');
  const { password, code } = form.elements;
  const status = $('#factor-status');
  const revealCode = hint => {
    code.disabled = false;
    code.placeholder = hint;
    code.closest('label').hidden = false;
  };
  try {
    const { available, enabled, remaining } = await api('/api/me/2fa');
    if (!form.isConnected) return;
    status.textContent = enabled ? 'Đang bật · Còn ' + remaining + ' mã dự phòng' : 'Chưa bật';
    if (!available && !enabled) {
      status.textContent = 'Máy chủ chưa cấu hình xác thực hai lớp.';
      password.disabled = true;
      return;
    }
    let step = enabled ? 'disable' : 'setup';
    if (enabled) {
      revealCode('Mã mới hoặc mã dự phòng');
      submit.textContent = 'Tắt xác thực hai lớp';
    }
    submit.disabled = false;
    bindForm(form, messageNode, async body => {
      const result = await api('/api/me/2fa/' + step, { method: 'POST', body });
      if (!form.isConnected) return;
      form.reset();
      if (step === 'setup') {
        step = 'confirm';
        password.disabled = true;
        password.closest('label').hidden = true;
        $('#pair-device').hidden = false;
        $('#pair-qr').src = result.qr;
        $('#pair-key').textContent = result.secret;
        status.textContent = 'Quét mã để liên kết thiết bị';
        revealCode('6 chữ số trên điện thoại');
        submit.textContent = 'Xác nhận và bật';
        code.focus();
      } else if (step === 'confirm') {
        form.remove();
        $('#backup').hidden = false;
        $('#backup-list').textContent = result.codes.join('\n');
        $('#backup-done').onclick = () => showView('twofactor');
        notice(messageNode, 'Đã bật xác thực hai lớp. Các phiên khác đã kết thúc.');
      } else {
        showView('twofactor');
        notice(messageNode, 'Đã tắt xác thực hai lớp.');
      }
    });
  } catch (error) { if (form.isConnected) notice(messageNode, error.message, true); }
}

function initial(name) {
  return [...name.trim()][0]?.toLocaleUpperCase('vi') || '?';
}

function updateIdentity() {
  $('#identity-initial').textContent = initial(session.user.name);
  setText($('#identity-name'), session.user.name);
  $('#identity-role').textContent = roleLabel[session.user.role];
}

function renderShell() {
  if (nextPage) {
    location.replace(nextPage);
    return;
  }
  app.replaceChildren(template('shell'));
  app.removeAttribute('aria-busy');
  updateIdentity();
  const isAdmin = session.user.role === 'admin';
  $('#admin-label').hidden = !isAdmin;
  $('#shop-admin-link').hidden = !isAdmin;
  for (const button of document.querySelectorAll('[data-view]')) {
    const view = button.dataset.view;
    button.hidden = !isAdmin && ['users', 'audit', 'checks'].includes(view);
    button.addEventListener('click', () => showView(view));
  }
  $('#logout').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const messageNode = $('#dash-notice');
    button.disabled = true;
    try {
      await api('/api/logout', { method: 'POST' });
      renderAuth('login', '', 'Bạn đã đăng xuất.');
      $('#auth-title').focus();
    } catch (error) {
      notice(messageNode, error.message, true);
    } finally {
      button.disabled = false;
    }
  });
  const adminViews = ['users', 'audit', 'checks'];
  const defaultView = isAdmin
    ? (requestedView === 'twofactor' ? requestedView : adminViews.includes(requestedView) ? requestedView : 'users')
    : (['overview', 'profile', 'sessions', 'activity', 'password', 'twofactor'].includes(requestedView) ? requestedView : 'overview');
  showView(defaultView);
}

const renderView = { twofactor: renderFactor, users: renderUsers, audit: renderAudit, checks: renderChecks, overview: renderOverview,
  profile: renderProfile, sessions: renderSessions, activity: renderActivity, password: renderPassword };

function renderChecks(messageNode) {
  const run = $('#run-checks');
  const save = $('#save-checks');
  const rows = $('#check-rows');
  const table = $('#check-table');
  const summary = $('#check-summary');
  const environment = $('#check-environment');
  const dbNode = $('#sec-db');
  const recordsNode = $('#sec-records');
  const sessionsNode = $('#sec-sessions');
  const cookieNode = $('#sec-cookie');
  const failedNode = $('#sec-failed');
  const lockedNode = $('#sec-locked');
  const auditNode = $('#sec-audit');
  const lastRunNode = $('#sec-last-run');
  const originNode = $('#sec-origin');
  const httpsBadge = $('#sec-https-badge');
  const headersNode = $('#sec-headers');
  const time = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Ho_Chi_Minh' });
  let report;

  async function loadStatus() {
    try {
      const status = await api('/api/admin/security-status');
      if (!dbNode.isConnected) return;
      const { configuration: cfg, metrics } = status;
      setText(dbNode, cfg.database === 'postgres' ? 'PostgreSQL' : 'SQLite (cục bộ)');
      setText(recordsNode, `${metrics.totalUsers} tài khoản · ${metrics.totalProducts} sản phẩm · ${metrics.totalOrders} đơn`);
      setText(sessionsNode, metrics.activeSessions);
      setText(cookieNode, `Cookie: ${cfg.cookieName} (${cfg.secureCookie ? 'Secure + HttpOnly' : 'HttpOnly'})`);
      setText(failedNode, metrics.failedLogins);
      setText(lockedNode, `${metrics.lockedAccounts} tài khoản đang bị khóa`);
      setText(auditNode, metrics.totalAudit);
      setText(lastRunNode, metrics.lastCheck ? `Kiểm thử gần nhất: ${dateTime.format(metrics.lastCheck.created_at)}` : 'Chưa ghi nhận lần chạy');
      setText(originNode, `Origin chuẩn: ${cfg.origin} · HSTS: ${cfg.hsts ? 'Bật' : 'Chỉ bật trên HTTPS'}`);
      setText(httpsBadge, cfg.https ? 'HTTPS + Secure Cookie' : 'HTTP cục bộ');
      httpsBadge.className = cfg.https ? 'pill pass' : 'pill';
      headersNode.replaceChildren(...cfg.headers.map((header) => element('span', header, 'header-badge')));
    } catch (error) {
      if (dbNode.isConnected) notice(messageNode, error.message, true);
    }
  }

  run.addEventListener('click', async () => {
    run.disabled = true;
    save.disabled = true;
    table.hidden = true;
    summary.textContent = 'Đang chạy 10 bài kiểm thử trong môi trường cô lập…';
    notice(messageNode, '');
    try {
      report = await api('/api/admin/security-checks', { method: 'POST' });
      if (!run.isConnected) return;
      rows.replaceChildren();
      report.results.forEach((item, index) => {
        const row = rows.insertRow();
        setText(row.insertCell(), index + 1);
        for (const value of [item.name, item.purpose, item.input, item.response, `${time.format(new Date(item.startedAt))} · ${item.durationMs} ms`]) {
          setText(row.insertCell(), value);
        }
        row.insertCell().append(element('span', item.result, item.result === 'PASS' ? 'pill pass' : 'pill fail'));
      });
      const passed = report.results.filter(({ result }) => result === 'PASS').length;
      const failed = report.results.length - passed;
      const totalMs = report.results.reduce((sum, item) => sum + item.durationMs, 0);
      summary.textContent = `Kết quả thực tế: ${passed}/${report.results.length} PASS · ${failed} FAIL · Tổng thời lượng ${totalMs} ms`;
      environment.textContent = `Môi trường kiểm thử: ${report.environment}. Máy chủ đang chạy: ${report.configuration.database} · ${report.configuration.origin} · Cookie ${report.configuration.cookieName} (Secure ${report.configuration.secureCookie ? 'bật' : 'tắt'}).`;
      table.hidden = false;
      save.disabled = false;
      void loadStatus();
    } catch (error) {
      summary.textContent = 'Chưa có kết quả cho lần chạy này.';
      notice(messageNode, error.message, true);
    } finally { run.disabled = false; }
  });
  save.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = element('a');
    link.href = url;
    link.download = 'kiem-thu-bao-mat-lzon-poke.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  void loadStatus();
}

function showView(view) {
  const area = $('#view');
  const messageNode = $('#dash-notice');
  for (const button of document.querySelectorAll('[data-view]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('#section-label').textContent = viewLabel[view];
  notice(messageNode, '');
  area.replaceChildren(template(view));
  area.classList.remove('view-enter');
  // eslint-disable-next-line no-empty-function
  void area.offsetHeight; // reflow để restart animation
  area.classList.add('view-enter');
  area.querySelector('h1').focus();
  renderView[view](messageNode);
}

function renderProfile(messageNode) {
  const form = $('#profile-form');
  form.elements.name.value = session.user.name;
  form.elements.email.value = session.user.email;
  form.elements.role.value = roleLabel[session.user.role];
  bindForm(form, messageNode, async ({ name }) => {
    const result = await api('/api/me', { method: 'PATCH', body: { name } });
    if (!session) return;
    session.user.name = name.trim();
    updateIdentity();
    if (form.isConnected) notice(messageNode, result.message);
  });
}

function renderPassword(messageNode) {
  const form = $('#password-form');
  bindForm(form, messageNode, async ({ currentPassword, password, confirmation }) => {
    if (password !== confirmation) throw new Error('Mật khẩu mới và phần nhập lại chưa khớp.');
    const result = await api('/api/password', { method: 'POST', body: { currentPassword, password } });
    renderAuth('login', session?.user.email, result.message);
    $('#auth-title').focus();
  });
}

function emptyRow(tbody, columns, message) {
  const row = tbody.insertRow();
  const cell = row.insertCell();
  cell.colSpan = columns;
  cell.className = 'muted';
  cell.textContent = message;
}

async function renderOverview(messageNode) {
  const count = $('#overview-sessions');
  const lastLogin = $('#overview-login');
  $('#overview-greeting').textContent = `Xin chào, ${session.user.name}`;
  $('#overview-email').textContent = session.user.email;
  $('#overview-role').textContent = roleLabel[session.user.role];
  for (const button of $('#view').querySelectorAll('[data-open]')) {
    button.addEventListener('click', () => showView(button.dataset.open));
  }
  try {
    const { sessions, lastLogin: loginTime } = await api('/api/me/security');
    count.textContent = sessions.length;
    lastLogin.textContent = loginTime === null ? '—' : dateTime.format(loginTime);
  } catch (error) {
    if (count.isConnected) notice(messageNode, error.message, true);
  }
}

function renderSessions(messageNode) {
  const rows = $('#session-rows');
  const dialog = $('#revoke-dialog');
  const summary = $('#revoke-summary');
  const dialogNotice = $('#revoke-notice');
  const form = $('#revoke-form');
  let selected;

  async function load() {
    rows.replaceChildren();
    emptyRow(rows, 4, 'Đang tải danh sách phiên…');
    try {
      const { sessions } = await api('/api/me/security');
      if (!rows.isConnected) return;
      rows.replaceChildren();
      if (!sessions.length) emptyRow(rows, 4, 'Không có phiên hoạt động.');
      for (const item of sessions) {
        const row = rows.insertRow();
        row.insertCell().textContent = item.browser;
        row.insertCell().textContent = dateTime.format(item.created_at);
        row.insertCell().textContent = dateTime.format(item.expires_at);
        const action = row.insertCell();
        if (item.current) {
          action.append(element('span', 'Phiên hiện tại', 'pill'));
        } else {
          const revoke = element('button', 'Kết thúc phiên', 'secondary');
          revoke.addEventListener('click', () => {
            selected = item.reference;
            summary.textContent = `Trình duyệt ${item.browser}, đăng nhập lúc ${dateTime.format(item.created_at)}.`;
            notice(dialogNotice, '');
            dialog.showModal();
          });
          action.append(revoke);
        }
      }
    } catch (error) {
      if (!rows.isConnected) return;
      rows.replaceChildren();
      notice(messageNode, error.message, true);
    }
  }

  $('#cancel-revoke').addEventListener('click', () => dialog.close());
  bindForm(form, dialogNotice, async () => {
    const result = await api('/api/me/sessions', { method: 'DELETE', body: { reference: selected } });
    if (!rows.isConnected) return;
    dialog.close();
    notice(messageNode, result.message);
    load();
  });
  load();
}

async function renderActivity(messageNode) {
  const rows = $('#activity-rows');
  emptyRow(rows, 2, 'Đang tải lịch sử…');
  try {
    const { events } = await api('/api/me/security');
    if (!rows.isConnected) return;
    rows.replaceChildren();
    if (!events.length) emptyRow(rows, 2, 'Chưa có hoạt động.');
    for (const event of events) {
      const row = rows.insertRow();
      row.insertCell().textContent = eventLabel[event.event] || event.event;
      row.insertCell().textContent = dateTime.format(event.created_at);
    }
  } catch (error) {
    if (!rows.isConnected) return;
    rows.replaceChildren();
    notice(messageNode, error.message, true);
  }
}

function renderUsers(messageNode) {
  const form = $('#filters');
  const rows = $('#users-rows');
  const previous = $('#previous');
  const next = $('#next');
  const counter = $('#results-count');
  const dialog = $('#edit-dialog');
  const editForm = $('#edit-form');
  const editNotice = $('#edit-notice');
  const stats = [$('#stat-total'), $('#stat-active'), $('#stat-admins')];
  let page = 1;
  let request = 0;
  let selected;
  let filters = new URLSearchParams();

  function edit(user) {
    selected = user;
    dialog.querySelector('#edit-email').textContent = user.email;
    editForm.elements.role.value = user.role;
    editForm.elements.active.value = String(Boolean(user.active));
    notice(editNotice, '');
    dialog.showModal();
  }

  function appendUser(user) {
    const row = rows.insertRow();
    const profile = element('div', undefined, 'person');
    const avatar = element('span', initial(user.name), 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    const identity = element('div');
    identity.append(element('strong', user.name), element('small', user.email));
    profile.append(avatar, identity);
    row.insertCell().append(profile);
    row.insertCell().textContent = roleLabel[user.role];
    row.insertCell().append(element('span', user.active ? 'Hoạt động' : 'Đã khóa', user.active ? 'pill' : 'pill inactive'));
    row.insertCell().textContent = date.format(user.created_at);
    const action = row.insertCell();
    if (user.id === session.user.id) {
      action.textContent = 'Bạn';
    } else {
      const button = element('button', 'Chỉnh sửa', 'secondary');
      button.setAttribute('aria-label', `Chỉnh sửa ${user.email}`);
      button.addEventListener('click', () => edit(user));
      action.append(button);
    }
  }

  async function load(targetPage) {
    const sequence = ++request;
    previous.disabled = next.disabled = true;
    counter.textContent = 'Đang tải danh sách…';
    const params = new URLSearchParams(filters);
    params.set('page', targetPage);
    try {
      const result = await api(`/api/admin/users?${params}`);
      if (sequence !== request || !rows.isConnected) return;
      const pageCount = Math.max(1, Math.ceil(result.total / 10));
      if (targetPage > pageCount) return load(pageCount);
      page = result.page;
      rows.replaceChildren();
      if (result.users.length) result.users.forEach(appendUser);
      else emptyRow(rows, 5, 'Không tìm thấy tài khoản phù hợp.');
      stats[0].textContent = result.stats.total;
      stats[1].textContent = result.stats.active;
      stats[2].textContent = result.stats.admins;
      previous.disabled = page <= 1;
      next.disabled = page >= pageCount;
      counter.textContent = `${result.total} tài khoản · Trang ${page}/${pageCount}`;
    } catch (error) {
      if (sequence !== request || !rows.isConnected) return;
      counter.textContent = 'Không tải được danh sách.';
      notice(messageNode, error.message, true);
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    filters = new URLSearchParams(new FormData(form));
    notice(messageNode, '');
    load(1);
  });
  previous.addEventListener('click', () => load(page - 1));
  next.addEventListener('click', () => load(page + 1));
  $('#cancel-edit').addEventListener('click', () => dialog.close());
  bindForm(editForm, editNotice, async ({ role, active }) => {
    const result = await api('/api/admin/users', {
      method: 'PATCH', body: { id: selected.id, role, active: active === 'true' },
    });
    if (!dialog.isConnected) return;
    dialog.close();
    notice(messageNode, result.message);
    load(page);
  });
  load(1);
}

async function renderAudit(messageNode) {
  const rows = $('#audit-rows');
  emptyRow(rows, 4, 'Đang tải nhật ký…');
  try {
    const { events } = await api('/api/admin/audit');
    if (!rows.isConnected) return;
    rows.replaceChildren();
    if (!events.length) emptyRow(rows, 4, 'Chưa có sự kiện.');
    for (const event of events) {
      const row = rows.insertRow();
      for (const item of [eventLabel[event.event] || event.event, event.actor, event.target, dateTime.format(event.created_at)]) {
        row.insertCell().textContent = item || '—';
      }
    }
  } catch (error) {
    if (!rows.isConnected) return;
    rows.replaceChildren();
    notice(messageNode, error.message, true);
  }
}

const resetToken = new URLSearchParams(location.hash.slice(1)).get('reset');
if (resetToken) {
  history.replaceState(null, '', '/account');
  recoveryForm(resetToken);
} else try {
  session = await api('/api/me');
  renderShell();
} catch (error) {
  const showError = error.status !== 401;
  renderAuth(initialMode, '', showError ? error.message : '', showError);
}
