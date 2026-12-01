// 本機畫面測試（不連正式資料庫）：用 Playwright 攔截所有 Supabase 請求、回傳假資料，驗證「修改帳目」。
// 用法：node dev/ui-mock-test.js   （需要 Playwright；可設 PLAYWRIGHT_PATH）。會自己開一個本機靜態伺服器。
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const pw = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const ENGINE = process.env.UI_ENGINE || 'chromium';   // UI_ENGINE=webkit 用 iPhone 模擬（點擊改成觸控 tap）
const MOBILE = ENGINE === 'webkit' || process.env.UI_MOBILE === '1';
const ROOT = path.join(__dirname, '..');
const cfg = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8');
const SUPA = cfg.match(/https:\/\/([a-z0-9]+)\.supabase\.co/);
const REF = SUPA[1];
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const LEDGER = 'L1', CAT_FOOD = 'C1', CAT_SHOP = 'C2', CAT_SALARY = 'C3';
const month = new Date(); const ym = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
let tx = [
  { id: 'T1', amount: -120, occurred_on: `${ym}-01`, note: '午餐', merchant: null, source: 'manual', category_id: CAT_FOOD, needs_review: false, bank: null },
  { id: 'T2', amount: -850, occurred_on: `${ym}-01`, note: '測試商店X', merchant: '測試商店X', source: 'card', category_id: null, needs_review: true, bank: '測試銀行' },
];
const patches = [], rules = [];
let passed = 0, failed = 0;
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
    if (p === '/rest/v1/categories') return json([{ id: CAT_FOOD, name: '餐飲', kind: 'expense', icon: '🍜', sort: 1 }, { id: CAT_SHOP, name: '購物', kind: 'expense', icon: '🛍️', sort: 3 }, { id: CAT_SALARY, name: '薪資', kind: 'income', icon: '💰', sort: 1 }]);
    if (p === '/rest/v1/keyword_rules') { if (m === 'POST') { rules.push(JSON.parse(req.postData())); return json([]); } return json([]); }
    if (p === '/rest/v1/rpc/monthly_summary') return json([]);
    if (p === '/rest/v1/rpc/monthly_trend') return json([]);
    if (p === '/rest/v1/transactions') {
      const id = (u.searchParams.get('id') || '').replace('eq.', '');
      if (m === 'PATCH') { const b = JSON.parse(req.postData()); patches.push({ id, ...b }); tx = tx.map(t => t.id === id ? { ...t, ...b } : t); return json([]); }
      if (m === 'DELETE') { tx = tx.filter(t => t.id !== id); return json([]); }
      const from = (u.searchParams.getAll('occurred_on').find(x => x.startsWith('gte.')) || 'gte.0000').slice(4);
      const to = (u.searchParams.getAll('occurred_on').find(x => x.startsWith('lt.')) || 'lt.9999').slice(3);
      return json(tx.filter(t => t.occurred_on >= from && t.occurred_on < to));
    }
    if (p.startsWith('/rest/v1/')) return json([]);
    return json({});
  });
  const page = await ctx.newPage(); const errors = [];
  if (MOBILE) { const click = page.click.bind(page); page.click = (sel, o) => page.tap(sel, o).catch(() => click(sel, o)); }   // 手機：用觸控 tap
  if (process.env.DEBUG_UI) { page.on("console", m => console.log("[console]", m.type(), m.text().slice(0, 200))); page.on("request", r => { if (!r.url().startsWith(base)) console.log("[req]", r.method(), r.url().slice(0, 120)); }); }
  page.on('pageerror', e => errors.push(String(e))); page.on('dialog', d => d.accept());
  try {
    await page.goto(base);
    await page.waitForSelector('#recent li.tx', { timeout: 20000 });
    check('明細列出 2 筆', (await page.locator('#recent li.tx').count()) === 2);
    // 1. 點手動記的一筆 → 視窗帶入原本的值 → 改金額、說明、日期（移到上個月）
    await page.click('#recent li.tx[data-id="T1"] .t');
    await page.waitForSelector('#editDlg[open]');
    check('視窗帶入金額 120', (await page.inputValue('#edAmt')) === '120', await page.inputValue('#edAmt'));
    check('視窗帶入說明「午餐」', (await page.inputValue('#edText')) === '午餐');
    check('視窗帶入分類「餐飲」', (await page.inputValue('#edCat')) === CAT_FOOD);
    check('視窗預設是支出', await page.locator('#edExp.on').count() === 1);
    await page.fill('#edAmt', '135'); await page.fill('#edText', '午餐便當');
    await page.click('#edSave');
    await page.waitForSelector('#editDlg:not([open])', { state: 'attached' });
    const p1 = patches.find(x => x.id === 'T1');
    check('存檔送出 amount=-135、note=午餐便當、needs_review=false', p1 && p1.amount === -135 && p1.note === '午餐便當' && p1.needs_review === false && !('merchant' in p1), p1);
    check('手動帳目改分類不會建立關鍵字規則', rules.length === 0, rules);
    await page.waitForFunction(() => document.getElementById('recent').textContent.includes('午餐便當'));
    check('列表更新為新說明與金額', (await page.locator('#recent li.tx[data-id="T1"]').textContent()).includes('135'));
    // 2. 點信用卡那筆（待確認）→ 選分類「購物」→ 存檔：解除待確認、改的是商店名稱、記住關鍵字
    await page.click('#recent li.tx[data-id="T2"] .t');
    await page.waitForSelector('#editDlg[open]');
    check('信用卡帳目顯示來源與銀行', (await page.textContent('#edSrc')).includes('測試銀行'));
    await page.selectOption('#edCat', CAT_SHOP);
    await page.click('#edSave');
    await page.waitForSelector('#editDlg:not([open])', { state: 'attached' });
    const p2 = patches.find(x => x.id === 'T2');
    check('信用卡帳目：category=購物、needs_review=false、改 merchant 不改 note', p2 && p2.category_id === CAT_SHOP && p2.needs_review === false && p2.merchant === '測試商店X' && !('note' in p2), p2);
    check('信用卡帳目改分類 → 記住關鍵字「測試商店X」＝購物', rules.length === 1 && rules[0].keyword === '測試商店X' && rules[0].category_id === CAT_SHOP, rules);
    await page.waitForFunction(() => !document.querySelector('#recent li.tx[data-id="T2"] .warn'));
    check('「待確認」標籤消失', (await page.locator('#recent li.tx[data-id="T2"] .warn').count()) === 0);
    // 3. 改成收入：分類清單換成收入分類
    await page.click('#recent li.tx[data-id="T1"] .t'); await page.waitForSelector('#editDlg[open]');
    await page.click('#edInc');
    check('切到收入後分類只剩收入分類', await page.evaluate(() => [...document.querySelectorAll('#edCat option')].map(o => o.textContent).join('|')) === '❔ 未分類|💰 薪資');
    // 4. 金額 0 不能存
    await page.fill('#edAmt', '0'); await page.click('#edSave');
    check('金額 0 不送出、視窗不關', (await page.locator('#editDlg[open]').count()) === 1 && patches.filter(x => x.id === 'T1').length === 1);
    // 5. 視窗裡刪除
    await page.click('#edDel'); await page.waitForSelector('#editDlg:not([open])', { state: 'attached' });
    await page.waitForFunction(() => !document.querySelector('#recent li.tx[data-id="T1"]'));
    check('視窗裡刪除後列表少一筆', (await page.locator('#recent li.tx').count()) === 1);
    // 6. 列表的 ✕ 仍是刪除、不會打開視窗
    await page.click('#recent li.tx[data-id="T2"] button[data-del]');
    await page.waitForFunction(() => !document.querySelector('#recent li.tx[data-id="T2"]'));
    check('點 ✕ 直接刪除、不開視窗', (await page.locator('#editDlg[open]').count()) === 0);
    // 7. 版本一致、有新版時頂端提示
    const R = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
    const ver = JSON.parse(R('version.json')).version, num = ver.slice(1);
    const vs = { 'version.json': ver, 'app.js APP_VERSION': (R('app.js').match(/APP_VERSION = '(v\d+)'/) || [])[1], 'sw.js': 'v' + (R('sw.js').match(/fin-shell-v(\d+)/) || [])[1] };
    const qs = [...R('index.html').matchAll(/\?v=(\d+)/g), ...R('app.js').matchAll(/\?v=(\d+)/g), ...R('sw.js').matchAll(/\?v=(\d+)/g)].map(m => m[1]);
    check('版本一致（version.json／APP_VERSION／sw.js／所有 ?v=）', Object.values(vs).every(v => v === ver) && qs.length >= 8 && qs.every(q => q === num), { vs, qs });
    await page.click('nav button[data-tab="tabBook"]');
    check('「我的」分頁顯示版本號', (await page.textContent('#appVer')) === ver, await page.textContent('#appVer'));
    check('同版本時不顯示更新提示', await page.locator('#updBar').isHidden());
    await page.route('**/version.json*', r => r.fulfill({ contentType: 'application/json', body: '{"version":"v999"}' }));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForSelector('#updBar:not(.hidden)', { timeout: 5000 }).catch(() => {});
    check('伺服器有新版時頂端出現「立即更新」', await page.locator('#updBar').isVisible());
    check('頁面沒有 JS 錯誤', errors.length === 0, errors);
  } catch (e) { failed++; console.log('FAIL 中斷：' + String(e.message || e).split('\n')[0] + '｜訊息：' + (await page.textContent('#msg').catch(() => '')) + '｜錯誤：' + errors.join(' | ')); await page.screenshot({ path: path.join(__dirname, 'e2e', 'out', 'ui-mock-中斷.png') }).catch(() => {}); }
  finally { await browser.close(); srv.close(); console.log(`\n${passed} pass / ${failed} fail`); process.exitCode = failed ? 1 : 0; }
})();
