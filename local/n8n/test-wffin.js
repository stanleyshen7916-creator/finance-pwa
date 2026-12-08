'use strict';
// WF-FIN-1 測試：node local/n8n/test-wffin.js。不連網：測純函式，並用模擬的 $()／$input 執行每個 Code 節點。
const assert = require('assert');
const L = require('./fin-card-logic.js');
const wf = require('./WF-FIN-1.json');
let ok = 0, bad = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log('PASS ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '：' + e.message); } };
const node = (name) => wf.nodes.find(n => n.name === name);
// 以 n8n Code 節點的方式執行（runOnceForAllItems）
async function runCode(name, { input = [], refs = {}, binary } = {}) {
  const js = node(name).parameters.jsCode;
  const $ = (n) => { const items = refs[n] || []; return { first: () => items[0], all: () => items }; };
  const $input = { all: () => input, first: () => input[0] };
  const ctx = { helpers: { getBinaryDataBuffer: async () => binary } };
  return new Function('$', '$input', `return (async function(){${js}\n}).call(this);`).call(ctx, $, $input);
}
const J = (o) => ({ json: o });
(async () => {
  await t('L01 金額：1,234／-200／(200)／NT$ 99 元', () => assert.deepStrictEqual([L.toAmount('1,234'), L.toAmount('-200'), L.toAmount('(200)'), L.toAmount('NT$ 99 元')], [1234, -200, -200, 99]));
  await t('L02 日期：補年份、跨年、民國、無效', () => assert.deepStrictEqual([L.toDate('11/03', 2026, 11), L.toDate('12/28', 2027, 1), L.toDate('115/11/03', 2026, 11), L.toDate('2026-02-30', 2026, 2)], ['2026-11-03', '2026-12-28', '2026-11-03', null]));
  await t('L03 遮卡號', () => assert.ok(L.mask('中油 4311-2222-3333-4444').includes('****') && !/\d{8}/.test(L.mask('中油 4311-2222-3333-4444').replace(/\D/g, ''))));
  await t('L04 整理：去掉合計行、分類不在清單改 null', () => {
    const r = L.normalize({ bank: '測試銀行', statement_month: '2026-11', lines: [
      { date: '11/03', merchant: '測試商店A', amount: '1,200', category: '餐飲', confidence: 0.9 },
      { date: '11/05', merchant: '本期應繳總額', amount: 5000 },
      { date: '11/06', merchant: '測試商店B', amount: 300, category: '不存在', confidence: 0.8 }] }, { categories: ['餐飲'] });
    assert.strictEqual(r.lines.length, 2); assert.strictEqual(r.skipped, 1); assert.strictEqual(r.lines[1].category, null); assert.strictEqual(r.lines[1].confidence, 0);
  });
  await t('L05 挑下一張：Ollama 未就緒不挑', () => assert.ok(L.pickNext([{ id: 'a', status: 'pending' }], false).skip));
  await t('L06 挑下一張：有辨識中就不挑（同時只一張）', () => assert.ok(L.pickNext([{ id: 'a', status: 'processing' }, { id: 'b', status: 'pending' }], true).skip));
  await t('L07 挑下一張：挑最早的待辨識；空清單（{}）不挑', () => { assert.strictEqual(L.pickNext([{ id: 'a', status: 'pending' }, { id: 'b', status: 'pending' }], true).next.id, 'a'); assert.ok(L.pickNext([{}], true).skip); });
  await t('L08 模型輸出不是 JSON／沒有明細 → error', () => { assert.ok(L.parseOllama({ message: { content: 'abc' } }, []).error); assert.ok(L.parseOllama({ message: { content: '{"lines":[]}' } }, []).error); });

  const health = J({ models: [{ name: 'qwen2.5vl:7b' }, { name: 'qwen3:8b' }] });
  await t('N01 挑下一張：有待辨識且模型在 → 輸出一筆', async () => {
    const r = await runCode('挑下一張', { input: [J({ id: 'u1', status: 'pending', ledger_id: 'L', holder: '我', storage_path: 'L/a.jpg' })], refs: { '檢查 Ollama': [health] } });
    assert.strictEqual(r.length, 1); assert.strictEqual(r[0].json.id, 'u1');
  });
  await t('N02 挑下一張：Ollama 連不上（error）→ 不輸出', async () => {
    const r = await runCode('挑下一張', { input: [J({ id: 'u1', status: 'pending' })], refs: { '檢查 Ollama': [J({ error: { message: 'ECONNREFUSED' } })] } });
    assert.strictEqual(r.length, 0);
  });
  await t('N03 挑下一張：模型沒裝 → 不輸出', async () => {
    const r = await runCode('挑下一張', { input: [J({ id: 'u1', status: 'pending' })], refs: { '檢查 Ollama': [J({ models: [{ name: 'qwen3:8b' }] })] } });
    assert.strictEqual(r.length, 0);
  });
  await t('N04 已取得這張？：PATCH 回空（被搶走）→ 停', async () => { assert.strictEqual((await runCode('已取得這張？', { input: [J({})] })).length, 0); });
  await t('N05 分類清單：收成一筆', async () => {
    const r = await runCode('分類清單', { input: [J({ name: '餐飲' }), J({ name: '交通' })] });
    assert.deepStrictEqual(r, [J({ categories: ['餐飲', '交通'] })]);
  });
  const claimed = [J({ id: 'u1', holder: 'Stanley', storage_path: 'L/a.jpg', kind: 'card' })];
  const claimedInv = [J({ id: 'u2', holder: 'Stanley', storage_path: 'L/b.jpg', kind: 'invoice' })];
  await t('N06 組辨識請求：圖片轉 base64、帶分類與模型（信用卡帳單提示）', async () => {
    const r = await runCode('組辨識請求', { refs: { '分類清單': [J({ categories: ['餐飲'] })], '已取得這張？': claimed }, binary: Buffer.from('img') });
    const b = r[0].json.body; assert.strictEqual(b.model, 'qwen2.5vl:7b'); assert.strictEqual(b.messages[0].images[0], Buffer.from('img').toString('base64')); assert.ok(b.messages[0].content.includes('餐飲') && b.messages[0].content.includes('信用卡帳單辨識器'));
  });
  await t('N06b 組辨識請求：發票照片用發票提示（民國年換算、發票號碼規則）', async () => {
    const r = await runCode('組辨識請求', { refs: { '分類清單': [J({ categories: ['餐飲'] })], '已取得這張？': claimedInv }, binary: Buffer.from('img') });
    const c = r[0].json.body.messages[0].content; assert.ok(c.includes('發票辨識器') && c.includes('民國年加 1911') && c.includes('餐飲') && !c.includes('信用卡帳單辨識器'));
  });
  await t('N06c 提示詞不再有可被當成真值的「銀行名稱」範例', () => assert.ok(!/"bank":"銀行名稱"/.test(L.buildPrompt(['餐飲'], 'card'))));
  await t('N09 整理明細：發票 → import_invoice_photo、民國年轉西元、號碼正規化', async () => {
    const content = JSON.stringify({ invoices: [{ no: 'ab-12345678', date: '115/11/27', seller: '測試小吃', seller_tax_id: '12345678', total: '680', category: '餐飲', confidence: 0.9,
      items: [{ name: '烤鵝全餐', qty: 1, price: 650, amount: 650 }, { name: '餅', qty: 1, price: 30, amount: 30 }] }] });
    const r = await runCode('整理明細', { input: [J({ message: { content } })], refs: { '已取得這張？': claimedInv, '分類清單': [J({ categories: ['餐飲'] })] } });
    const j = r[0].json; assert.strictEqual(j.ok, true); assert.strictEqual(j.rpc, 'import_invoice_photo'); assert.strictEqual(j.body.p_upload, 'u2');
    const inv = j.body.p_invoices[0]; assert.strictEqual(inv.no, 'AB12345678'); assert.strictEqual(inv.date, '2026-11-27'); assert.strictEqual(inv.total, 680); assert.strictEqual(inv.items.length, 2); assert.strictEqual(inv.seller_tax_id, '12345678');
  });
  await t('N09b 發票品項分類：有把握的帶分類、分不出的標 unsure、折扣行與單品項不標', async () => {
    const r = L.normalizeInvoices({ invoices: [
      { date: '2026-12-01', total: 250, items: [{ name: '便當', amount: 200, category: '餐飲', confidence: 0.9 }, { name: '怪東西', amount: 60, category: '餐飲', confidence: 0.3 }, { name: '折扣', amount: -10 }] },
      { date: '2026-12-01', total: 50, items: [{ name: '單一品項', amount: 50 }] }] }, { categories: ['餐飲'] });
    const [a, b, c] = r.invoices[0].items;
    assert.strictEqual(a.category, '餐飲'); assert.ok(!a.unsure); assert.strictEqual(b.category, null); assert.strictEqual(b.unsure, true); assert.ok(!c.unsure && !r.invoices[1].items[0].unsure);
  });
  await t('N10 整理明細：發票沒辨識出任何一張 → ok=false 與重拍建議', async () => {
    const r = await runCode('整理明細', { input: [J({ message: { content: '{"invoices":[{"date":"不是日期","total":0}]}' } })], refs: { '已取得這張？': claimedInv, '分類清單': [J({ categories: [] })] } });
    assert.strictEqual(r[0].json.ok, false); assert.ok(r[0].json.error.includes('沒有辨識出任何發票'));
  });
  await t('L09 發票整理：無效日期或 0 元略過、金額缺時用品項加總、號碼格式不對改 null', () => {
    const r = L.normalizeInvoices({ invoices: [{ no: '12345', date: '2026-11-01', total: 0, items: [{ name: 'a', amount: 40 }, { name: 'b', amount: 60 }] }, { date: 'x', total: 10 }, { date: '2026-11-02', total: 0 }] }, { categories: [] });
    assert.strictEqual(r.invoices.length, 1); assert.strictEqual(r.invoices[0].total, 100); assert.strictEqual(r.invoices[0].no, null); assert.strictEqual(r.skipped, 2);
  });
  await t('L09b 發票整理：模型外層沒包 invoices（單張物件、陣列）也能收', () => {
    const one = { no: 'AB-12345678', date: '2026-11-27', seller: '測試便當店', total: 710, items: [{ name: '排骨便當', qty: 1, price: 110, amount: 110 }] };
    assert.strictEqual(L.normalizeInvoices(one, { categories: [] }).invoices.length, 1);
    assert.strictEqual(L.normalizeInvoices([one, one], { categories: [] }).invoices.length, 2);
    assert.strictEqual(L.normalizeInvoices({ invoices: [one] }, { categories: [] }).invoices[0].no, 'AB12345678');
    assert.strictEqual(L.normalizeInvoices({}, { categories: [] }).invoices.length, 0);
  });
  await t('L10 銀行是範例文字（銀行名稱／null）→ 當作沒有', () => {
    assert.strictEqual(L.normalize({ bank: '銀行名稱', lines: [{ date: '2026-11-03', merchant: 'x', amount: 10 }] }).bank, '');
    assert.strictEqual(L.normalize({ bank: 'null', lines: [] }).bank, ''); assert.strictEqual(L.normalize({ bank: '測試銀行', lines: [] }).bank, '測試銀行');
  });
  await t('W05 匯入明細依種類呼叫不同的 RPC（網址由 $json.rpc 決定）', () => assert.ok(node('匯入明細').parameters.url.includes("$json.rpc")));
  await t('W06 讀待辨識清單有取 kind 欄位', () => assert.ok(node('讀待辨識清單').parameters.url.includes('kind')));
  await t('N07 整理明細：正常 → ok 與 RPC 參數', async () => {
    const content = JSON.stringify({ bank: '測試銀行', statement_month: '2026-11', lines: [{ date: '11/03', merchant: '測試商店A', amount: 1200, category: '餐飲', confidence: 0.9 }] });
    const r = await runCode('整理明細', { input: [J({ message: { content } })], refs: { '已取得這張？': claimed, '分類清單': [J({ categories: ['餐飲'] })] } });
    assert.strictEqual(r[0].json.ok, true); assert.strictEqual(r[0].json.body.p_upload, 'u1'); assert.strictEqual(r[0].json.body.p_lines.length, 1); assert.strictEqual(r[0].json.body.p_title, '測試銀行 信用卡帳單'); assert.strictEqual(r[0].json.body.p_bank, '測試銀行');
  });
  await t('N08 整理明細：沒有明細 → ok=false 與原因', async () => {
    const r = await runCode('整理明細', { input: [J({ message: { content: '{"lines":[]}' } })], refs: { '已取得這張？': claimed, '分類清單': [J({ categories: [] })] } });
    assert.strictEqual(r[0].json.ok, false); assert.ok(r[0].json.error.includes('沒有辨識出'));
  });
  await t('W01 失敗路徑都接到「標記失敗」（下載、辨識、無明細、匯入）', () => {
    for (const n of ['下載圖片', 'Ollama 視覺辨識', '有明細？', '匯入明細']) assert.strictEqual(wf.connections[n].main[1][0].node, '標記失敗', n);
  });
  await t('W02 只用 Supabase 憑證，不含金鑰字串', () => {
    const s = JSON.stringify(wf); assert.ok(!/sb_secret_|service_role|eyJhbGci/.test(s));
    for (const n of wf.nodes.filter(n => String(n.parameters.url || '').includes('supabase.co'))) assert.strictEqual(n.parameters.nodeCredentialType, 'supabaseApi', n.name);
  });
  await t('W03 成功的執行不存資料（帳單內容不留在 n8n）', () => assert.strictEqual(wf.settings.saveDataSuccessExecution, 'none'));
  await t('W04 標記失敗的運算式可執行，原因加中文前綴', () => {
    const e = node('標記失敗').parameters.jsonBody.replace(/^={{/, '').replace(/}}$/, '');
    const f = new Function('$prevNode', '$json', 'return ' + e);
    assert.strictEqual(JSON.parse(f({ name: '下載圖片' }, { error: { message: 'x' } })).error, '下載圖片失敗（圖片不存在或已刪除）：x');
    assert.strictEqual(JSON.parse(f({ name: '有明細？' }, { error: '沒有辨識出任何消費明細' })).error, '沒有辨識出任何消費明細');
    assert.strictEqual(JSON.parse(f({ name: '匯入明細' }, { error: { message: 'y'.repeat(300) } })).error.length, 200);
  });
  await t('L10 民國 7 碼日期 1151107＝2026-11-07、8 碼 20261107', () => assert.deepStrictEqual([L.toDate('1151107', 2026, 11), L.toDate('20261107', 2026, 11), L.toDate('1150101', 2026, 1)], ['2026-11-07', '2026-11-07', '2026-01-01']));
  await t('L11 年份校正：2022／2023／未來年份改成最近不在未來的年份，正常日期不動', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    assert.deepStrictEqual([L.fixYear('2023-11-07', now), L.fixYear('2022-11-07', now), L.fixYear('2027-11-07', now), L.fixYear('2026-11-07', now), L.fixYear('2025-12-10', now), L.fixYear('2023-12-05', now)],
      ['2026-11-07', '2026-11-07', '2026-11-07', '2026-11-07', '2025-12-10', '2025-12-05']);
  });
  await t('L12 上期繳款行（卡片名稱）忽略；一般商店保留；年份被校正並計數', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const r = L.normalize({ statement_month: '2023-11', statement_total: '1,160', lines: [
      { date: '1151107', merchant: '新光三越悠遊御璽卡', amount: -42208 },
      { date: '2023-11-23', merchant: 'DOLLARS美式牛排館', amount: 1160, category: '餐飲', confidence: 0.9 },
    ] }, { now, categories: ['餐飲'] });
    assert.strictEqual(r.lines.length, 1); assert.strictEqual(r.payments, 1); assert.strictEqual(r.yearFixed, 1);
    assert.strictEqual(r.lines[0].date, '2026-11-23'); assert.strictEqual(r.stmtTotal, 1160);
    assert.ok(/年份已校正 1 筆/.test(L.reconcileNote(r, { now })) && /已忽略上期繳款 1 行/.test(L.reconcileNote(r, { now })) && /與帳單合計相符/.test(L.reconcileNote(r, { now })));
  });
  await t('L13 國外交易服務費改用 1.5% 計算（-6604.00→99、-380.00→6、270.00→4），負數金額也修正', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const r = L.normalize({ statement_month: '2026-11', lines: [
      { date: '1151111', merchant: '國外交易服務費 -6604.00', amount: -6604 },
      { date: '1151115', merchant: '國外交易服務費 -380.00', amount: 380 },
      { date: '1151104', merchant: '國外交易服務費-270.00', amount: 4 },
      { date: '1151111', merchant: 'ANTHROPIC* CLAUDE', amount: 6604 },
    ] }, { now });
    assert.deepStrictEqual(r.lines.map(l => l.amount), [99, 6, 4, 6604]);
    assert.strictEqual(r.feeFixed, 2);
    assert.ok(/國外交易服務費 2 筆改用 1.5% 計算/.test(L.reconcileNote(r, { now })));
  });
  console.log(`${ok} pass / ${bad} fail`); process.exitCode = bad ? 1 : 0;
})();
