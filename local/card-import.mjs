#!/usr/bin/env node
// 【已停用：2026-12-01 起改由 n8n 的 WF-FIN-1 執行，見 local/n8n/。保留作為對照與手動補跑】
// 記帳：信用卡帳單批次辨識（2026-12-01，佇列 44.4）。在筆電本機執行（n8n 於批次窗口呼叫），不需要任何 npm 套件（Node 18+）。
// 流程：讀「待處理」上傳 → 標記 processing → 下載圖片 → Ollama 視覺模型辨識 → 檢查與整理 → import_card_lines RPC → 刪除圖片。
// 隱私：帳單內容只在筆電與 Supabase 之間流動；除非加 --show，否則不印出任何帳目內容；不印出金鑰。
//
// 環境變數（從 .env 或 n8n credentials 帶入，不要寫死）：
//   FIN_SUPABASE_URL   例：https://xxxx.supabase.co
//   FIN_SERVICE_KEY    service role key（只放本機）
//   OLLAMA_URL         預設 http://localhost:11434（n8n 在 Docker 裡時用 http://host.docker.internal:11434）
//   FIN_VISION_MODEL   預設 qwen2.5vl:7b
// 用法：
//   node card-import.mjs --self-test          # 不連網的自我測試（含模擬伺服器的完整流程）
//   node card-import.mjs --dry-run [--show]   # 只辨識不匯入；狀態會改回 pending、圖片不刪
//   node card-import.mjs [--limit 20]         # 正式執行；最後一行輸出 JSON 摘要給 n8n

const TOTAL_WORDS = /合計|總計|總額|應繳|繳款|前期|上期|最低|本期金額|小計|餘額|額度|循環利息|違約金/;

// ---------- 純函式（自我測試涵蓋）----------
export function toAmount(v) {
  if (typeof v === 'number') return Math.round(v);
  let s = String(v ?? '').replace(/[,，\s元$NT]/g, '');
  let neg = /^[-−–]|^\(.*\)$|-$/.test(s); s = s.replace(/[-−–()]/g, '');
  const n = Number(s); return Number.isFinite(n) && s !== '' ? Math.round(neg ? -n : n) : NaN;
}
export function toDate(v, refYear, refMonth) {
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
export const mask = s => String(s ?? '').replace(/\d[\d\s-]{7,}\d/g, '****').trim().slice(0, 60);

// 把模型輸出整理成 RPC 要的格式；去掉合計／應繳等非消費行
export function normalize(result, { now = new Date(), categories = [] } = {}) {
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

export function buildPrompt(categories) {
  return `你是信用卡帳單辨識器。圖片是一張台灣信用卡帳單（紙本照片或 Email 截圖）。
只回傳 JSON：{"bank":"銀行名稱","statement_month":"YYYY-MM","lines":[{"date":"YYYY-MM-DD 或 MM/DD","merchant":"商店名稱","amount":數字,"category":"分類或 null","confidence":0到1}]}
規則：
1. 只列「消費明細」的每一行；不要列本期應繳、最低應繳、前期餘額、繳款、合計、利息、額度。
2. amount：消費為正數，退款／折抵為負數，不含逗號與貨幣符號。
3. date 用消費日（不是入帳日）。
4. category 只能從這些選一個，不確定就填 null：${categories.join('、')}。confidence 是你對分類的把握。
5. 不要輸出卡號。看不清楚的行直接略過，不要猜金額。`;
}

// ---------- 連線 ----------
function env() {
  const e = { url: process.env.FIN_SUPABASE_URL, key: process.env.FIN_SERVICE_KEY,
    ollama: process.env.OLLAMA_URL || 'http://localhost:11434', model: process.env.FIN_VISION_MODEL || 'qwen2.5vl:7b' };
  if (!e.url || !e.key) throw new Error('缺少 FIN_SUPABASE_URL 或 FIN_SERVICE_KEY');
  return e;
}
function api(e) {
  const h = { apikey: e.key, Authorization: `Bearer ${e.key}` };
  const rest = async (method, path, body, extra = {}) => {
    const r = await fetch(`${e.url}/rest/v1/${path}`, { method, headers: { ...h, 'Accept-Profile': 'ledger', 'Content-Profile': 'ledger',
      'Content-Type': 'application/json', Prefer: 'return=representation', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); if (!r.ok) throw new Error(`REST ${method} ${path.split('?')[0]} → ${r.status}`); return t ? JSON.parse(t) : null;
  };
  return {
    pending: n => rest('GET', `statement_uploads?status=eq.pending&order=created_at&limit=${n}&select=id,ledger_id,holder,storage_path`),
    setStatus: (id, from, to, error = null) => rest('PATCH', `statement_uploads?id=eq.${id}&status=eq.${from}`, { status: to, error }),
    categories: ledger => rest('GET', `categories?ledger_id=eq.${ledger}&kind=eq.expense&select=name&order=sort`),
    importLines: (id, lines, title) => rest('POST', 'rpc/import_card_lines', { p_upload: id, p_lines: lines, p_title: title }),
    download: async path => { const r = await fetch(`${e.url}/storage/v1/object/statements/${path}`, { headers: h });
      if (!r.ok) throw new Error(`下載圖片 → ${r.status}`); return Buffer.from(await r.arrayBuffer()).toString('base64'); },
    remove: async path => { const r = await fetch(`${e.url}/storage/v1/object/statements/${path}`, { method: 'DELETE', headers: h });
      if (!r.ok && r.status !== 404) throw new Error(`刪除圖片 → ${r.status}`); },
  };
}
async function recognize(e, b64, categories) {
  const r = await fetch(`${e.ollama}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: e.model, stream: false, format: 'json', options: { temperature: 0 }, keep_alive: '5m',
      messages: [{ role: 'user', content: buildPrompt(categories), images: [b64] }] }) });
  if (!r.ok) throw new Error(`Ollama → ${r.status}`);
  const j = await r.json(); try { return JSON.parse(j.message?.content || '{}'); } catch { throw new Error('模型輸出不是 JSON'); }
}

export async function runBatch({ limit = 20, dryRun = false, show = false, log = console.log } = {}) {
  const e = env(), db = api(e), sum = { processed: 0, inserted: 0, duplicates: 0, needs_review: 0, failed: 0, skipped_lines: 0 };
  const catCache = {};
  for (const u of await db.pending(limit)) {
    const claimed = await db.setStatus(u.id, 'pending', 'processing');
    if (!claimed?.length) continue;   // 被別的執行搶走
    try {
      catCache[u.ledger_id] ??= (await db.categories(u.ledger_id)).map(c => c.name);
      const raw = await recognize(e, await db.download(u.storage_path), catCache[u.ledger_id]);
      const { bank, lines, skipped } = normalize(raw, { categories: catCache[u.ledger_id] });
      sum.skipped_lines += skipped;
      if (!lines.length) throw new Error('沒有辨識出任何消費明細（請重拍：完整、清楚、不反光）');
      if (show) log(JSON.stringify({ bank, lines }, null, 1));
      if (dryRun) { await db.setStatus(u.id, 'processing', 'pending'); log(`[dry-run] ${u.id.slice(0, 8)}：${lines.length} 行，略過 ${skipped} 行`); sum.processed++; continue; }
      const r = await db.importLines(u.id, lines, `${bank ? bank + ' ' : ''}${u.holder} 的信用卡帳單`);
      await db.remove(u.storage_path);
      sum.processed++; sum.inserted += r.inserted; sum.duplicates += r.duplicates; sum.needs_review += r.needs_review;
    } catch (err) {
      sum.failed++; log(`上傳 ${u.id.slice(0, 8)} 失敗：${err.message}`);
      await db.setStatus(u.id, 'processing', 'failed', String(err.message).slice(0, 200)).catch(() => {});
    }
  }
  return sum;
}

// ---------- 自我測試 ----------
async function selfTest() {
  let ok = 0, bad = 0; const t = (name, cond) => { cond ? ok++ : bad++; console.log((cond ? 'PASS ' : 'FAIL ') + name); };
  t('T01 金額：1,234 → 1234', toAmount('1,234') === 1234);
  t('T02 金額：-200／(200)／200- 都是退款', toAmount('-200') === -200 && toAmount('(200)') === -200 && toAmount('200-') === -200);
  t('T03 金額：NT$ 99 元 → 99', toAmount('NT$ 99 元') === 99);
  t('T04 日期：11/03 依帳單月補年份', toDate('11/03', 2026, 11) === '2026-11-03');
  t('T05 日期：1 月帳單裡的 12/28 → 去年', toDate('12/28', 2027, 1) === '2026-12-28');
  t('T06 日期：民國 115/11/03', toDate('115/11/03', 2026, 11) === '2026-11-03');
  t('T07 日期：2/30 無效', toDate('2026-02-30', 2026, 2) === null);
  t('T08 遮卡號：4311-2222-3333-4444', !/\d{8}/.test(mask('中油 4311-2222-3333-4444').replace(/\D/g, '')) && mask('中油 4311-2222-3333-4444').includes('****'));
  const cats = ['餐飲', '交通', '購物'];
  const n = normalize({ bank: '測試銀行', statement_month: '2026-11', lines: [
    { date: '11/03', merchant: '全聯', amount: '1,234', category: '餐飲', confidence: 0.9 },
    { date: '11/05', merchant: '本期應繳總額', amount: 9999 },
    { date: '11/06', merchant: '亂猜分類', amount: 50, category: '不存在', confidence: 0.99 },
    { date: '??', merchant: '日期壞掉', amount: 10 },
    { date: '11/07', merchant: '退貨', amount: '-300', category: null }] }, { categories: cats });
  t('T09 整理：保留 3 行、略過 2 行（應繳總額、壞日期）', n.lines.length === 3 && n.skipped === 2);
  t('T10 整理：不在清單的分類改為 null、信心歸 0', n.lines[1].category === null && n.lines[1].confidence === 0);
  t('T11 整理：退款保留負數', n.lines[2].amount === -300);
  t('T12 提示詞含分類清單', buildPrompt(cats).includes('餐飲、交通、購物'));

  // 模擬 Supabase＋Ollama，跑一次完整流程
  const http = await import('node:http');
  const calls = []; let status = 'pending';
  const srv = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c; calls.push(`${req.method} ${req.url.split('?')[0]}`);
    const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/rest/v1/statement_uploads') && req.method === 'GET') return send(status === 'pending' ? [{ id: 'u-0000001', ledger_id: 'L1', holder: '老婆', storage_path: 'L1/a.jpg' }] : []);
    if (req.url.startsWith('/rest/v1/statement_uploads') && req.method === 'PATCH') { const from = req.url.match(/status=eq\.(\w+)/)[1];
      if (from !== status) return send([]); status = JSON.parse(body).status; return send([{ id: 'u-0000001' }]); }
    if (req.url.startsWith('/rest/v1/categories')) return send(cats.map(name => ({ name })));
    if (req.url.startsWith('/storage/v1/object/statements/') && req.method === 'GET') { res.writeHead(200); return res.end(Buffer.from('fakejpg')); }
    if (req.url.startsWith('/storage/v1/object/statements/') && req.method === 'DELETE') return send({});
    if (req.url === '/api/chat') { const j = JSON.parse(body); const okImg = j.messages[0].images[0] === Buffer.from('fakejpg').toString('base64');
      return send({ message: { content: JSON.stringify({ bank: '測試銀行', statement_month: '2026-11', lines: okImg ? [{ date: '11/03', merchant: '全聯', amount: 100, category: '餐飲', confidence: 0.9 }] : [] }) } }); }
    if (req.url === '/rest/v1/rpc/import_card_lines') { status = 'done'; const j = JSON.parse(body); return send({ inserted: j.p_lines.length, duplicates: 0, needs_review: 0 }); }
    send({ error: 'unexpected' }, 404);
  });
  await new Promise(r => srv.listen(0, r)); const base = `http://127.0.0.1:${srv.address().port}`;
  Object.assign(process.env, { FIN_SUPABASE_URL: base, FIN_SERVICE_KEY: 'test', OLLAMA_URL: base });
  const quiet = () => {};
  const dry = await runBatch({ dryRun: true, log: quiet });
  t('T13 dry-run：辨識 1 張、狀態改回 pending、沒有呼叫匯入與刪除', dry.processed === 1 && status === 'pending' && !calls.some(c => c.includes('rpc') || c.startsWith('DELETE')));
  const real = await runBatch({ log: quiet });
  t('T14 正式：新增 1 筆、狀態 done、圖片已刪', real.inserted === 1 && status === 'done' && calls.includes('DELETE /storage/v1/object/statements/L1/a.jpg'));
  status = 'pending'; const chatFail = srv.listeners('request')[0]; srv.removeAllListeners('request');
  srv.on('request', (req, res) => req.url === '/api/chat' ? (res.writeHead(500), res.end()) : chatFail(req, res));
  const failed = await runBatch({ log: quiet });
  t('T15 模型失敗：標記 failed、不刪圖片', failed.failed === 1 && status === 'failed');
  srv.close();
  console.log(`${ok} pass / ${bad} fail`); process.exitCode = bad ? 1 : 0;
}

// ---------- 進入點 ----------
const args = process.argv.slice(2);
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('card-import.mjs')) {
  if (args.includes('--self-test')) await selfTest();
  else {
    const li = args.indexOf('--limit');
    try {
      const s = await runBatch({ limit: li >= 0 ? +args[li + 1] || 20 : 20, dryRun: args.includes('--dry-run'), show: args.includes('--show') });
      console.log(JSON.stringify(s)); process.exitCode = s.failed ? 2 : 0;
    } catch (err) { console.log(JSON.stringify({ error: err.message })); process.exitCode = 1; }
  }
}
