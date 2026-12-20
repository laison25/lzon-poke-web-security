import { fileURLToPath } from 'node:url';

const hour = 3600000;
const offset = 7 * hour;
const number = new Intl.NumberFormat('vi-VN');
const money = amount => number.format(amount) + ' ₫';
const pad = n => String(n).padStart(2, '0');

// Group by order creation time in Việt Nam (UTC+7). Include only completed orders.
export async function salesReport(db, period) {
  const [year, month] = period.split('-').map(Number);
  const start = Date.UTC(year, (month || 1) - 1, 1) - offset;
  const end = Date.UTC(year, month || 12, 1) - offset;
  const count = month ? (end - start) / (24 * hour) : 12;
  const rows = Array.from({ length: count }, (_, index) => ({
    label: month ? pad(index + 1) + '/' + pad(month) : 'Tháng ' + pad(index + 1),
    orders: 0, discount: 0, revenue: 0, demo: 0,
  }));
  const sales = await db.all(`SELECT created_at, total, discount, payment FROM shop_orders
    WHERE status = 'completed' AND created_at >= ? AND created_at < ?`, start, end);
  for (const sale of sales) {
    const date = new Date(sale.created_at + offset);
    const bucket = rows[month ? date.getUTCDate() - 1 : date.getUTCMonth()];
    bucket.orders++;
    bucket.revenue += sale.total;
    bucket.discount += sale.discount;
    if (sale.payment === 'demo') bucket.demo += sale.total;
  }
  const totals = { label: 'Tổng', orders: 0, discount: 0, revenue: 0, demo: 0 };
  for (const row of rows) for (const key of ['orders', 'discount', 'revenue', 'demo']) totals[key] += row[key];
  return { period, rows, totals };
}

const headings = ['Kỳ', 'Đơn hoàn tất', 'Giảm giá', 'Doanh thu', 'Trong đó mô phỏng'];
const values = row => [row.label, row.orders, row.discount, row.revenue, row.demo];
const note = 'Theo ngày đặt (UTC+7), chỉ tính đơn hoàn tất. Doanh thu sau giảm giá, gồm cả thanh toán mô phỏng.';

async function excel(report) {
  const { default: write } = await import('write-excel-file/node');
  const band = { fontWeight: 'bold', backgroundColor: '#16355B', color: '#FFFFFF', height: 25 };
  const data = [
    [{ value: 'Lzon Poke   /   Báo cáo doanh thu   /   ' + report.period, ...band, span: 5, fontSize: 14 }],
    [{ value: note, span: 5, height: 24 }],
    headings.map(value => ({ value, ...band })),
    ...[...report.rows, report.totals].map(row => values(row).map((value, index) => ({
      value, height: 21, ...(index >= 2 ? { format: '#,##0" ₫"' } : {}), ...(row === report.totals ? band : {}),
    }))),
  ];
  return write(data, { sheet: 'Doanh thu', columns: [15, 18, 22, 24, 26].map(width => ({ width })) }).toBuffer();
}

async function pdf(report) {
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: 'Lzon Poke • ' + report.period } });
  const chunks = [];
  const ready = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  for (const [key, weight] of [['body', '400Regular'], ['bold', '700Bold']]) {
    doc.registerFont(key, fileURLToPath(new URL(`./node_modules/@expo-google-fonts/be-vietnam-pro/${weight}/BeVietnamPro_${weight}.ttf`, import.meta.url)));
  }
  doc.rect(0, 0, 596, 112).fill('#102545');
  doc.fillColor('#78DCFF').font('bold').fontSize(11).text('LZON POKE     /     ' + report.period, 32, 23);
  doc.fillColor('white').fontSize(22).text('Báo cáo doanh thu', 32, 47);
  doc.font('body').fontSize(9).text(note, 32, 85);
  const widths = [76, 78, 112, 125, 140];
  function line(y, cells, strong, stripe) {
    doc.rect(32, y, 531, 19).fill(strong ? '#184579' : stripe ? '#EDF4FB' : '#FFFFFF');
    let x = 32;
    cells.forEach((text, i) => {
      doc.fillColor(strong ? '#FFFFFF' : '#172B46').font(strong ? 'bold' : 'body').fontSize(8.6)
        .text(String(text), x + 6, y + 4, { width: widths[i] - 12, align: i ? 'right' : 'left', lineBreak: false });
      x += widths[i];
    });
  }
  line(132, headings, true);
  [...report.rows, report.totals].forEach((row, i) => line(151 + i * 19,
    values(row).map((v, index) => index >= 2 ? money(v) : v), row === report.totals, i % 2));
  doc.fillColor('#486382').font('body').fontSize(9).text('Lzon Poke   •   Tạo ngày ' +
    new Date().toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }), 32, 789);
  doc.end();
  return ready;
}

export function reportRoute(db, { fail, limit }) {
  return async ({ url, user, res }) => {
    const period = url.searchParams.get('period') || '';
    const format = url.searchParams.get('format') || 'json';
    if (!/^20\d{2}(-(0[1-9]|1[0-2]))?$/.test(period) || !['json', 'xlsx', 'pdf'].includes(format)) {
      fail(400, 'Kỳ hoặc định dạng báo cáo không hợp lệ.');
    }
    if (format !== 'json') limit('report:' + user.id, 40);
    const report = await salesReport(db, period);
    if (format === 'json') return report;
    const bytes = format === 'xlsx' ? await excel(report) : await pdf(report);
    res.setHeader('Content-Type', format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Lzon-Poke-${period}.${format}"`);
    res.end(bytes);
  };
}
