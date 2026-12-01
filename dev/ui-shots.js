// 本機截圖（不連正式資料庫）：假資料＋攔截 Supabase，手機尺寸逐頁截圖，給改版前後比較用。
// 用法：node dev/ui-shots.js [輸出資料夾]（預設 dev/e2e/out/shots）。需要 Playwright（可設 PLAYWRIGHT_PATH）。
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const pw = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const ROOT = path.join(__dirname, '..');
const OUT = process.argv[2] || path.join(__dirname, 'e2e', 'out', 'shots');
const REF = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)[1];
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const now = new Date(), y = now.getFullYear(), m = now.getMonth();
const d = (day, mo = m) => { const x = new Date(y, mo, day); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const CATS = [['餐飲', 'expense', '🍜'], ['交通', 'expense', '🚌'], ['購物', 'expense', '🛍️'], ['居家', 'expense', '🏠'], ['娛樂', 'expense', '🎬'], ['醫療', 'expense', '💊'],
  ['老婆零用錢', 'expense', '👛'], ['兒子餐費', 'expense', '🍱'], ['兒子零用錢', 'expense', '🪙'], ['其他支出', 'expense', '📦'], ['薪資', 'income', '💰'], ['其他收入', 'income', '➕']]
  .map(([name, kind, icon], i) => ({ id: 'C' + i, name, kind, icon, sort: i }));
const cid = n => CATS.find(c => c.name === n).id;
const today = now.getDate();
let tx = [
  ['T1', -85, d(today), '早餐', null, 'manual', '餐飲'], ['T2', -1200, d(today), null, '測試加油站', 'card', '交通', false, '測試銀行'],
  ['T3', -350, d(Math.max(1, today - 1)), '兒子餐費', null, 'manual', '兒子餐費'], ['T4', -2480, d(Math.max(1, today - 2)), null, '測試百貨', 'card', null, true, '測試銀行'],
  ['T5', -60, d(Math.max(1, today - 2)), null, '測試超商', 'csv', '餐飲'], ['T6', 52000, d(1), '薪水', null, 'manual', '薪資'], ['T7', -15000, d(1), '房租', null, 'manual', '居家'],
  ['T8', -420, d(Math.max(1, today - 3)), '看診', null, 'manual', '醫療'],
].map(([id, amount, occurred_on, note, merchant, source, cat, review, bank]) => ({ id, amount, occurred_on, note, merchant, source, category_id: cat ? cid(cat) : null, needs_review: !!review || !cat, bank: bank || null }));
const summary = () => { const g = {}; tx.forEach(t => { const k = t.category_id || 'none'; const c = CATS.find(x => x.id === t.category_id); g[k] = g[k] || { category_id: t.category_id, category: c?.name || '未分類', icon: c?.icon || '❔', kind: t.amount < 0 ? 'expense' : 'income', total: 0 }; g[k].total += Math.abs(t.amount); }); return Object.values(g).sort((a, b) => b.total - a.total); };
const trend = [5, 4, 3, 2, 1, 0].map(k => ({ month: d(1, m - k), expense: 18000 + k * 1700, income: 52000 }));
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
    fs.readFile(path.join(ROOT, p), (e, b) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': T[path.extname(p)] || 'application/octet-stream' }); r.end(b); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await pw.chromium.launch();
  const ctx = await browser.newContext({ ...pw.devices['iPhone 13'], serviceWorkers: 'block' });
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: 'x.' + Buffer.from(JSON.stringify({ sub: 'U1', exp })).toString('base64url') + '.y', token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user: { id: 'U1', email: '0912345678@family.example.com', aud: 'authenticated', role: 'authenticated' } };
  if (!process.env.SHOT_LOGGED_OUT) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [`sb-${REF}-auth-token`, JSON.stringify(session)]);
  await ctx.route(`https://${REF}.supabase.co/**`, async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname, mth = req.method();
    const json = b => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
    if (p.startsWith('/auth/')) return json(session.user);
    if (p === '/rest/v1/ledgers') return json([{ id: 'L1', name: '我的記帳' }]);
    if (p === '/rest/v1/categories') return json(CATS);
    if (p === '/rest/v1/keyword_rules') return json([]);
    if (p === '/rest/v1/rpc/monthly_summary') return json(summary());
    if (p === '/rest/v1/rpc/monthly_trend') return json(trend);
    if (p === '/rest/v1/statement_uploads') return json([{ status: 'done', error: null, created_at: d(today) + 'T20:37:00' }, { status: 'pending', error: null, created_at: d(today) + 'T21:10:00' }]);
    if (p === '/rest/v1/import_runs') return json([{ source: 'card', title: '測試銀行 信用卡帳單', inserted: 24, duplicates: 0, needs_review: 1, created_at: d(today) + 'T20:43:00' }, { source: 'manual_csv', title: '手動匯入電子發票', inserted: 10, duplicates: 0, needs_review: 0, created_at: d(today) + 'T16:47:00' }]);
    if (p === '/rest/v1/transactions') {
      if (u.searchParams.get('needs_review') === 'eq.true') {
        const rv = tx.filter(t => t.needs_review);
        if (mth === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '0-0/' + rv.length, 'access-control-expose-headers': 'content-range', 'content-type': 'application/json' }, body: '' });
        return json(rv);
      }
      if (mth !== 'GET') return json([]); return json(tx);
    }
    return json([]);
  });
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const shot = async n => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, n + '.png'), fullPage: !process.env.SHOT_VIEWPORT }); console.log('shot', n); };   // SHOT_VIEWPORT=1：只截手機一個畫面（看按鈕有沒有被擋住）
  await page.goto(base);
  if (process.env.SHOT_LOGGED_OUT) { await page.waitForTimeout(1500); await shot('00-登入'); }
  else {
    await page.waitForSelector('#recent li', { timeout: 20000 });
    await shot('01-記帳');
    if (process.env.SHOT_TYPE) { await page.fill('#nlInput', process.env.SHOT_TYPE); await shot('01b-一句話預覽'); }
    for (const [tab, n] of [['tabChart', '02-分析'], ['tabList', '03-明細'], ['tabImport', '04-匯入'], ['tabBook', '05-我的']]) { await page.click(`nav button[data-tab="${tab}"]`); await shot(n); }
    await page.click('nav button[data-tab="tabList"]'); await page.click('#txList li.tx >> nth=0'); await shot('06-修改視窗');
    await page.click('#edClose'); await page.click('nav button[data-tab="tabHome"]'); if (await page.locator('#btnManual').count()) { await page.click('#btnManual'); await shot('07-記一筆'); await page.click('#edClose'); }
    if (await page.locator('#reviewBar').isVisible().catch(() => false)) { await page.click('#reviewBar'); await shot('08-待確認'); }
  }
  console.log('errors:', errors.length ? errors : 'none');
  await browser.close(); srv.close();
})();
