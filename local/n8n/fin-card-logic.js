// WF-FIN-1 共用邏輯（2026-12-01，12/2 加發票）：從 local/card-import.mjs 移植的純函式，build-wffin.js 會把整份檔案內嵌進 n8n Code 節點。
// 修改時兩邊一起改（card-import.mjs 是舊的 Windows 排程版本，已停用）。不依賴任何套件。
// 兩種照片：card＝信用卡帳單（import_card_lines）、invoice＝發票（import_invoice_photo，發票號碼和 CSV 匯入共用去重）。
const TOTAL_WORDS = /合計|總計|總額|應繳|繳款|前期|上期|最低|本期金額|小計|餘額|額度|循環利息|違約金/;
function toAmount(v) {
  if (typeof v === 'number') return Math.round(v);
  let s = String(v ?? '').replace(/[,，\s元$NT]/g, '');
  const neg = /^[-−–]|^\(.*\)$|-$/.test(s); s = s.replace(/[-−–()]/g, '');
  const n = Number(s); return Number.isFinite(n) && s !== '' ? Math.round(neg ? -n : n) : NaN;
}
function toDate(v, refYear, refMonth) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{3})(\d{2})(\d{2})$/))) { y = +m[1] + 1911; mo = +m[2]; d = +m[3]; }   // 帳單上的民國年緊湊寫法 1151107 ＝ 2026-11-07（115＋1911）
  else if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }            // 20261107
  else if ((m = s.match(/^(\d{2,3})[-/.年](\d{1,2})[-/.月](\d{1,2})/))) { y = +m[1] + 1911; mo = +m[2]; d = +m[3]; }   // 民國年 115/11/03
  else if ((m = s.match(/^(\d{1,2})[-/.月](\d{1,2})/))) { mo = +m[1]; d = +m[2]; y = refYear - (refMonth && mo > refMonth ? 1 : 0); }  // 跨年：12 月消費出現在 1 月帳單
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || y < 2000) return null;
  return dt.toISOString().slice(0, 10);
}
// 年份校正：帳單消費日不會比今天早一年多、也不會在未來；超出就把年份改成「最近一個不在未來的年份」（模型讀錯年份時救回來）
function fixYear(iso, now) {
  if (!iso) return iso;
  const lo = new Date(now.getTime() - 366 * 864e5).toISOString().slice(0, 10), hi = new Date(now.getTime() + 864e5).toISOString().slice(0, 10);
  if (iso >= lo && iso <= hi) return iso;
  const mmdd = iso.slice(5);
  let y = now.getUTCFullYear(); let c = `${y}-${mmdd}`;
  if (c > hi) c = `${y - 1}-${mmdd}`;
  const dt = new Date(c + 'T00:00:00Z');
  return dt.toISOString().slice(0, 10) === c ? c : iso;   // 2/29 等無效日期就不動
}
// 上期繳款行：商店欄是卡片名稱（例：新光三越悠遊御璽卡，金額為負＝款項已繳）。不是消費，忽略
const PAYMENT_LINE = /(御璽|白金|鈦金|晶緻|無限|極致|世界|頂級)卡$/;
const mask = s => String(s ?? '').replace(/\d[\d\s-]{7,}\d/g, '****').trim().slice(0, 60);
// 模型有時把提示裡的範例文字當真的值（例：銀行名稱）：當作沒有
const PLACEHOLDERS = /^(銀行名稱|銀行|XX銀行|null|N\/A|無|未知)$/i;
// 把信用卡帳單的模型輸出整理成 import_card_lines 要的格式；去掉合計／應繳等非消費行
function normalize(result, { now = new Date(), categories = [] } = {}) {
  const sm = String(result?.statement_month ?? '').match(/(\d{4})\D+(\d{1,2})/);
  const refYear = sm ? +sm[1] : now.getFullYear(), refMonth = sm ? +sm[2] : now.getMonth() + 1;
  const out = []; let skipped = 0, yearFixed = 0, payments = 0, feeFixed = 0;
  for (const ln of Array.isArray(result?.lines) ? result.lines : []) {
    const merchant = mask(ln?.merchant); let amount = toAmount(ln?.amount);
    // 國外交易服務費：模型常把商店欄裡的原消費金額（例：國外交易服務費 -6604.00）當成金額，改由程式用 1.5% 算（四捨五入）
    const feeBase = /國外交易服務費/.test(merchant) ? Number((merchant.match(/(\d[\d,]*(?:\.\d+)?)/) || [])[1]?.replace(/,/g, '')) : NaN;
    if (Number.isFinite(feeBase) && feeBase > 0) { const fee = Math.max(1, Math.round(feeBase * 0.015)); if (fee !== amount) feeFixed++; amount = fee; }
    const rawDate = toDate(ln?.date, refYear, refMonth), date = fixYear(rawDate, now);
    if (date && date !== rawDate) yearFixed++;
    if (PAYMENT_LINE.test(merchant)) { payments++; continue; }
    if (!merchant || TOTAL_WORDS.test(merchant) || !date || !Number.isFinite(amount) || amount === 0) { skipped++; continue; }
    const cat = categories.includes(ln?.category) ? ln.category : null;
    const conf = Math.max(0, Math.min(1, Number(ln?.confidence) || 0));
    out.push({ date, merchant, amount, category: cat, confidence: cat ? conf : 0 });
  }
  const bank = mask(result?.bank || '').slice(0, 20);
  const st = toAmount(result?.statement_total);
  return { bank: PLACEHOLDERS.test(bank) ? '' : bank, lines: out, skipped, yearFixed, payments, feeFixed, stmtTotal: Number.isFinite(st) && st > 0 ? st : null };
}
// 自動對帳（不用 AI）：筆數、合計、日期範圍、日期異常（距今超過 1 年或在未來）、和帳單上的消費合計比對。回傳一行文字，寫進 import_runs.note
function reconcileNote(r, { now = new Date(), bad = 0 } = {}) {
  const lines = r?.lines || [];
  const sum = lines.reduce((a, l) => a + l.amount, 0);
  const dates = lines.map(l => l.date).sort();
  const warn = [];
  const lo = new Date(now.getTime() - 366 * 864e5).toISOString().slice(0, 10), hi = new Date(now.getTime() + 864e5).toISOString().slice(0, 10);
  const oddDates = dates.filter(d => d < lo || d > hi).length;
  if (oddDates) warn.push(`⚠ ${oddDates} 筆日期異常（距今超過 1 年或在未來），請核對年份`);
  if (r?.stmtTotal) {
    const diff = sum - r.stmtTotal;
    warn.push(Math.abs(diff) <= 1 ? '✓ 與帳單合計相符' : `⚠ 與帳單合計 ${r.stmtTotal.toLocaleString('en-US')} 差 ${diff > 0 ? '+' : ''}${diff.toLocaleString('en-US')}，可能漏列或誤讀`);
  } else warn.push('帳單合計未讀到，無法比對');
  if (r?.yearFixed) warn.push(`年份已校正 ${r.yearFixed} 筆`);
  if (r?.feeFixed) warn.push(`國外交易服務費 ${r.feeFixed} 筆改用 1.5% 計算（可能與帳單差 1 元）`);
  if (r?.payments) warn.push(`已忽略上期繳款 ${r.payments} 行`);
  if (r?.skipped || bad) warn.push(`略過／無法辨識 ${(r?.skipped || 0) + bad} 行`);
  return `對帳：${lines.length} 筆，合計 ${sum.toLocaleString('en-US')}` + (dates.length ? `，日期 ${dates[0]}～${dates[dates.length - 1]}` : '') + '｜' + warn.join('；');
}
// 把發票照片的模型輸出整理成 import_invoice_photo 要的格式
function normalizeInvoices(result, { now = new Date(), categories = [] } = {}) {
  const out = []; let skipped = 0;
  const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  // 模型的 JSON 外層不一定照提示：{invoices:[…]}、直接一張發票物件、或發票陣列都接受
  const list = Array.isArray(result?.invoices) ? result.invoices : Array.isArray(result) ? result
    : (result && typeof result === 'object' && (result.date || result.total || result.items) ? [result] : []);
  for (const inv of list) {
    const date = toDate(inv?.date, now.getFullYear(), now.getMonth() + 1), total = toAmount(inv?.total ?? 0);
    const items = (Array.isArray(inv?.items) ? inv.items : []).map(it => ({
      name: String(it?.name ?? '').trim().slice(0, 80), qty: num(it?.qty), price: num(it?.price), amount: toAmount(it?.amount),
      category: categories.includes(it?.category) && Number(it?.confidence) >= 0.8 ? it.category : null,
    })).filter(it => it.name && Number.isFinite(it.amount));
    // 多品項發票裡模型分不出的品項（折扣行不算）：標 unsure，App 列入待確認
    if (items.length > 1) for (const it of items) if (!it.category && it.amount > 0) it.unsure = true;
    const sum = items.reduce((a, i) => a + i.amount, 0);
    if (!date || !(total > 0 || sum > 0)) { skipped++; continue; }
    const no = String(inv?.no ?? '').replace(/[\s-]/g, '').toUpperCase();
    const seller = mask(inv?.seller);
    out.push({
      no: /^[A-Z]{2}\d{8}$/.test(no) ? no : null, date, seller: PLACEHOLDERS.test(seller) ? '' : seller,
      seller_tax_id: /^\d{8}$/.test(String(inv?.seller_tax_id ?? '').trim()) ? String(inv.seller_tax_id).trim() : null,
      total: total > 0 ? total : sum, category: categories.includes(inv?.category) ? inv.category : null,
      confidence: Math.max(0, Math.min(1, Number(inv?.confidence) || 0)), items,
    });
  }
  return { invoices: out, skipped };
}
function buildPrompt(categories, kind = 'card') {
  if (kind === 'invoice') {
    return `你是台灣發票辨識器。圖片是一張或多張發票或消費收據（電子發票證明聯、發票明細、手開發票）。
只回傳 JSON：{"invoices":[{"no":發票號碼字串或 null,"date":"YYYY-MM-DD","seller":店家名稱,"seller_tax_id":8 位數統一編號字串或 null,"total":總計金額數字,"category":分類或 null,"confidence":0到1,"items":[{"name":品名,"qty":數量,"price":單價,"amount":小計,"category":分類或 null,"confidence":0到1}]}]}
規則：
1. no 是 2 個英文字母＋8 位數字（例：AB-12345678 寫成 AB12345678）；看不清楚或沒有就填 null。
2. date 一律用西元 YYYY-MM-DD。發票上常是民國年（115 年 11 月 27 日 ＝ 2026-11-27）：民國年加 1911。
3. total 是發票上的「總計」（含稅應付金額），數字，不含逗號與貨幣符號。
4. items 列出每個品項；折扣、折讓用負數；看不清楚的品項略過，不要猜。沒有品項明細就給空陣列。
5. category 只能從這些選一個，不確定就填 null：${categories.join('、')}。confidence 是你對分類的把握。
6. 每個品項也各自判斷 category（同樣只能從上面的分類選）與 confidence：同一張發票的食物和日用品要分開；看品名分不出就填 null，不要猜。
7. 同一張圖有好幾張發票就都列出來。不要輸出信用卡號、載具條碼、買方統編。`;
  }
  return `你是信用卡帳單辨識器。圖片是一張台灣信用卡帳單（紙本照片或 Email 截圖）。
只回傳 JSON：{"bank":銀行名稱字串或 null,"statement_month":"YYYY-MM","statement_total":帳單上「本期新增消費／消費合計」數字或 null,"lines":[{"date":"帳單原樣（如 1151107）或 YYYY-MM-DD","merchant":"商店名稱","amount":數字,"category":"分類或 null","confidence":0到1}]}
規則：
1. 只列「消費明細」的每一行；不要列本期應繳、最低應繳、前期餘額、繳款、合計、利息、額度。
2. amount：消費為正數，退款／折抵為負數，不含逗號與貨幣符號。
3. date 用消費日（不是入帳日）。帳單上的日期是民國年 7 碼（例：1151107 ＝ 2026-11-07，115＋1911）：請照帳單印的數字原樣填入（1151107），不要自己換算西元。
   「上期繳款」「卡片名稱那一行」（金額為負數，代表上月款項已繳）不是消費，不要列。
4. category 只能從這些選一個，不確定就填 null：${categories.join('、')}。confidence 是你對分類的把握。
5. bank 是帳單上的銀行名稱；看不出來就填 null，不要自己編。
6. 不要輸出卡號。看不清楚的行直接略過，不要猜金額。`;
}
// 從待處理清單挑下一張：有「處理中」（未逾時）就不挑，確保同一時間只辨識一張
function pickNext(rows, ollamaOk) {
  const list = Array.isArray(rows) ? rows.filter(r => r && r.id) : [];
  if (!ollamaOk) return { skip: 'Ollama 未就緒，下次再試' };
  if (list.some(r => r.status === 'processing')) return { skip: '已有一張辨識中' };
  const next = list.find(r => r.status === 'pending');
  return next ? { next } : { skip: '沒有待辨識的照片' };
}
// 解析 Ollama /api/chat 回應並整理（kind：card＝信用卡帳單、invoice＝發票）
function parseOllama(resp, categories, now = new Date(), kind = 'card') {
  let raw;
  try { raw = JSON.parse(resp?.message?.content || '{}'); } catch (e) { return { error: '模型輸出不是 JSON' }; }
  if (kind === 'invoice') {
    const r = normalizeInvoices(raw, { categories, now });
    if (!r.invoices.length) return { error: '沒有辨識出任何發票（請重拍：完整、清楚、不反光，要看得到日期與總計）', skipped: r.skipped };
    return r;
  }
  const r = normalize(raw, { categories, now });
  if (!r.lines.length) return { error: '沒有辨識出任何消費明細（請重拍：完整、清楚、不反光）', skipped: r.skipped };
  return r;
}
if (typeof module !== 'undefined' && module.exports) module.exports = { fixYear, PAYMENT_LINE, reconcileNote, toAmount, toDate, mask, normalize, normalizeInvoices, buildPrompt, pickNext, parseOllama, TOTAL_WORDS, PLACEHOLDERS };
