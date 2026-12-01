// 一句話記帳解析器（v2，2026-12-01）：純規則、不連網、不用 AI。
// parse('昨天 買菜90 停車30', { cats, rules, today }) →
//   [{ kind:'expense', amount:90, date:'2026-11-30', label:'買菜', categoryId, keyword:'買菜' }, ...]
// cats：[{ id, name, kind }]；rules：[{ keyword, category_id }]（使用者改過的對照，優先於內建字典）

const DICT = {
  '兒子餐費': ['兒子餐', '兒子午餐', '兒子早餐', '兒子晚餐', '兒子便當', '兒子吃', '午餐費', '餐費'],
  '兒子零用錢': ['兒子零用', '兒子的零用', '零用錢'],
  '老婆零用錢': ['老婆零用', '老婆的零用', '太太零用', '老婆'],
  '餐飲': ['早餐', '午餐', '晚餐', '宵夜', '便當', '飲料', '咖啡', '手搖', '買菜', '菜錢', '水果', '超市', '全聯', '家樂福', '吃飯', '餐廳', '麵', '小吃', '外送'],
  '交通': ['加油', '油錢', '停車', '捷運', '公車', '高鐵', '台鐵', '火車', '計程車', 'uber', '過路費', 'etag', '機票', '悠遊卡', '保養'],
  '購物': ['衣服', '鞋', '網購', '蝦皮', 'momo', '百貨', '3c', '手機', '化妝'],
  '居家': ['房租', '水費', '電費', '瓦斯', '網路費', '電話費', '管理費', '日用品', '衛生紙', '洗衣', '家具', '修理', '水電', '水管', '維修'],
  '娛樂': ['電影', '遊戲', '唱歌', 'ktv', '旅遊', '門票', '訂閱', 'netflix'],
  '醫療': ['看診', '掛號', '看醫生', '藥', '牙醫', '診所', '醫院', '健保'],
  '薪資': ['薪水', '薪資', '月薪'],
  '其他收入': ['獎金', '紅包收', '收紅包', '退款', '利息', '股利', '收入'],
};
const INCOME = /薪水|薪資|月薪|獎金|紅包收|收紅包|退款|利息|股利|收入/;

const CN = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNIT = { 十: 10, 百: 100, 千: 1000 };
// 「九十」「一百二十」「三千五」「兩萬」→ 阿拉伯數字（語音輸入偶爾會給國字）
function cnNumber(s) {
  let total = 0, section = 0, digit = 0, lastUnit = 1, zero = false;
  for (const ch of s) {
    if (ch === '零' || ch === '〇') { zero = true; }
    else if (ch in CN) { digit = CN[ch]; }
    else if (ch in UNIT) { section += (digit || 1) * UNIT[ch]; lastUnit = UNIT[ch]; digit = 0; zero = false; }
    else if (ch === '萬') { total += (section + digit) * 10000; section = 0; digit = 0; lastUnit = 10000; zero = false; }
  }
  // 三千五 → 3500、兩萬五 → 25000；一百零五 → 105（有「零」就不放大）
  section += digit && lastUnit >= 100 && !zero ? digit * (lastUnit / 10) : digit;
  return total + section;
}
const toArabic = t => t.replace(/[零〇一二兩三四五六七八九十百千萬]+(?=\s*(元|塊|块|$|[^一-鿿]|[，,、；;]))/g,
  m => /[十百千萬]/.test(m) || m.length === 1 ? String(cnNumber(m)) : m);

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function takeDate(t, today) {
  const rel = { 大前天: -3, 前天: -2, 昨天: -1, 今天: 0 };
  for (const [w, off] of Object.entries(rel)) {
    if (t.includes(w)) { const d = new Date(today); d.setDate(d.getDate() + off); return [t.replace(w, ' '), ymd(d)]; }
  }
  const m = t.match(/(\d{1,2})\s*(?:\/|月)\s*(\d{1,2})\s*(?:日|號)?/);
  if (m) {
    const mo = +m[1], da = +m[2];
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      let y = today.getFullYear(); if (new Date(y, mo - 1, da) > today) y -= 1;   // 未來日期視為去年
      return [t.replace(m[0], ' '), ymd(new Date(y, mo - 1, da))];
    }
  }
  return [t, ymd(today)];
}

function guessCategory(label, kind, cats, rules) {
  const low = label.toLowerCase();
  const byId = new Map(cats.map(c => [c.id, c]));
  let best = null;
  for (const r of rules || []) {   // 使用者規則：最長且分類種類相符者
    const c = byId.get(r.category_id);
    if (c && c.kind === kind && low.includes(r.keyword.toLowerCase()) && (!best || r.keyword.length > best.len)) best = { id: c.id, len: r.keyword.length };
  }
  if (best) return best.id;
  for (const [name, words] of Object.entries(DICT)) {
    const c = cats.find(x => x.name === name && x.kind === kind); if (!c) continue;
    for (const w of words) if (low.includes(w) && (!best || w.length > best.len)) best = { id: c.id, len: w.length };
  }
  return best ? best.id : null;
}

export function parse(text, { cats = [], rules = [], today = new Date() } = {}) {
  let [t, date] = takeDate(toArabic(String(text || '')), today);
  t = t.replace(/[,，](?=\d{3}\b)/g, '');   // 1,200 → 1200
  // 金額＝獨立的數字：前面不是英數字、連字號或小數點，後面不是英文字母或連字號。
  // 這樣「7-11」「E2E」「iPhone15」裡的數字留在品名裡，不會被拆成另一筆（12/1 desktop 修正）。
  // 不用 regex lookbehind：舊版 iOS Safari 不支援，會讓整個 App 載入失敗。
  const nums = [];
  const nre = /\d+(?:\.\d+)?/g;
  let x;
  while ((x = nre.exec(t))) {
    const s = x.index, e = s + x[0].length, prev = t[s - 1] || '', next = t[e] || '';
    if (/[A-Za-z0-9\-.]/.test(prev) || /[A-Za-z\-號店樓館路段巷弄]/.test(next)) continue;   // 「全家2號店」「3樓」是店名／地址
    nums.push({ s, e, v: x[0] });
  }
  const items = [];
  let from = 0;
  for (let i = 0; i < nums.length; i++) {
    const { s, e, v } = nums[i];
    let end = e;
    const unit = t.slice(end).match(/^\s*(?:元|塊|块|nt|NT)/);
    if (unit) end += unit[0].length;
    // 標籤：上一筆結束後到這個數字前的文字（只取最後一個分隔符號之後）
    let label = t.slice(from, s).split(/[，,、；;\n]/).pop().replace(/[，,、；;。\s]+/g, ' ').trim();
    if (!label) {   // 金額在前：「90 買菜」→ 取數字後面到下一個金額或分隔符號的文字
      const stop = i + 1 < nums.length ? nums[i + 1].s : t.length;
      const rest = t.slice(end, stop).match(/^[^，,、；;\n]*/)[0];
      label = rest.trim(); end += rest.length;
    }
    from = end;
    label = label.slice(0, 20);
    const amount = Math.round(Number(v));
    if (!amount || amount <= 0) continue;
    const kind = INCOME.test(label) ? 'income' : 'expense';
    items.push({ kind, amount, date, label: label || '未命名', categoryId: guessCategory(label, kind, cats, rules), keyword: label });
  }
  return items;
}
