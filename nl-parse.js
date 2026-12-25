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

// ===== 計算機（v28）：四則運算、括號、%，先乘除後加減。不用 eval。算不出來回傳 null；結果四捨五入到整數由呼叫端處理 =====
const normCalc = s => String(s).replace(/[０-９．]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[＊×✕xX]/g, '*').replace(/[÷／]/g, '/').replace(/＋/g, '+').replace(/[－−–]/g, '-')
  .replace(/（/g, '(').replace(/）/g, ')').replace(/％/g, '%').replace(/[,，](?=\d{3}(?!\d))/g, '').replace(/[=＝]\s*$/, '').replace(/\s+/g, '');
export const hasOp = s => /[+\-*/%()]/.test(normCalc(s));
export function calc(text) {
  const s = normCalc(text); let i = 0;
  const num = () => {
    if (s[i] === '-') { i++; return -num(); }
    let v;
    if (s[i] === '(') { i++; v = add(); if (s[i++] !== ')') return NaN; }
    else { const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i)); if (!m) return NaN; i += m[0].length; v = Number(m[0]); }
    while (s[i] === '%') { i++; v /= 100; }
    return v;
  };
  const mul = () => { let v = num(); while (s[i] === '*' || s[i] === '/') { const op = s[i++], r = num(); v = op === '*' ? v * r : v / r; } return v; };
  const add = () => { let v = mul(); while (s[i] === '+' || s[i] === '-') { const op = s[i++], r = mul(); v = op === '+' ? v + r : v - r; } return v; };
  if (!s) return null;
  const v = add();
  return i === s.length && Number.isFinite(v) && Math.abs(v) < 1e12 ? Number(v.toPrecision(12)) : null;
}
// 句子裡的算式（例「便當 85*2」）換成結果。電話、日期、「7-11」「5-10樓」這類不是算式，原樣留著。
const EXPR = /[(（]*\d+(?:\.\d+)?[%％]?(?:\s*[)）]*\s*[+\-*/＋－−＊×✕xX÷／]\s*[(（]*\d+(?:\.\d+)?[%％]?)+[)）]*/g;
function takeCalc(t) {
  const found = []; let out = '', last = 0, m; EXPR.lastIndex = 0;
  while ((m = EXPR.exec(t))) {
    let src = m[0]; const count = (s, re) => (s.match(re) || []).length;
    while (/[)）]$/.test(src) && count(src, /[)）]/g) > count(src, /[(（]/g)) src = src.slice(0, -1);   // 句子本身的括號
    let head = 0; while (/^[(（]/.test(src.slice(head)) && count(src.slice(head), /[(（]/g) > count(src, /[)）]/g)) head++;
    src = src.slice(head);
    const s = m.index + head, prev = t[s - 1] || '', next = t[s + src.length] || '', n = normCalc(src);
    if (/[A-Za-z0-9\-.]/.test(prev) || /[A-Za-z\-號店樓館路段巷弄]/.test(next)) continue;
    if (/^\d+(-\d+)+$/.test(n) && (n.split('-').length > 2 || n[0] === '0' || Number(n.split('-')[0]) < 100)) continue;   // 7-11、電話、2026-12-25
    const v = calc(src); if (v === null) continue;
    const eq = /^\s*[=＝]\s*(?:\d[\d,]*(?:\.\d+)?)?/.exec(t.slice(s + src.length));   // 「85*2=170」：等號後的答案不要再當一筆
    out += t.slice(last, s); if (v > 0) { found.push({ s: out.length, text: src.replace(/\s+/g, '') }); out += v; }
    last = s + src.length + (eq ? eq[0].length : 0); EXPR.lastIndex = last;
  }
  return [out + t.slice(last), found];
}

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function takeDate(t, today) {
  const rel = { 大前天: -3, 前天: -2, 昨天: -1, 今天: 0 };
  for (const [w, off] of Object.entries(rel)) {
    if (t.includes(w)) { const d = new Date(today); d.setDate(d.getDate() + off); return [t.replace(w, ' '), ymd(d)]; }
  }
  // 前後還有數字或運算符號的「/」是除法（例「340/4」「120*12/4」），不是日期
  const m = t.match(/(?:^|[^\d.*×✕xX÷+\-/(（＊＋－])((\d{1,2})\s*(?:\/|月)\s*(\d{1,2})(?!\d|\s*[*×✕xX÷+/＊＋]|\.\d)\s*(?:日|號)?)/);
  if (m) { m.splice(0, 2, m[1]);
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
  let exprs; [t, exprs] = takeCalc(t);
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
    items.push({ kind, amount, date, label: label || '未命名', categoryId: guessCategory(label, kind, cats, rules), keyword: label, ...(exprs.find(q => q.s === s) ? { calc: exprs.find(q => q.s === s).text } : {}) });
  }
  return items;
}
