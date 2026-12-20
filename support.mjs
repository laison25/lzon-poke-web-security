// This route only sees public inventory. Order summaries require the authenticated orders API.
const fold = (text) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replaceAll('đ', 'd').replace(/\s+/g, ' ').trim();

const topics = [
  [/\b(ma giam|giam gia|khuyen mai|uu dai|voucher|coupon|lzon10|freeship|figure500)\b/,
    'Nhập một mã ở giỏ hàng rồi chọn “Áp dụng mã”.\n• LZON10 giảm 10%, tối đa 500.000 ₫.\n• FREESHIP giảm trực tiếp 150.000 ₫.\n• FIGURE500 giảm 500.000 ₫ cho đơn từ 5 triệu.', 'cart'],
  [/\b(thanh toan|tra tien|cod|chuyen khoan|momo|vietqr|the ngan hang|quet qr)\b/,
    'Bạn có thể chọn COD và trả tiền khi nhận hàng. Chuyển khoản, VietQR, ví điện tử và thẻ trên trang này chỉ là mô phỏng. Bạn đừng chuyển tiền thật nhé.', 'cart'],
  [/\b(giao hang|van chuyen|ship|dong goi|giao bao lau|giao tan noi|cuoc phi)\b/,
    'Shop đóng gói chống sốc. Bạn có thể theo dõi trạng thái trong mục Đơn hàng. Để xác nhận phí và thời gian giao theo khu vực, hãy nhắn shop qua Messenger.', 'contact'],
  [/\b(bao hanh|doi hang|gap nhan vien|lien he|tu van vien|messenger|nhan vien)\b/,
    'Bạn nhắn trực tiếp cho shop qua Messenger nhé. Nếu cần hỗ trợ đơn đã mua, hãy chuẩn bị mã đơn. Đừng gửi mật khẩu hoặc mã OTP.', 'contact'],
  [/\b(dia chi|shop o dau|cua hang o dau|email)\b/,
    'Lzon Poke ở 11 Bis Kỳ Sơn, Quận 1, TP. Hồ Chí Minh. Bạn có thể liên hệ qua LzonPoke@gmail.com hoặc Messenger.', 'contact'],
  [/\b(cach mua|mua the nao|dat hang|gio hang)\b/,
    'Chọn mẫu còn hàng, thêm vào giỏ rồi kiểm tra số lượng và mã giảm giá. Đăng nhập trước khi đặt hàng, điền thông tin nhận hàng và chọn phương thức thanh toán.', 'cart'],
];

function productQuery(text) {
  const filters = {};
  // Accept "dưới 2 triệu", "1,5tr", "950k" and grouped amounts such as "1.500.000đ".
  const amount = /\b(duoi|tren|tu|den|toi da|khong qua|ngan sach|tam|khoang)?\s*(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d{1,2})?)\s*(trieu|tr|k|nghin|ngan|vnd|d)?\b/g;
  const expanded = text.replace(/\b(?:tu )?(\d+(?:[.,]\d{1,2})?)\s*(?:den|-)\s*(\d+(?:[.,]\d{1,2})?)\s*(trieu|tr|k|nghin|ngan)\b/g,
    'tu $1 $3 den $2 $3');
  const remaining = expanded.replace(amount, (raw, bound, digits, unit, offset) => {
    if ((!unit && digits.length < 5) || expanded[offset - 1] === '-') return raw;
    const multiplier = { trieu: 1e6, tr: 1e6, k: 1e3, nghin: 1e3, ngan: 1e3 }[unit] || 1;
    const value = Math.round(Number(digits.replace(/[.,](?=\d{3})/g, '').replace(',', '.')) * multiplier);
    if (!Number.isSafeInteger(value) || value <= 0 || value > 1e9) return raw;
    if (bound === 'tu' || bound === 'tren') filters.min = value + Number(bound === 'tren');
    else filters.max = value - Number(bound === 'duoi');
    return ' ';
  });
  const budget = filters.max !== undefined || filters.min !== undefined;
  const cheap = /\b(gia re|re nhat)\b/.test(text);
  const q = remaining.replace(/[^a-z0-9-]+/g, ' ')
    .replace(/\b(con bao nhieu|bao nhieu|kich thuoc|ton kho|trong kho|het hang|con hang|co san|mo hinh|san pham|goi y|tu van|tim kiem|gia re|re nhat|ban chay|noi bat|xin chao|cam on|ngan sach|phu hop|thong tin|chi tiet|cua hang|dang ban)\b/g, ' ')
    .replace(/\b(cho|minh|toi|em|ban|muon|can|xem|mua|giup|shop|oi|tim|gia|bao|nhieu|tien|con|hang|khong|ko|k|co|nao|mau|loai|gi|may|cai|size|cao|cm|la|cua|voi|nhe|nha|a|vay|sku|ma|tu|den|tam|khoang|nhung|cac|nay|hien|dang|duoc|xin|mot|vai|ben)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!q && !budget && !cheap && !/\b(noi bat|ban chay|co san|con hang|goi y|mo hinh|san pham)\b/.test(text)) return null;
  if (q.length > 100 || q.split(' ').length > 12) return null;
  return { ...filters, q, sort: cheap || budget ? 'low' : 'featured', available: cheap || budget || !q };
}

export async function answerQuestion(message, findProducts) {
  const text = fold(message);
  if (/^(xin chao|chao|hi|hello|alo|hey|shop oi|cam on|thank(s| you)?)( shop| ban| nhe)?[!. ]*$/.test(text)) {
    return { text: 'Mình có thể tìm theo tên, mã sản phẩm hoặc ngân sách. Bạn đang muốn tìm mẫu nào?' };
  }
  if (/\b(huy don|doi tra|tra hang|hoan tien)\b/.test(text)) {
    return { text: 'Để đổi, trả hoặc hủy đơn, bạn liên hệ trực tiếp với shop và cung cấp mã đơn nhé.', action: 'contact' };
  }
  const order = text.match(/(?:#|\bdon(?: hang)?(?: so)?)\s*(\d+)\b/);
  if (order || /\b(tra cuu don|don cua|don moi|kiem tra don|theo doi don|ma don|don dang|don da)\b/.test(text) ||
      (/\bdon hang\b/.test(text) && !/\b(giam|ma|thanh toan|phi ship)\b/.test(text))) {
    if (order && (!Number.isSafeInteger(Number(order[1])) || Number(order[1]) < 1)) {
      return { text: 'Bạn kiểm tra lại mã đơn nhé. Ví dụ, nhập “Đơn #12”.' };
    }
    return { action: 'orders', id: order ? Number(order[1]) : null };
  }
  for (const [pattern, answer, action] of topics) {
    if (pattern.test(text)) return { text: answer, action };
  }
  const filters = productQuery(text.replace(/\b(tra cuu|kiem tra)\b/g, ' '));
  if (!filters) return { text: 'Bạn thử nhập tên mẫu như “Pikachu”, mã SKU hoặc ngân sách như “dưới 2 triệu” nhé.' };
  const matches = await findProducts({ ...filters, preview: true });
  if (!matches.length) return { text: 'Mình chưa tìm thấy mẫu phù hợp. Bạn thử tên ngắn hơn, đổi mức giá hoặc nhắn shop để được tư vấn nhé.', action: 'contact', noMatch: true };
  const products = matches.slice(0, 3);
  const result = { text: products.length === 1 ? 'Mình tìm thấy mẫu này.' : 'Bạn xem thử các mẫu này nhé.', products };
  if (matches.length > products.length) {
    result.filters = { ...filters, available: filters.available ? '1' : '0' };
  }
  return result;
}
