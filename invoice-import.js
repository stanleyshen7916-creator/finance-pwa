// 電子發票 CSV 解析＋自動分類（財政部「雲端發票明細」下載格式，14 欄、一列一個品項）
// 全部在瀏覽器執行，檔案內容不會上傳到 Supabase 以外的地方。

const COLS = 14; // 最後一欄是品名；多出來的逗號一律併回品名

// 自動分類規則：先看品名，再看賣方名稱（不看地址，避免「醫院一樓的超商」被分成醫療）
const ITEM_RULES = [
  ['交通', /汽油|柴油|停車|加油|ETC|高鐵|台鐵|捷運|客運/],
];
const SELLER_RULES = [
  ['交通', /中油|台塑石化|全國加油|停車|嘟嘟房|車隊|高鐵|鐵路|捷運/],
  ['醫療', /藥局|藥妝|醫院|診所|牙醫|眼科/],
  ['居家', /IKEA|宜家|特力|HOLA|燦坤|全國電子|電力|自來水|瓦斯|五金/],
  ['購物', /百貨|三越|SOGO|遠東|奧特萊斯|OUTLET|電子商務|網路|蝦皮|momo|富邦媒體|PChome|小米|Apple|服飾|UNIQLO/i],
  ['娛樂', /影城|威秀|秀泰|KTV|遊樂|書店|誠品|博客來/],
  ['餐飲', /統一超商|全家|萊爾富|來來超商|OK超商|OKmart|全聯|家樂福|好市多|美聯社|餐|食|小吃|鍋|麵|飯|飲|咖啡|烘焙|麵包|牛排|披薩|速食|和德昌|麥當勞|摩斯|肯德基|三商|商行/],
];
export function categorize(seller, items) {
  for (const [cat, re] of ITEM_RULES) if (items.some(i => re.test(i.name))) return cat;
  for (const [cat, re] of SELLER_RULES) if (re.test(seller)) return cat;
  return '其他支出';
}

export function parseInvoiceCsv(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const header = (lines[0] || '').split(',');
  if (header.length < COLS || header[2] !== '發票號碼' || header[13] !== '消費明細_品名') {
    throw new Error('不是財政部雲端發票明細 CSV（第一行欄位名稱不符）');
  }
  const byNo = new Map();
  const skipped = { voided: 0, masked: 0, footer: 0, bad: 0 };
  for (let n = 1; n < lines.length; n++) {
    const raw = lines[n];
    if (!raw.trim()) continue;
    const f = raw.split(',');
    if (f.length < COLS || !/^\d{8}$/.test(f[1])) { skipped.footer++; continue; }   // 說明文字等
    const cells = f.slice(0, COLS - 1).concat(f.slice(COLS - 1).join(','));
    const [, d, no, , status, , taxId, seller, , , qty, price, amount, name] = cells.map(s => s.trim());
    if (/作廢/.test(status)) { skipped.voided++; continue; }
    if (no.includes('*')) { skipped.masked++; continue; }                            // 捐贈或作廢：末 3 碼被遮
    if (!/^[A-Z]{2}\d{8}$/.test(no) || !/^-?\d+$/.test(amount)) { skipped.bad++; continue; }
    if (!byNo.has(no)) {
      byNo.set(no, { no, date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, seller, seller_tax_id: taxId, items: [] });
    }
    byNo.get(no).items.push({ name, qty, price, amount });
  }
  const invoices = [...byNo.values()].map(inv => ({
    ...inv,
    total: inv.items.reduce((s, i) => s + Number(i.amount), 0),
    category: categorize(inv.seller, inv.items),
  }));
  return { invoices, skipped, lines: lines.length };
}
