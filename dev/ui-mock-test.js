// 本機畫面測試（不連正式資料庫）：用 Playwright 攔截所有 Supabase 請求、回傳假資料，驗證 v3 操作（記一筆、修改、刪除、待確認、搜尋、篩選、版本）。
// 用法：node dev/ui-mock-test.js   （需要 Playwright；可設 PLAYWRIGHT_PATH）。會自己開一個本機靜態伺服器。
//   UI_MOBILE=1：手機模擬（iPhone 13 尺寸、點擊改成觸控 tap）；UI_ENGINE=webkit：用 WebKit（需另裝）。
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const pw = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const ENGINE = process.env.UI_ENGINE || 'chromium';
const MOBILE = ENGINE === 'webkit' || process.env.UI_MOBILE === '1';
const ROOT = path.join(__dirname, '..');
const REF = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)[1];
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const LEDGER = 'L1', CAT_FOOD = 'C1', CAT_SHOP = 'C2', CAT_SALARY = 'C3';
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = ymd(new Date()), yest = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); })();
let tx = [
  { id: 'T1', amount: -120, occurred_on: today, note: '午餐', merchant: null, source: 'manual', category_id: CAT_FOOD, needs_review: false, bank: null },
  { id: 'T2', amount: -850, occurred_on: today, note: '測試商店X', merchant: '測試商店X', source: 'card', category_id: null, needs_review: true, bank: '測試銀行' },
  { id: 'T3', amount: 30000, occurred_on: today, note: '薪水', merchant: null, source: 'manual', category_id: CAT_SALARY, needs_review: false, bank: null },
];
// 022：品項分類、缺銀行、疑似重複
const itemPatches = [], bankPatches = [], rpcs = [], dismissed = [];
let noBank = [
  { id: 'NB1', amount: -200, occurred_on: today, created_at: '2026-12-01T00:00:00Z', merchant: '缺銀行商店甲', note: null, source: 'card', category_id: CAT_SHOP, needs_review: false, bank: null },
  { id: 'NB2', amount: 300, occurred_on: today, created_at: '2026-12-01T00:00:00Z', merchant: '缺銀行退款乙', note: null, source: 'card', category_id: null, needs_review: false, bank: null },
];
let dups = [
  { keep_id: 'K1', keep_date: today, keep_source: 'csv', keep_title: '測試超市', drop_id: 'D1', drop_date: today, drop_source: 'card', drop_title: 'TEST MARKET', amount: 500 },
  { keep_id: 'K2', keep_date: today, keep_source: 'ocr', keep_title: '測試小吃', drop_id: 'D2', drop_date: today, drop_source: 'card', drop_title: 'TEST FOOD', amount: 90 },
];
let items = [{ id: 'I1', name: '便當', amount: 200, category_id: null, needs_review: false }, { id: 'I2', name: '衛生紙', amount: 100, category_id: null, needs_review: true }];
let projects = [{ id: 'P1', ledger_id: LEDGER, name: '舊專案', icon: '📁', closed: true }];
const patches = [], inserts = [], rules = [], uploads = [], newCats = [], catPatches = [];
let passed = 0, failed = 0, seq = 0;
const check = (n, ok, got) => { ok ? passed++ : failed++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok || got === undefined ? '' : '  實際：' + JSON.stringify(got))); };

(async () => {
  const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
    fs.readFile(path.join(ROOT, p), (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': T[path.extname(p)] || 'application/octet-stream' }); r.end(d); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await pw[ENGINE].launch();
  const ctx = await browser.newContext(MOBILE ? { ...pw.devices['iPhone 13'], serviceWorkers: 'block' } : { viewport: { width: 420, height: 900 }, serviceWorkers: 'block' });
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: 'x.' + Buffer.from(JSON.stringify({ sub: 'U1', exp })).toString('base64url') + '.y', token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r',
    user: { id: 'U1', email: '0912345678@family.example.com', aud: 'authenticated', role: 'authenticated' } };
  await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [`sb-${REF}-auth-token`, JSON.stringify(session)]);
  await ctx.route(`https://${REF}.supabase.co/**`, async route => {
    const req = route.request(), u = new URL(req.url()), m = req.method(), p = u.pathname;
    const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
    if (p.startsWith('/auth/')) return json({ ...session.user });
    if (p === '/rest/v1/ledgers') return json([{ id: LEDGER, name: '我的記帳' }]);
    if (p === '/rest/v1/categories' && m === 'PATCH') { catPatches.push({ q: u.search, body: JSON.parse(req.postData()) }); return json([]); }
    if (p === '/rest/v1/categories' && m === 'POST') { const b = JSON.parse(req.postData()); newCats.push(b); return json({ id: 'CNEW' + newCats.length, ...b }); }
    if (p === '/rest/v1/categories') return json([{ id: CAT_FOOD, name: '餐飲', kind: 'expense', icon: '🍜', sort: 1 }, { id: CAT_SHOP, name: '購物', kind: 'expense', icon: '🛍️', sort: 3 }, { id: CAT_SALARY, name: '薪資', kind: 'income', icon: '💰', sort: 1 }]);
    if (p === '/rest/v1/keyword_rules') { if (m === 'POST') { rules.push(JSON.parse(req.postData())); return json([]); } return json([]); }
    if (p.startsWith('/storage/v1/object/')) return json({ Key: p.slice(19) });
    if (p === '/rest/v1/statement_uploads') { if (m === 'POST') { uploads.push(JSON.parse(req.postData())); return json([]); } return json([...uploads.map((u, i) => ({ ...u, status: 'pending', error: null, created_at: '2026-12-02T08:18:00' })), { kind: 'card', status: 'done', error: null, created_at: '2026-12-01T08:00:00' }, { kind: 'card', status: 'failed', error: '本機辨識連續逾時 3 次', created_at: '2026-12-01T09:00:00' }]); }
    if (p === '/rest/v1/import_runs') return json([{ source: 'card', period: '2026-12', title: '台新銀行 信用卡帳單', inserted: 20, duplicates: 0, needs_review: 0, note: '對帳：20 筆｜✓ 與帳單合計相符', created_at: '2026-12-03T09:00:00' }, { source: 'card', period: '2026-12', title: '某銀行 信用卡帳單', inserted: 5, duplicates: 0, needs_review: 1, note: '對帳：5 筆｜⚠ 1 筆日期異常', created_at: '2026-12-03T08:00:00' }]);
    if (p === '/rest/v1/rpc/monthly_summary') return json(items.some(i => i.category_id) ? [{ category_id: CAT_SHOP, category: '購物', icon: '🛍️', kind: 'expense', total: 100, tx_count: 1 }] : []);
    if (p === '/rest/v1/projects') {
      if (m === 'POST') { const b = { id: 'P' + (projects.length + 1), closed: false, ...JSON.parse(req.postData()) }; projects.unshift(b); return json(b); }
      if (m === 'PATCH') { const id = u.searchParams.get('id').slice(3), b = JSON.parse(req.postData()); projects = projects.map(x => x.id === id ? { ...x, ...b } : x); return json([]); }
      return json(projects);
    }
    if (p === '/rest/v1/rpc/project_totals') return json([...new Set(tx.map(t => t.project_id).filter(Boolean))].map(id => { const r = tx.filter(t => t.project_id === id), ds = r.map(t => t.occurred_on).sort();
      return { project_id: id, expense: r.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0), income: r.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0), tx_count: r.length, first_on: ds[0], last_on: ds[ds.length - 1] }; }));
    if (p === '/rest/v1/rpc/dup_candidates') return json(dups);
    if (p === '/rest/v1/rpc/merge_duplicate' || p === '/rest/v1/rpc/unmerge_duplicate') { const b = JSON.parse(req.postData()); rpcs.push({ fn: p.split('/').pop(), ...b }); dups = dups.filter(d => d.drop_id !== b.p_drop); return json(null); }
    if (p === '/rest/v1/dup_dismissed') { const b = JSON.parse(req.postData()); dismissed.push(b); dups = dups.filter(d => d.drop_id !== b.drop_id); return json([]); }
    if (p === '/rest/v1/transaction_items') {
      if (m === 'PATCH') { const id = u.searchParams.get('id').slice(3), b = JSON.parse(req.postData()); itemPatches.push({ id, ...b }); items = items.map(i => i.id === id ? { ...i, ...b } : i); return json([]); }
      if (u.searchParams.get('transaction_id')) return json(items);
      return json(items.filter(i => i.category_id).map(i => ({ transaction_id: 'T4', category_id: i.category_id, amount: i.amount })));
    }
    if (p.startsWith('/rest/v1/rpc/')) return json([]);
    if (p === '/rest/v1/transactions') {
      const id = (u.searchParams.get('id') || '').replace('eq.', '');
      if (m === 'GET' && id.startsWith('in.')) return json([
        { id: 'K1', category_id: CAT_FOOD, bank: null, external_ref: 'AB12345678', transaction_items: [{ name: '測試便當', amount: 500, line_no: 1 }] },
        { id: 'D1', category_id: CAT_SHOP, bank: '測試銀行', external_ref: 'card:x', transaction_items: [] },
      ]);
      if (m === 'PATCH' && id.startsWith('in.')) { bankPatches.push({ ids: id, ...JSON.parse(req.postData()) }); noBank = []; return json([]); }
      if (u.searchParams.get('bank') === 'is.null') return json(noBank);
      if (u.searchParams.get('bank') === 'not.is.null') return json([{ bank: '測試銀行' }]);
      if (u.searchParams.get('dup_of') === 'not.is.null') return json(rpcs.some(r => r.fn === 'merge_duplicate') && !rpcs.some(r => r.fn === 'unmerge_duplicate') ? [{ id: 'D1', amount: -500, occurred_on: today, merchant: 'TEST MARKET', note: null, source: 'card' }] : []);
      if (m === 'PATCH') { const b = JSON.parse(req.postData()); patches.push({ id, ...b }); tx = tx.map(t => t.id === id ? { ...t, ...b } : t); return json([]); }
      if (m === 'DELETE') { tx = tx.filter(t => t.id !== id); return json([]); }
      if (m === 'POST') { const b = JSON.parse(req.postData()); const rows = Array.isArray(b) ? b : [b]; rows.forEach(r => { inserts.push(r); tx.unshift({ id: 'N' + (++seq), merchant: null, source: 'manual', needs_review: false, bank: null, ...r }); }); return json([]); }
      if (u.searchParams.get('needs_review') === 'eq.true') {
        const rv = tx.filter(t => t.needs_review);
        if (m === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '0-0/' + rv.length, 'access-control-expose-headers': 'content-range', 'content-type': 'application/json' }, body: '' });
        return json(rv);
      }
      if (u.searchParams.get('project_id')) return json(tx.filter(t => t.project_id === u.searchParams.get('project_id').slice(3)));
      const from = (u.searchParams.getAll('occurred_on').find(x => x.startsWith('gte.')) || 'gte.0000').slice(4);
      const to = (u.searchParams.getAll('occurred_on').find(x => x.startsWith('lt.')) || 'lt.9999').slice(3);
      return json(tx.filter(t => t.occurred_on >= from && t.occurred_on < to));
    }
    if (p.startsWith('/rest/v1/')) return json([]);
    return json({});
  });
  if (process.env.SUPABASE_JS) await ctx.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(process.env.SUPABASE_JS, 'utf8') }));   // 連不到 CDN 的沙盒：改用本機打包的 supabase-js
  const page = await ctx.newPage(); const errors = [];
  if (MOBILE) { const click = page.click.bind(page); page.click = (sel, o) => page.tap(sel, o).catch(() => click(sel, o)); }   // 手機：用觸控 tap
  if (process.env.DEBUG_UI) page.on('console', m => console.log('[console]', m.type(), m.text().slice(0, 200)));
  page.on('pageerror', e => errors.push(String(e))); page.on('dialog', d => d.accept());
  const closed = () => page.waitForSelector('#editDlg:not([open])', { state: 'attached' });
  const catOn = () => page.evaluate(() => document.querySelector('#edCats button.on')?.dataset.cat);
  try {
    await page.goto(base);
    await page.waitForSelector('#recent li.tx', { timeout: 20000 });
    // 1. 首頁
    check('首頁最近記錄 3 筆', (await page.locator('#recent li.tx').count()) === 3);
    check('帳目列標題是「說明」不是分類（午餐）', (await page.textContent('#recent li.tx[data-id="T1"] .tt')).trim() === '午餐');
    check('有待確認時首頁出現提示（1 筆）', await page.locator('#reviewBar').isVisible() && (await page.textContent('#reviewN')) === '1');
    check('首頁沒有刪除 ✕（刪除改在修改視窗內）', (await page.locator('#recent [data-del]').count()) === 0);
    // 2. 修改手動帳目
    await page.click('#recent li.tx[data-id="T1"] .t'); await page.waitForSelector('#editDlg[open]');
    check('修改視窗：標題、金額 120、說明、分類餐飲、支出', (await page.textContent('#edTitle')).includes('修改') && (await page.inputValue('#edAmt')) === '120'
      && (await page.inputValue('#edText')) === '午餐' && (await catOn()) === CAT_FOOD && (await page.locator('#edExp.on').count()) === 1);
    check('修改視窗有刪除鈕', await page.locator('#edDel').isVisible());
    await page.fill('#edAmt', '135'); await page.fill('#edText', '午餐便當'); await page.click('#edSave'); await closed();
    const p1 = patches.find(x => x.id === 'T1');
    check('存檔送出 amount=-135、note=午餐便當、needs_review=false', p1 && p1.amount === -135 && p1.note === '午餐便當' && p1.needs_review === false && !('merchant' in p1), p1);
    check('手動帳目改分類不會建立關鍵字規則', rules.length === 0, rules);
    await page.waitForFunction(() => document.getElementById('recent').textContent.includes('午餐便當'));
    // 3. 待確認：首頁提示 → 明細只列待確認 → 點分類格「購物」存檔
    await page.click('#reviewBar'); await page.waitForSelector('#tabList:not(.hidden)');
    await page.waitForFunction(() => document.querySelector('#lFilt button.on')?.dataset.f === 'review' && document.querySelectorAll('#txList li.tx').length === 1, null, { timeout: 5000 }).catch(() => {});
    check('點提示後切到明細並篩選「待確認」', (await page.locator('#lFilt button.on').getAttribute('data-f')) === 'review' && (await page.locator('#txList li.tx').count()) === 1);
    await page.click('#txList li.tx[data-id="T2"] .t'); await page.waitForSelector('#editDlg[open]');
    check('信用卡帳目顯示來源與銀行', (await page.textContent('#edSrc')).includes('測試銀行'));
    await page.click(`#edCats button[data-cat="${CAT_SHOP}"]`);
    check('點分類格後「購物」變成選取', (await catOn()) === CAT_SHOP);
    await page.click('#edSave'); await closed();
    const p2 = patches.find(x => x.id === 'T2');
    check('信用卡帳目：category=購物、needs_review=false、改 merchant 不改 note', p2 && p2.category_id === CAT_SHOP && p2.needs_review === false && p2.merchant === '測試商店X' && !('note' in p2), p2);
    check('信用卡帳目改分類 → 記住關鍵字「測試商店X」＝購物', rules.length === 1 && rules[0].keyword === '測試商店X' && rules[0].category_id === CAT_SHOP, rules);
    await page.waitForFunction(() => !document.querySelector('#txList li.tx[data-id="T2"]'));
    check('處理完後待確認清單變空、首頁提示消失', (await page.textContent('#txList')).includes('沒有待確認') && await page.locator('#reviewBar').isHidden());
    // 4. 明細：篩選與搜尋
    await page.click('#lFilt button[data-f="all"]');
    check('明細依日期分組（有日期標題）', (await page.locator('#txList li.dayhead').count()) >= 1);
    await page.click('#lFilt button[data-f="income"]');
    check('篩選「收入」只剩薪水', (await page.locator('#txList li.tx').count()) === 1 && (await page.textContent('#txList')).includes('薪水'));
    await page.click('#lFilt button[data-f="all"]'); await page.fill('#lq', '便當');
    check('搜尋「便當」只剩午餐便當', (await page.locator('#txList li.tx').count()) === 1 && (await page.textContent('#txList')).includes('午餐便當'));
    await page.fill('#lq', '');
    // 5. 記一筆（右下角 ＋）：金額必填、分類格、昨天、說明
    check('明細頁有右下角 ＋', await page.locator('#fab').isVisible());
    await page.click('#fab'); await page.waitForSelector('#editDlg[open]');
    check('記一筆：標題、沒有刪除鈕、預設今天、預設未分類', (await page.textContent('#edTitle')).includes('記一筆') && await page.locator('#edDel').isHidden()
      && (await page.inputValue('#edDate')) === today && (await page.locator('#edDates button.on').textContent()) === '今天' && (await catOn()) === '');
    await page.click('#edSave');
    check('金額空白不能存、視窗不關', (await page.locator('#editDlg[open]').count()) === 1 && inserts.length === 0);
    await page.fill('#edAmt', '250'); await page.click(`#edCats button[data-cat="${CAT_FOOD}"]`); await page.click('#edDates button[data-d="-1"]'); await page.fill('#edText', '晚餐');
    check('點「昨天」日期變成昨天', (await page.inputValue('#edDate')) === yest);
    await page.click('#edSave'); await closed();
    const ins = inserts[0] || {};
    check('新增送出 amount=-250、昨天、餐飲、晚餐', ins.amount === -250 && ins.occurred_on === yest && ins.category_id === CAT_FOOD && ins.note === '晚餐' && ins.ledger_id === LEDGER, ins);
    if (yest.slice(0, 7) !== today.slice(0, 7)) {   // 今天是 1 號：昨天在上個月，新記的一筆應自動切到上個月，才看得到
      const want = `${+yest.slice(0, 4)} 年 ${+yest.slice(5, 7)} 月`;
      await page.waitForFunction(w => document.getElementById('lLabel').textContent === w, want, { timeout: 5000 }).catch(() => {});
      check('記在上個月的一筆：自動切到上個月', (await page.textContent('#lLabel')) === want, await page.textContent('#lLabel'));
      await page.click('#lNext'); await page.waitForFunction(() => document.querySelector('#txList li.tx[data-id="T1"]'), null, { timeout: 5000 });
    }
    // 5b. 消費排行（單筆前 5 大）在「分析」頁，不在首頁
    check('首頁沒有消費排行', (await page.locator('#tabHome #top5').count()) === 0);
    await page.click('nav button[data-tab="tabChart"]');
    await page.waitForSelector('#tabChart #top5 li.tx', { timeout: 5000 });
    const rankAmts = await page.evaluate(() => [...document.querySelectorAll('#top5 li.tx b')].map(b => Number(b.textContent.replace(/[^0-9]/g, ''))));
    check('分析頁有消費排行，最多 5 筆，金額由大到小', rankAmts.length >= 1 && rankAmts.length <= 5 && rankAmts.every((v, i) => i === 0 || rankAmts[i - 1] >= v), JSON.stringify(rankAmts));
    check('排行第一名帶 🥇', (await page.textContent('#top5 li.tx .tt')).includes('🥇'));
    // 5c. 分類管理（「我的」分頁）：改名與圖示
    await page.click('nav button[data-tab="tabBook"]');
    check('分類管理列出分類（含餐飲、薪資）', await page.locator('#catMgr li[data-cid] >> text=餐飲').count() === 1 && await page.locator('#catMgr li[data-cid] >> text=薪資').count() === 1);
    await page.click('#catMgr li[data-cid="' + CAT_FOOD + '"] [data-edit]');
    await page.fill('#catMgr li[data-cid="' + CAT_FOOD + '"] [data-f="name"]', '吃飯'); await page.fill('#catMgr li[data-cid="' + CAT_FOOD + '"] [data-f="icon"]', '🍙');
    await page.click('#catMgr [data-save]');
    await page.waitForFunction(() => document.querySelector('#catMgr li[data-cid] [data-edit]') && [...document.querySelectorAll('#catMgr li span')].some(x => x.textContent === '吃飯'), null, { timeout: 5000 });
    check('改名送出：PATCH 名稱＋圖示，指向該分類', catPatches.length === 1 && catPatches[0].body.name === '吃飯' && catPatches[0].body.icon === '🍙' && catPatches[0].q.includes(CAT_FOOD), JSON.stringify(catPatches));
    check('改名後列表顯示新圖示', (await page.textContent('#catMgr li[data-cid="' + CAT_FOOD + '"]')).includes('🍙'));
    await page.click('#catMgr li[data-cid="' + CAT_SHOP + '"] [data-edit]'); await page.fill('#catMgr li[data-cid="' + CAT_SHOP + '"] [data-f="name"]', '吃飯'); await page.click('#catMgr [data-save]');
    check('同名分類不會送出改名', catPatches.length === 1);
    await page.click('#catMgr [data-cancel]');
    // 6. 首頁「用表單輸入」→ 切收入：分類格只剩收入分類
    await page.click('nav button[data-tab="tabHome"]'); await page.click('#btnManual'); await page.waitForSelector('#editDlg[open]');
    await page.click('#edInc');
    check('切到收入後分類格只剩薪資＋未分類', await page.evaluate(() => [...document.querySelectorAll('#edCats button')].map(b => b.textContent.trim()).join('|')) === '💰薪資|❔未分類|＋新增分類');
    await page.click('#edExp');
    check('新增分類表單一開始是收起的', !(await page.locator('#newCat').isVisible()));
    await page.click('#edCats button[data-add]');
    check('按「新增分類」會出現名稱輸入', await page.locator('#newCat').isVisible());
    await page.fill('#ncIcon', '🎓'); await page.fill('#ncName', '學費'); await page.click('#ncSave');
    await page.waitForFunction(() => [...document.querySelectorAll('#edCats button')].some(b => b.textContent.includes('學費')), null, { timeout: 5000 });
    check('新增分類送出：名稱、圖示、支出、帳本', newCats.length === 1 && newCats[0].name === '學費' && newCats[0].icon === '🎓' && newCats[0].kind === 'expense' && newCats[0].ledger_id === LEDGER, JSON.stringify(newCats));
    check('新分類出現在分類格並自動選中', (await page.evaluate(() => document.querySelector('#edCats button.on')?.textContent.trim())) === '🎓學費');
    check('新增後表單收起', !(await page.locator('#newCat').isVisible()));
    await page.click('#edCats button[data-add]'); await page.fill('#ncName', '學費'); await page.click('#ncSave');
    check('重複名稱不會再送出新增', newCats.length === 1);
    await page.click('#edClose'); await closed();
    // 7. 修改視窗裡刪除
    await page.click('#recent li.tx[data-id="T1"] .t'); await page.waitForSelector('#editDlg[open]');
    await page.click('#edDel'); await closed();
    await page.waitForFunction(() => !document.querySelector('#recent li.tx[data-id="T1"]'));
    check('修改視窗裡刪除後列表少一筆', !tx.some(t => t.id === 'T1'));
    // 7b. 上傳：信用卡帳單與發票各有按鈕，送出的 kind 不同
    await page.click('nav button[data-tab="tabImport"]');
    check('匯入頁有「拍信用卡帳單」與「拍發票」兩個按鈕', (await page.locator('#uploadBox .upl span').allTextContents()).join('|').includes('信用卡帳單') && (await page.locator('#uploadBox .upl span').allTextContents()).join('|').includes('發票'));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    await page.setInputFiles('#invFiles', { name: 'inv.png', mimeType: 'image/png', buffer: png });
    await page.waitForFunction(() => document.getElementById('uploadInfo').textContent.includes('已上傳 1 張發票'), null, { timeout: 8000 }).catch(() => {});
    check('發票上傳送出 kind=invoice、holder、帳本', uploads.length === 1 && uploads[0].kind === 'invoice' && uploads[0].ledger_id === LEDGER && uploads[0].holder === 'Stanley' && uploads[0].storage_path.startsWith(LEDGER + '/') && uploads[0].storage_path.endsWith('.jpg'), uploads);
    await page.setInputFiles('#billFiles', { name: 'bill.png', mimeType: 'image/png', buffer: png });
    await page.waitForFunction(() => document.getElementById('uploadInfo').textContent.includes('信用卡帳單'), null, { timeout: 8000 }).catch(() => {});
    check('信用卡帳單上傳送出 kind=card', uploads.length === 2 && uploads[1].kind === 'card', uploads);
    check('上傳紀錄標示「發票照片」與「帳單照片」', (await page.textContent('#uploads')).includes('發票照片') && (await page.textContent('#uploads')).includes('帳單照片'));
    check('已匯入（done）的上傳不顯示，失敗的留著並顯示原因', !(await page.textContent('#uploads')).includes('已匯入') && (await page.textContent('#uploads')).includes('失敗') && (await page.textContent('#uploads')).includes('連續逾時 3 次'));
    check('匯入紀錄只留有警示的（日期異常），正常對帳不顯示', await page.locator('#runsCard').isVisible() && (await page.textContent('#importRuns')).includes('日期異常') && !(await page.textContent('#importRuns')).includes('與帳單合計相符'));
    // 7b2. 貼上截圖：先預覽，按上傳才送出
    const paste = () => page.evaluate(b64 => { const dt = new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 's.png', { type: 'image/png' })); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, png.toString('base64'));
    await paste(); await paste();
    check('貼上兩張截圖只預覽、不自動上傳', (await page.locator('#pasteList img').count()) === 2 && uploads.length === 2);
    await page.click('#pasteList .pimg button');
    check('可移除單張截圖', (await page.locator('#pasteList img').count()) === 1);
    await page.click('#pasteSend'); await page.waitForSelector('#pasteTray.hidden', { state: 'attached' });
    check('貼上的截圖以 kind=card 上傳', uploads.length === 3 && uploads[2].kind === 'card' && uploads[2].storage_path.endsWith('.jpg'), uploads);
    await page.click('nav button[data-tab="tabHome"]'); await paste();
    check('不在匯入頁時貼上不收圖', (await page.locator('#pasteList img').count()) === 0);
    await page.click('nav button[data-tab="tabImport"]');
    // 7c. 待處理：首頁提示 → 匯入頁；缺銀行、疑似重複
    await page.click('nav button[data-tab="tabHome"]');
    check('首頁提示缺銀行與疑似重複', await page.locator('#todoBar').isVisible() && (await page.textContent('#todoText')) === '2 筆刷卡沒有銀行、2 組疑似重複', await page.textContent('#todoText'));
    await page.click('#todoBar'); await page.waitForSelector('#bankCard:not(.hidden)');
    const g = await page.textContent('#bankList li.bankg');
    check('同一批缺銀行的刷卡合成一組，支出與退款分開列', (await page.locator('#bankList li.bankg').count()) === 1 && ['2 筆', '支出 200', '退款／折抵 300'].every(x => g.includes(x)), g);
    check('缺銀行卡片列出每一筆明細（商店、金額、正負號）', (await page.locator('#bankList li.tx').count()) === 2 && ['缺銀行商店甲', '-200', '缺銀行退款乙', '+300'].every(x => g.includes(x)), g);
    if (process.env.SHOT_BANK) await page.locator('#bankCard').screenshot({ path: process.env.SHOT_BANK });
    await page.click('#bankList li.tx[data-id="NB1"] .t'); await page.waitForSelector('#editDlg[open]');
    check('點明細可開啟修改視窗', (await page.inputValue('#edText')) === '缺銀行商店甲' && (await page.inputValue('#edAmt')) === '200' && bankPatches.length === 0);
    await page.click('#edClose'); await closed();
    await page.fill('#bankList input', '測試二銀'); await page.click('#bankList [data-apply]');
    await page.waitForSelector('#bankCard.hidden', { state: 'attached' });
    check('套用銀行：整批更新', bankPatches.length === 1 && bankPatches[0].bank === '測試二銀' && bankPatches[0].ids.includes('NB1') && bankPatches[0].ids.includes('NB2'), bankPatches);
    const recs = await page.locator('#dupList li[data-i="0"] .rec').allTextContents();
    check('疑似重複兩筆各自完整呈現（來源、名稱、金額、分類、號碼／銀行、品項）', recs.length === 2
      && ['發票', '測試超市', '500', 'AB12345678', '測試便當'].every(x => recs[0].includes(x)) && ['信用卡', 'TEST MARKET', '500', '測試銀行'].every(x => recs[1].includes(x)), recs);
    if (process.env.SHOT) await page.locator('#dupCard').screenshot({ path: process.env.SHOT });
    await page.click('#dupList li[data-i="0"] [data-same]');
    await page.waitForFunction(() => document.querySelectorAll('#dupList li').length === 1);
    check('「同一筆」：保留發票、排除刷卡', rpcs[0].fn === 'merge_duplicate' && rpcs[0].p_keep === 'K1' && rpcs[0].p_drop === 'D1', rpcs);
    await page.click('#dupList li[data-i="0"] [data-diff]');
    await page.waitForSelector('#dupCard.hidden', { state: 'attached' });
    check('「不是」：記下來不再詢問', dismissed.length === 1 && dismissed[0].keep_id === 'K2' && dismissed[0].drop_id === 'D2' && dismissed[0].ledger_id === LEDGER, dismissed);
    await page.click('#mergedSum'); await page.click('#mergedList [data-undo]');
    await page.waitForSelector('#mergedCard.hidden', { state: 'attached' });
    check('已合併的可以還原', rpcs.some(r => r.fn === 'unmerge_duplicate' && r.p_drop === 'D1'), rpcs);
    // 7d. 發票品項分類
    tx.unshift({ id: 'T4', amount: -300, occurred_on: today, note: '便當', merchant: '測試超市', source: 'ocr', category_id: CAT_FOOD, needs_review: true, bank: null });
    await page.click('nav button[data-tab="tabHome"]'); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForSelector('#recent li.tx[data-id="T4"]', { timeout: 5000 });
    await page.click('#recent li.tx[data-id="T4"] .t'); await page.waitForSelector('#edItemBox:not(.hidden)');
    check('發票修改視窗列出品項，分不出的標「待確認」', (await page.locator('#edItems li').count()) === 2 && (await page.textContent('#edItems')).includes('待確認'));
    const before = rules.length;
    await page.selectOption('#edItems select[data-i="1"]', CAT_SHOP); await page.click('#edSave'); await closed();
    const ip = itemPatches.find(x => x.id === 'I2');
    check('存檔寫回品項分類並解除待確認', ip && ip.category_id === CAT_SHOP && ip.needs_review === false && !itemPatches.some(x => x.id === 'I1'), itemPatches);
    check('改過的品項名稱記成規則', rules.length === before + 1 && JSON.stringify(rules[before]).includes('衛生紙'), rules.slice(before));
    await page.click('nav button[data-tab="tabChart"]');
    await page.waitForFunction(() => document.querySelector('#top5 li.tx[data-id="T4"]'), null, { timeout: 5000 });
    await page.click(`#legend li[data-cat="${CAT_SHOP}"]`);
    const row = await page.textContent('#catDetail li.tx[data-id="T4"]');
    check('分類明細只算該分類的品項金額（100），並標示整張 300', row.includes('部分品項（整張 300）') && row.includes('-100'), row);
    // 7e. 專案：新增、一句話帶入、修改視窗、分析合計、結束
    const shot = async n => { if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, n + '.png') }); };
    await page.click('nav button[data-tab="tabHome"]');
    check('專案選單預設「不分專案」，不列出已結束的', (await page.inputValue('#nlProj')) === '' && !(await page.textContent('#nlProj')).includes('舊專案'));
    await page.selectOption('#nlProj', '+'); await page.waitForSelector('#tabBook:not(.hidden)');
    await page.fill('#npName', '台東之旅'); await page.click('#npSave');
    await page.waitForFunction(() => document.getElementById('projMgr').textContent.includes('台東之旅'));
    const pid = projects[0].id;
    check('新增專案送出名稱、帳本，並設為目前專案', projects[0].name === '台東之旅' && projects[0].ledger_id === LEDGER && (await page.inputValue('#nlProj')) === pid, projects);
    await page.waitForTimeout(200); await shot('book');
    await page.click('nav button[data-tab="tabHome"]'); const n0 = inserts.length;
    await page.fill('#nlInput', '午餐 260 停車 40'); await page.waitForSelector('#nlPreview .pv'); await shot('home');
    await page.click('#nlSave'); await page.waitForFunction(() => document.getElementById('recent').textContent.includes('台東之旅'));
    check('一句話兩筆都帶入目前專案', inserts.length === n0 + 2 && inserts.slice(n0).every(x => x.project_id === pid), inserts.slice(n0));
    await page.click('#recent li.tx[data-id="T4"] .t'); await page.waitForSelector('#editDlg[open]');
    check('修改既有帳目：維持原本的「不分專案」，不會自動帶入目前專案', (await page.locator('#edProjs button.on').getAttribute('data-proj')) === '');
    await page.click(`#edProjs button[data-proj="${pid}"]`); await page.locator('#edProjs').scrollIntoViewIfNeeded(); await shot('sheet'); await page.click('#edSave'); await closed();
    check('修改送出 project_id', patches.filter(x => x.id === 'T4').pop().project_id === pid);
    await page.click('nav button[data-tab="tabList"]'); await page.fill('#lq', '台東');
    await page.waitForFunction(() => document.querySelectorAll('#txList li.tx').length === 3, null, { timeout: 5000 }).catch(() => {});
    check('明細可用專案名稱搜尋（3 筆）', (await page.locator('#txList li.tx').count()) === 3); await page.fill('#lq', '');
    await page.click('nav button[data-tab="tabChart"]'); await page.waitForFunction(() => document.getElementById('byProj').textContent.includes('600'), null, { timeout: 5000 }).catch(() => {});
    check('分析頁專案合計 600、3 筆', (await page.textContent('#byProj')).includes('600') && (await page.textContent('#byProj')).includes('3 筆'), await page.textContent('#byProj'));
    await page.click(`#byProj li[data-proj="${pid}"]`); await page.waitForSelector('#projDetail li.tx');
    check('點專案展開 3 筆明細', (await page.locator('#projDetail li.tx').count()) === 3);
    await page.locator('#byProj').scrollIntoViewIfNeeded(); await shot('chart');
    await page.click('nav button[data-tab="tabBook"]'); await page.click(`#projMgr li[data-pid="${pid}"] [data-close]`);
    await page.waitForFunction(() => document.querySelectorAll('#projMgr .tag').length === 2);
    check('結束專案：選單移除、目前專案清空', projects[0].closed === true && (await page.inputValue('#nlProj')) === '' && !(await page.textContent('#nlProj')).includes('台東之旅'));
    await page.click('nav button[data-tab="tabHome"]'); await page.click('#recent li.tx[data-id="T4"] .t'); await page.waitForSelector('#editDlg[open]');
    check('已結束專案的舊帳目仍保留專案', (await page.locator('#edProjs button.on').getAttribute('data-proj')) === pid); await page.click('#edClose'); await closed();
    // 7f. 計算機
    const amtOf = () => patches.filter(x => x.id === 'T4').pop().amount;
    await page.click('#recent li.tx[data-id="T4"] .t'); await page.waitForSelector('#editDlg[open]');
    check('只有數字時不顯示計算結果', await page.locator('#edCalc').isHidden());
    await page.fill('#edAmt', '85*2'); check('輸入 85*2 即時顯示 170', (await page.textContent('#edCalc')).includes('170')); await shot('calc');
    await page.click('#edSave'); await closed(); check('儲存算式結果 170', amtOf() === -170, amtOf());
    await page.click('#recent li.tx[data-id="T4"] .t'); await page.waitForSelector('#editDlg[open]'); await page.fill('#edAmt', ''); await page.click('#edAmt');
    await page.keyboard.type('120'); await page.click('#edOps button[data-op="÷"]'); await page.keyboard.type('4'); await page.click('#edOps button[data-op="+"]');
    const np = patches.length; await page.click('#edSave'); await page.waitForTimeout(150);
    check('算式不完整時不儲存', patches.length === np && await page.locator('#editDlg[open]').count() === 1 && (await page.textContent('#edCalc')).includes('還沒完成'));
    await page.keyboard.type('5'); await page.click('#edOps button[data-op="="]'); check('按鍵輸入 120÷4+5，按＝變成 35', (await page.inputValue('#edAmt')) === '35');
    await page.click('#edSave'); await closed(); check('儲存 35', amtOf() === -35, amtOf());
    const n1 = inserts.length; await page.fill('#nlInput', '便當 85*2 停車 40'); await page.waitForSelector('#nlPreview .pv'); await shot('calcnl');
    check('一句話預覽顯示算式與結果', (await page.textContent('#nlPreview')).includes('85*2') && (await page.textContent('#nlPreview')).includes('170'));
    await page.click('#nlSave'); await page.waitForFunction(() => !document.getElementById('nlInput').value);
    check('一句話存 -170、-40，備註不含算式', inserts.length === n1 + 2 && inserts[n1].amount === -170 && inserts[n1].note === '便當' && inserts[n1 + 1].amount === -40, inserts.slice(n1));
    // 8. 版本一致、有新版時頂端提示
    const R = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
    const ver = JSON.parse(R('version.json')).version, num = ver.slice(1);
    const vs = { 'version.json': ver, 'app.js APP_VERSION': (R('app.js').match(/APP_VERSION = '(v\d+)'/) || [])[1], 'sw.js': 'v' + (R('sw.js').match(/fin-shell-v(\d+)/) || [])[1] };
    const qs = [...R('index.html').matchAll(/\?v=(\d+)/g), ...R('app.js').matchAll(/\?v=(\d+)/g), ...R('sw.js').matchAll(/\?v=(\d+)/g)].map(m => m[1]);
    check('版本一致（version.json／APP_VERSION／sw.js／所有 ?v=）', Object.values(vs).every(v => v === ver) && qs.length >= 8 && qs.every(q => q === num), { vs, qs });
    await page.click('nav button[data-tab="tabBook"]');
    check('「我的」分頁顯示版本號與遮罩後的帳號', (await page.textContent('#appVer')) === ver && (await page.textContent('#who')) === '0912•••678', [await page.textContent('#appVer'), await page.textContent('#who')]);
    check('同版本時不顯示更新提示', await page.locator('#updBar').isHidden());
    await page.route('**/version.json*', r => r.fulfill({ contentType: 'application/json', body: '{"version":"v999"}' }));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForSelector('#updBar:not(.hidden)', { timeout: 5000 }).catch(() => {});
    check('伺服器有新版時頂端出現「立即更新」', await page.locator('#updBar').isVisible());
    check('頁面沒有 JS 錯誤', errors.length === 0, errors);
  } catch (e) {
    failed++;
    console.log('FAIL 中斷：' + String(e.message || e).split('\n')[0] + '｜訊息：' + (await page.textContent('#msg').catch(() => '')) + '｜錯誤：' + errors.join(' | '));
    await page.screenshot({ path: path.join(__dirname, 'e2e', 'out', 'ui-mock-中斷.png') }).catch(() => {});
  } finally { await browser.close(); srv.close(); console.log(`\n${passed} pass / ${failed} fail`); process.exitCode = failed ? 1 : 0; }
})();
