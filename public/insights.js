// Newer views have more weight. A completed purchase has the strongest signal.
export function recommend(products, { viewed, bought }, current) {
  const purchased = new Set(bought);
  const recent = new Set(viewed);
  const sources = products.filter(p => purchased.has(p.id) || recent.has(p.id));
  function score(product) {
    return sources.reduce((sum, source) => {
      const weight = purchased.has(source.id) ? 6 : 4 / (1 + viewed.indexOf(source.id));
      const similar = Number(source.category === product.category) * 3 +
        Number(Boolean(product.studio) && source.studio === product.studio) * 2 +
        Number(Math.abs(source.price - product.price) <= source.price * 0.25);
      return sum + similar * weight;
    }, 0);
  }
  return products.filter(p => p.stock > 0 && !p.archived && p.id !== current && !purchased.has(p.id))
    .map(product => ({ product, score: score(product) * (recent.has(product.id) ? 0.25 : 1) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || b.product.featured - a.product.featured)
    .slice(0, 4).map(item => item.product);
}

export function revenuePanel({ api, node, link, table, addRow, formatMoney }) {
  const now = new Date(Date.now() + 7 * 3600000).toISOString();
  const section = node('section', undefined, 'sales');
  const toolbar = node('div', undefined, 'actions sales-tools');
  const mode = node('select');
  mode.setAttribute('aria-label', 'Hiển thị theo');
  mode.append(new Option('Theo ngày', 'day'), new Option('Theo tháng', 'month'));
  const month = node('input');
  Object.assign(month, { type: 'month', value: now.slice(0, 7), min: '2000-01', max: '2099-12' });
  month.setAttribute('aria-label', 'Chọn tháng');
  const year = node('select');
  year.setAttribute('aria-label', 'Chọn năm');
  for (let i = Number(now.slice(0, 4)); i >= 2000; i--) year.add(new Option(i, i));
  const results = node('div');
  results.setAttribute('aria-live', 'polite');
  const downloads = node('div', undefined, 'actions');
  toolbar.append(mode, month, year, downloads);
  section.append(toolbar, results);
  let version = 0;
  async function update() {
    const request = ++version;
    month.hidden = mode.value !== 'day';
    year.hidden = !month.hidden;
    const period = month.hidden ? year.value : month.value;
    downloads.replaceChildren();
    if (!period || !month.hidden && !month.checkValidity()) {
      results.textContent = 'Chọn tháng hợp lệ để xem báo cáo.';
      return;
    }
    const path = '/api/admin/revenue?period=' + encodeURIComponent(period);
    results.textContent = 'Đang tổng hợp doanh thu…';
    try {
      const { rows, totals } = await api(path);
      if (request !== version) return;
      downloads.append(link('Tải Excel', path + '&format=xlsx', 'button secondary'),
        link('Tải PDF', path + '&format=pdf', 'button primary'));
      const panel = node('div', undefined, 'panel');
      panel.append(node('p', 'Doanh thu sau giảm giá', 'section-label'), node('h2', formatMoney(totals.revenue)),
        node('p', totals.orders + ' đơn hoàn tất · Trong đó thanh toán mô phỏng ' + formatMoney(totals.demo), 'muted'));
      if (totals.orders) panel.append(chart(rows, formatMoney, node));
      else panel.append(node('p', 'Kỳ này chưa có đơn hoàn tất.', 'empty-sales'));
      panel.append(node('small', 'Tính theo ngày đặt hàng tại Việt Nam (UTC+7). Đơn chờ xử lý và đơn hủy được loại khỏi báo cáo.'));
      const { frame, rows: body } = table(['Kỳ', 'Đơn hoàn tất', 'Giảm giá', 'Doanh thu', 'Trong đó mô phỏng']);
      for (const row of rows) addRow(body, [row.label, row.orders, formatMoney(row.discount), formatMoney(row.revenue), formatMoney(row.demo)]);
      const details = node('details');
      details.append(node('summary', 'Bảng số liệu chi tiết'), frame);
      results.replaceChildren(panel, details);
    } catch (error) {
      if (request === version) results.textContent = error.message;
    }
  }
  toolbar.addEventListener('change', update);
  update();
  return section;
}

function chart(rows, formatMoney, node) {
  const frame = node('div', undefined, 'sales-chart');
  function svgElement(tag, attrs, content) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (content) el.textContent = content;
    return el;
  }
  const compact = window.matchMedia('(max-width: 680px)').matches;
  const width = compact ? 480 : Math.max(820, rows.length * 34 + 100);
  const svg = svgElement('svg', { viewBox: '0 0 ' + width + ' 255', role: 'img', 'aria-label': 'Doanh thu từng kỳ, đơn vị đồng' });
  const max = Math.max(1, ...rows.map(r => r.revenue));
  const spacing = (width - 105) / rows.length;
  const axis = new Intl.NumberFormat('vi-VN', { notation: 'compact', maximumFractionDigits: 1 });
  for (let i = 0; i <= 4; i++) {
    const y = 215 - i * 48;
    svg.append(svgElement('line', { x1: 90, x2: width - 10, y1: y, y2: y, stroke: '#33445b' }),
      svgElement('text', { x: 80, y: y + 4, 'text-anchor': 'end' }, axis.format(max * i / 4)));
  }
  rows.forEach((row, i) => {
    const x = 92 + spacing * (i + 0.5);
    const height = row.revenue ? Math.max(2, row.revenue / max * 192) : 0;
    const bar = svgElement('rect', { x: x - spacing * 0.32, y: 215 - height, width: spacing * 0.64, height, rx: 4, fill: '#38bdf8' });
    bar.append(svgElement('title', {}, row.label + ' · ' + formatMoney(row.revenue)));
    svg.append(bar);
    if (!compact || i % (rows.length === 12 ? 2 : 4) === 0) {
      svg.append(svgElement('text', { x, y: 238, 'text-anchor': 'middle' }, row.label.replace('Tháng ', 'T').split('/')[0]));
    }
  });
  frame.append(svg);
  return frame;
}
