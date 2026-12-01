// WF-FIN-1 共用邏輯（2026-12-01）：從 local/card-import.mjs 移植的純函式，build-wffin.js 會把整份檔案內嵌進 n8n Code 節點。
// 修改時兩邊一起改（card-import.mjs 是舊的 Windows 排程版本，WF-FIN-1 上線後停用）。不依賴任何套件。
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
  else if ((m = s.match(/^(\d{2,3})[-/.](\d{1,2})[-/.](\d{1,2})$/))) { y = +m[1] + 1911; mo = +m[2]; d = +m[3]; }   // 民國年 115/11/03
  else if ((m = s.match(/^(\d{1,2})[-/.月](\d{1,2})/))) { mo = +m[1]; d = +m[2]; y = refYear - (refMonth && mo > refMonth ? 1 : 0); }  // 跨年：12 月消費出現在 1 月帳單
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || y < 2000) return null;
  return dt.toISOString().slice(0, 10);
}
const mask = s => String(s ?? '').replace(/\d[\d\s-]{7,}\d/g, '****').trim().slice(0, 60);
// 把模型輸出整理成 import_card_lines 要的格式；去掉合計／應繳等非消費行
function normalize(result, { now = new Date(), categories = [] } = {}) {
  const sm = String(result?.statement_month ?? '').match(/(\d{4})\D+(\d{1,2})/);
  const refYear = sm ? +sm[1] : now.getFullYear(), refMonth = sm ? +sm[2] : now.getMonth() + 1;
  const out = []; let skipped = 0;
  for (const ln of Array.isArray(result?.lines) ? result.lines : []) {
    const merchant = mask(ln?.merchant), amount = toAmount(ln?.amount), date = toDate(ln?.date, refYear, refMonth);
    if (!merchant || TOTAL_WORDS.test(merchant) || !date || !Number.isFinite(amount) || amount === 0) { skipped++; continue; }
    const cat = categories.includes(ln?.category) ? ln.category : null;
    const conf = Math.max(0, Math.min(1, Number(ln?.confidence) || 0));
    out.push({ date, merchant, amount, category: cat, confidence: cat ? conf : 0 });
  }
  return { bank: mask(result?.bank || '').slice(0, 20), lines: out, skipped };
}
function buildPrompt(categories) {
  return `你是信用卡帳單辨識器。圖片是一張台灣信用卡帳單（紙本照片或 Email 截圖）。
只回傳 JSON：{"bank":"銀行名稱","statement_month":"YYYY-MM","lines":[{"date":"YYYY-MM-DD 或 MM/DD","merchant":"商店名稱","amount":數字,"category":"分類或 null","confidence":0到1}]}
規則：
1. 只列「消費明細」的每一行；不要列本期應繳、最低應繳、前期餘額、繳款、合計、利息、額度。
2. amount：消費為正數，退款／折抵為負數，不含逗號與貨幣符號。
3. date 用消費日（不是入帳日）。
4. category 只能從這些選一個，不確定就填 null：${categories.join('、')}。confidence 是你對分類的把握。
5. 不要輸出卡號。看不清楚的行直接略過，不要猜金額。`;
}
// 從待處理清單挑下一張：有「處理中」（未逾時）就不挑，確保同一時間只辨識一張
function pickNext(rows, ollamaOk) {
  const list = Array.isArray(rows) ? rows.filter(r => r && r.id) : [];
  if (!ollamaOk) return { skip: 'Ollama 未就緒，下次再試' };
  if (list.some(r => r.status === 'processing')) return { skip: '已有一張辨識中' };
  const next = list.find(r => r.status === 'pending');
  return next ? { next } : { skip: '沒有待辨識的帳單' };
}
// 解析 Ollama /api/chat 回應並整理
function parseOllama(resp, categories, now = new Date()) {
  let raw;
  try { raw = JSON.parse(resp?.message?.content || '{}'); } catch (e) { return { error: '模型輸出不是 JSON' }; }
  const r = normalize(raw, { categories, now });
  if (!r.lines.length) return { error: '沒有辨識出任何消費明細（請重拍：完整、清楚、不反光）', skipped: r.skipped };
  return r;
}
if (typeof module !== 'undefined' && module.exports) module.exports = { toAmount, toDate, mask, normalize, buildPrompt, pickNext, parseOllama, TOTAL_WORDS };
