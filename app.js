import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { parseInvoiceCsv } from './invoice-import.js?v=29';
import { parse as parseSentence, calc, hasOp } from './nl-parse.js?v=29';

// v3 操作改版（2026-12-01，Stanley 要求「操作要直覺」）：
// 首頁以「本月支出」為主、待確認集中處理、記一筆與修改共用同一個底部視窗（分類用圖示格、日期有今天／昨天），
// 帳目列以「買了什麼」為標題、點一下就能改，明細依日期分組並可搜尋／篩選，分析頁加上與上月比較。
const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.APP_CONFIG;
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { db: { schema: 'ledger' } });
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 個人使用（2026-12-01）：只有 Stanley 一本帳，沒有家人共享、邀請、成員或持卡人（013_personal_only.sql 也在資料庫端封鎖）。
// 上傳紀錄的 holder 欄位固定送同一個值：信用卡明細的去重鍵用到它，改了會讓同一筆重複匯入。
const UPLOAD_HOLDER = 'Stanley';
const COLORS = ['#6366f1', '#f43f5e', '#f59e0b', '#10b981', '#06b6d4', '#a855f7', '#ec4899', '#84cc16', '#64748b', '#0ea5e9', '#f97316', '#14b8a6'];
const TX_COLS = 'id,amount,occurred_on,note,merchant,source,category_id,needs_review,bank,project_id';
let me = null, current = null, parsed = null, cats = [], rules = [], nlItems = [];
// 專案（024）：分類以外的標籤，例「台東之旅」。curProj＝首頁選的「目前專案」，新記的帳目自動帶入；存在這支手機，直到改掉或專案結束。
let projects = [], curProj = null, edProj = null, openProj = null;
const projOf = t => projects.find(p => p.id === t.project_id);
const projName = p => `${p.icon || '📁'} ${p.name}`;
let month = new Date(); month.setDate(1);
let monthSum = [], monthTx = [], reviewTx = [], listFilter = 'all', monthSplits = [], bankGroups = [], dupPairs = [];
// 常見發卡銀行（銀行辨識不出來時讓使用者點選；也可以自己輸入）
const BANKS = ['國泰世華', '中國信託', '玉山', '台新', '富邦', '聯邦', '永豐', '臺灣銀行'];
const SRC = { card: '💳 信用卡', csv: '🧾 發票', ocr: '🧾 發票（照片）', manual: '✍️ 手動' };
const txIndex = new Map();   // 畫面上出現過的帳目（本月＋待確認），點一下時用 id 找回來

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const money = n => Number(n).toLocaleString('zh-TW');
const WD = '日一二三四五六';
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
// 分類規則的關鍵字：從商店名稱去掉結尾的城市／分店代號（TAIPEI、A3579、PX PAY TAI…），讓同一家店在不同地點也能比對到；最多 20 字（資料庫限制）
const ruleKeyword = m => {
  const raw = String(m || '').replace(/\s+/g, ' ').trim(); let s = raw;
  s = s.replace(/\s*\(?[A-Za-z]\d{3,}\b.*$/, '');
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(/[\s\-*]+[A-Za-z]{1,12}$/, ''); }
  s = s.replace(/[\s\-*(（]+$/, '').slice(0, 20).trim();
  return s.length >= 2 ? s : raw.slice(0, 20);
};
const md = s => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
const relDate = s => { const t = ymd(new Date()); return s === t ? '今天' : s === addDays(t, -1) ? '昨天' : md(s); };
const dayLabel = s => `${relDate(s) === md(s) ? md(s) : relDate(s) + ' ' + md(s)}（週${WD[new Date(s + 'T00:00:00').getDay()]}）`;
const catOf = t => cats.find(c => c.id === t.category_id);

// 手機號碼＋密碼登入，不發簡訊、不寄信。號碼在後台存成 <號碼>@family.example.com（既有帳號用這個網域，不能改）；
// 含 @ 的輸入照舊當 Email（測試帳號）。
const PHONE_DOMAIN = '@family.example.com';
function toLogin(v) {
  v = String(v || '').trim(); if (v.includes('@')) return v.toLowerCase();
  let d = v.replace(/\D/g, ''); if (d.startsWith('8869')) d = '0' + d.slice(3);
  return /^09\d{8}$/.test(d) ? d + PHONE_DOMAIN : '';
}
const shown = e => String(e || '').replace(PHONE_DOMAIN, '');
const maskPhone = s => s.replace(/^(\d{4})\d{3}(\d{3})$/, '$1•••$2');

function toast(t) { const m = $('msg'); m.textContent = t; m.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => m.style.display = 'none', 2600); }
function show(id, on) { $(id).classList.toggle('hidden', !on); }
async function run(p) { const { data, error } = await p; if (error) { toast(error.message); throw error; } return data; }

// ===== 分頁 =====
function showTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.add('hidden'));
  show(name, true);
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  show('fab', name === 'tabList');
  if (name === 'tabChart') loadCharts(); if (name === 'tabImport') loadImports();
  window.scrollTo(0, 0);
}
$('tabs').onclick = e => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); };

async function render() {
  const { data: { session } } = await sb.auth.getSession();
  me = session?.user ?? null;
  $('who').textContent = me ? maskPhone(shown(me.email)) : '';
  show('auth', !me); show('home', !!me); show('tabs', !!me);
  if (!me) { show('fab', false); return; }
  await loadLedger();
}

// ===== 帳本（只有一本）=====
async function loadLedger() {
  const ls = await run(sb.from('ledgers').select('id,name').order('created_at').limit(1));
  show('noLedger', !ls.length);
  if (!ls.length) { current = null; show('detail', false); return; }
  if (current?.id === ls[0].id) { current.name = ls[0].name; $('dName').textContent = current.name; return; }
  current = ls[0];
  $('dName').textContent = current.name;
  [cats, rules, projects] = await Promise.all([
    run(sb.from('categories').select('id,name,kind,icon,sort').eq('ledger_id', current.id).order('sort')),
    run(sb.from('keyword_rules').select('keyword,category_id').eq('ledger_id', current.id)),
    run(sb.from('projects').select('id,name,icon,closed').eq('ledger_id', current.id).order('created_at', { ascending: false })),
  ]);
  let saved = null; try { saved = localStorage.getItem('finProject'); } catch {}
  setCurProj(saved);
  clearNl();
  $('importInfo').textContent = ''; $('csvFile').value = ''; $('btnImport').disabled = true; parsed = null;
  show('detail', true);
  await loadMonth();
}
async function refreshCurrent() { if (me) { await loadLedger(); if (current) await loadMonth(); } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshCurrent().catch(() => {}); });

// ===== 登入 =====
$('btnLogin').onclick = async () => {
  const email = toLogin($('email').value); if (!email) return toast('請輸入 09 開頭的 10 碼手機號碼');
  await run(sb.auth.signInWithPassword({ email, password: $('pw').value })); render();
};
$('pw').onkeydown = e => { if (e.key === 'Enter') $('btnLogin').click(); };
$('btnLogout').onclick = async () => { if (!confirm('確定登出？')) return; await sb.auth.signOut(); current = null; show('detail', false); render(); };

// ===== 一句話記帳 =====
const catOpts = (k, sel) => `<option value="">❔ 未分類</option>` + cats.filter(c => c.kind === k)
  .map(c => `<option value="${c.id}"${c.id === sel ? ' selected' : ''}>${esc(c.icon || '')} ${esc(c.name)}</option>`).join('');
function setCurProj(id) {
  curProj = projects.some(p => p.id === id && !p.closed) ? id : null;
  try { if (curProj) localStorage.setItem('finProject', curProj); else localStorage.removeItem('finProject'); } catch {}
  $('nlProj').innerHTML = '<option value="">不分專案</option>' + projects.filter(p => !p.closed).map(p => `<option value="${p.id}"${p.id === curProj ? ' selected' : ''}>${esc(projName(p))}</option>`).join('') + '<option value="+">＋ 新增專案…</option>';
  $('nlProjRow').classList.toggle('on', !!curProj);
}
$('nlProj').onchange = async () => {
  if ($('nlProj').value !== '+') return setCurProj($('nlProj').value);
  setCurProj(curProj); showTab('tabBook'); $('npName').focus();
};
function clearNl() { $('nlInput').value = ''; nlItems = []; drawNl(); }
function drawNl() {
  $('nlPreview').innerHTML = nlItems.map((it, i) => `<div class="pv"><span class="tag" style="${it.kind === 'income' ? 'background:#d1fae5;color:#047857' : 'background:#ffe4e6;color:#be123c'}">${it.kind === 'income' ? '收入' : '支出'}</span>
    <div class="lb"><div>${esc(it.label)}</div><div class="muted">${relDate(it.date)}${it.calc ? `・${esc(it.calc)}` : ''}</div></div>
    <select data-i="${i}" aria-label="分類">${catOpts(it.kind, it.categoryId)}</select><span class="amt ${it.kind === 'income' ? 'pos' : 'neg'}">${money(it.amount)}</span></div>`).join('');
  show('nlSave', nlItems.length > 0); $('nlSave').textContent = nlItems.length > 1 ? `儲存 ${nlItems.length} 筆` : '儲存';
}
$('nlInput').oninput = () => {
  nlItems = parseSentence($('nlInput').value, { cats, rules }).map(it => ({ ...it, guessed: it.categoryId }));
  drawNl();
};
$('nlInput').onkeydown = e => { if (e.key === 'Enter' && nlItems.length) $('nlSave').click(); };
$('nlChips').onclick = e => { if (e.target.tagName !== 'BUTTON') return; $('nlInput').value = e.target.textContent; $('nlInput').focus(); $('nlInput').oninput(); };
$('nlPreview').onchange = e => { const i = e.target.dataset.i; if (i !== undefined) nlItems[i].categoryId = e.target.value || null; };
$('nlSave').onclick = async () => {
  if (!nlItems.length) return; $('nlSave').disabled = true;
  try {
    await run(sb.from('transactions').insert(nlItems.map(it => ({ ledger_id: current.id, amount: it.kind === 'expense' ? -it.amount : it.amount,
      occurred_on: it.date, category_id: it.categoryId, note: it.label, project_id: curProj }))));
    // 使用者改過分類的關鍵字：記住，下次直接用
    const learn = nlItems.filter(it => it.categoryId && it.categoryId !== it.guessed && it.keyword && it.keyword.length <= 20)
      .map(it => ({ ledger_id: current.id, keyword: it.keyword, category_id: it.categoryId, updated_at: new Date().toISOString() }));
    if (learn.length) { await run(sb.from('keyword_rules').upsert(learn, { onConflict: 'ledger_id,keyword' }));
      rules = rules.filter(r => !learn.find(x => x.keyword === r.keyword)).concat(learn.map(x => ({ keyword: x.keyword, category_id: x.category_id }))); }
    toast(nlItems.length > 1 ? `已儲存 ${nlItems.length} 筆 ✅` : '已儲存 ✅');
    const d = new Date(nlItems[0].date + 'T00:00:00'); month = new Date(d.getFullYear(), d.getMonth(), 1);
    clearNl(); $('nlInput').blur(); loadMonth();
  } finally { $('nlSave').disabled = false; }
};

// ===== 月份、首頁、明細 =====
const step = n => () => { month = new Date(month.getFullYear(), month.getMonth() + n, 1); loadMonth(); if (!$('tabChart').classList.contains('hidden')) loadCharts(); };
['m', 'c', 'l'].forEach(p => { $(p + 'Prev').onclick = step(-1); $(p + 'Next').onclick = step(1); });
async function loadMonth() {
  if (!current) return;
  const lbl = `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`; ['mLabel', 'cLabel', 'lLabel'].forEach(id => $(id).textContent = lbl);
  $('todayLbl').textContent = `${md(ymd(new Date()))}（週${WD[new Date().getDay()]}）`;
  const from = ymd(month), to = ymd(new Date(month.getFullYear(), month.getMonth() + 1, 1));
  const [sum, txs, rv, splits] = await Promise.all([
    run(sb.rpc('monthly_summary', { p_ledger: current.id, p_month: from })),
    run(sb.from('transactions').select(TX_COLS).eq('ledger_id', current.id).is('dup_of', null).gte('occurred_on', from).lt('occurred_on', to)
      .order('occurred_on', { ascending: false }).order('created_at', { ascending: false }).limit(1000)),
    sb.from('transactions').select('id', { count: 'exact', head: true }).eq('ledger_id', current.id).is('dup_of', null).eq('needs_review', true),
    run(sb.from('transaction_items').select('transaction_id,category_id,amount,transactions!inner(occurred_on)').eq('ledger_id', current.id)
      .not('category_id', 'is', null).gte('transactions.occurred_on', from).lt('transactions.occurred_on', to).limit(2000)),
  ]);
  monthSplits = splits || [];
  monthSum = sum; monthTx = txs; txs.forEach(t => txIndex.set(t.id, t));
  const exp = sum.filter(r => r.kind === 'expense').reduce((a, r) => a + Number(r.total), 0);
  const inc = sum.filter(r => r.kind === 'income').reduce((a, r) => a + Number(r.total), 0);
  $('sumExp').textContent = money(exp); $('sumInc').textContent = money(inc); $('sumNet').textContent = money(inc - exp);
  const n = rv?.count || 0; $('reviewN').textContent = n; show('reviewBar', n > 0);
  const rf = $('lFilt').querySelector('[data-f="review"]'); rf.textContent = n ? `待確認 ${n}` : '待確認';
  // 本月消費排行：支出金額最大的前 5 筆（金額相同時日期新的在前）
  $('top5').innerHTML = txs.filter(t => t.amount < 0).sort((a, b) => a.amount - b.amount || b.occurred_on.localeCompare(a.occurred_on)).slice(0, 5)
    .map((t, i) => txRow(t, true, i + 1)).join('') || '<li class="empty">本月還沒有支出</li>';
  $('recent').innerHTML = txs.slice(0, 5).map(t => txRow(t, true)).join('') || '<li class="empty">還沒有帳目，上面輸入第一筆吧 ✨</li>';
  drawCatMgr(); drawProjMgr();
  await loadTodos();
  if (listFilter === 'review') await loadReview(); else renderList();
}
// ===== 待處理：刷卡沒有銀行、疑似重複 =====
async function loadTodos() {
  const [noBank, banks, dups, merged] = await Promise.all([
    run(sb.from('transactions').select(TX_COLS + ',created_at').eq('ledger_id', current.id).eq('source', 'card').is('bank', null).is('dup_of', null).order('created_at', { ascending: false }).limit(500)),
    run(sb.from('transactions').select('bank').eq('ledger_id', current.id).not('bank', 'is', null).limit(500)),
    run(sb.rpc('dup_candidates', { p_ledger: current.id })),
    run(sb.from('transactions').select('id,amount,occurred_on,merchant,note,source').eq('ledger_id', current.id).not('dup_of', 'is', null).order('occurred_on', { ascending: false }).limit(50)),
  ]);
  const g = new Map();   // 同一次匯入的 created_at 相同＝同一批帳單
  for (const t of noBank || []) { if (!g.has(t.created_at)) g.set(t.created_at, []); g.get(t.created_at).push(t); }
  bankGroups = [...g.values()].map(rows => rows.sort((a, b) => a.occurred_on.localeCompare(b.occurred_on))); dupPairs = dups || [];
  (noBank || []).forEach(t => txIndex.set(t.id, t));   // 明細可以直接點開修改或刪除
  const used = [...new Set((banks || []).map(b => b.bank).filter(Boolean))];
  const names = [...used, ...BANKS.filter(n => !used.some(u => u.includes(n)))].slice(0, 10);
  show('bankCard', bankGroups.length > 0);
  $('bankList').innerHTML = bankGroups.map((rows, i) => { const ds = rows.map(r => r.occurred_on);
    const out = rows.filter(r => r.amount < 0).reduce((a, r) => a - r.amount, 0), back = rows.filter(r => r.amount > 0).reduce((a, r) => a + r.amount, 0);
    const sums = [out ? `支出 ${money(out)}` : '', back ? `退款／折抵 ${money(back)}` : ''].filter(Boolean).join('・');
    return `<li class="bankg" data-g="${i}"><div>${rows.length} 筆・${md(ds[0])}${ds[0] !== ds[ds.length - 1] ? '～' + md(ds[ds.length - 1]) : ''}・${sums}</div>
      <ul class="bankrows">${rows.map(r => txRow(r, true)).join('')}</ul>
      <div class="muted">點一筆可修改或刪除。選銀行會套用到上面這 ${rows.length} 筆：</div>
      <div class="chips">${names.map(n => `<button type="button" data-bank="${esc(n)}">${esc(n)}</button>`).join('')}</div>
      <div class="row" style="flex-wrap:nowrap"><input maxlength="20" placeholder="其他銀行名稱" aria-label="其他銀行名稱"><button type="button" data-apply>套用</button></div></li>`; }).join('');
  await drawDups();
  show('mergedCard', (merged || []).length > 0);
  $('mergedSum').textContent = `已合併的重複（${(merged || []).length} 筆不計入）›`;
  $('mergedList').innerHTML = (merged || []).map(t => `<li class="row" data-id="${t.id}" style="flex-wrap:nowrap"><span style="flex:1;min-width:0">${esc(t.merchant || t.note || '')} <span class="muted">${md(t.occurred_on)}・${money(Math.abs(t.amount))}</span></span><button type="button" class="link" data-undo>還原</button></li>`).join('');
  const todo = [bankGroups.length ? `${bankGroups.reduce((a, r) => a + r.length, 0)} 筆刷卡沒有銀行` : '', dupPairs.length ? `${dupPairs.length} 組疑似重複` : ''].filter(Boolean);
  $('todoText').textContent = todo.join('、'); show('todoBar', todo.length > 0);
}
// 兩筆各自一張明細卡：來源、名稱、金額、日期、分類、銀行或發票號碼、品項，才判斷得出是不是同一筆
async function drawDups() {
  const list = dupPairs.slice(0, 20);
  show('dupCard', list.length > 0);
  if (!list.length) { $('dupList').innerHTML = ''; return; }
  const ids = [...new Set(list.flatMap(p => [p.keep_id, p.drop_id]))];
  const rows = await run(sb.from('transactions').select('id,category_id,bank,external_ref,transaction_items(name,amount,line_no)').in('id', ids));
  const info = new Map((rows || []).map(r => [r.id, r]));
  const box = (tag, id, source, date, title, amount) => {
    const r = info.get(id) || {}, c = catOf(r), no = /^[A-Z]{2}\d{8}$/.test(r.external_ref || '') ? r.external_ref : '';
    const items = [...(r.transaction_items || [])].sort((x, y) => x.line_no - y.line_no);
    const facts = [`${md(date)}（週${WD[new Date(date + 'T00:00:00').getDay()]}）`, c ? `${c.icon || ''} ${c.name}` : '未分類', r.bank || '', no ? '發票號碼 ' + no : ''].filter(Boolean);
    return `<div class="rec"><div class="rh"><span class="tag">${SRC[source] || source}</span><span class="muted">${tag}</span><b class="neg">${money(amount)}</b></div>
      <div class="rt">${esc(title || '（沒有名稱）')}</div><div class="muted">${esc(facts.join('・'))}</div>
      ${items.length ? `<div class="muted ri">${items.slice(0, 5).map(i => `${esc(i.name)}　${money(i.amount)}`).join('<br>')}${items.length > 5 ? `<br>…另有 ${items.length - 5} 項` : ''}</div>` : ''}</div>`;
  };
  $('dupList').innerHTML = list.map((p, i) => `<li class="pair" data-i="${i}"><div class="muted">第 ${i + 1} 組</div>
    ${box('合併後保留', p.keep_id, p.keep_source, p.keep_date, p.keep_title, p.amount)}${box('合併後不計入', p.drop_id, p.drop_source, p.drop_date, p.drop_title, p.amount)}
    <div class="acts2"><button type="button" data-same>同一筆，只算一次</button><button type="button" class="ghost" data-diff>不是，兩筆都算</button></div></li>`).join('');
}
$('todoBar').onclick = () => showTab('tabImport');
$('bankList').onclick = async e => {
  if (e.target.closest('li.tx')) return onTx(e);
  const li = e.target.closest('li[data-g]'), chip = e.target.closest('button[data-bank]'); if (!li || !(chip || e.target.closest('[data-apply]'))) return;
  const bank = (chip ? chip.dataset.bank : li.querySelector('input').value).trim(); if (!bank) return toast('請輸入銀行名稱');
  await run(sb.from('transactions').update({ bank }).in('id', bankGroups[+li.dataset.g].map(r => r.id)));
  toast(`已標記為「${bank}」`); await afterChange();
};
$('dupList').onclick = async e => {
  const li = e.target.closest('li[data-i]'), same = e.target.closest('[data-same]'); if (!li || !(same || e.target.closest('[data-diff]'))) return;
  const p = dupPairs[+li.dataset.i]; li.querySelectorAll('button').forEach(b => b.disabled = true);
  if (same) await run(sb.rpc('merge_duplicate', { p_keep: p.keep_id, p_drop: p.drop_id }));
  else await run(sb.from('dup_dismissed').insert({ keep_id: p.keep_id, drop_id: p.drop_id, ledger_id: current.id }));
  toast(same ? '已合併，只計算一次' : '好，兩筆都保留'); await afterChange();
};
$('mergedList').onclick = async e => {
  const li = e.target.closest('li[data-id]'); if (!li || !e.target.closest('[data-undo]')) return;
  await run(sb.rpc('unmerge_duplicate', { p_drop: li.dataset.id })); toast('已還原'); await afterChange();
};
async function loadReview() {
  reviewTx = await run(sb.from('transactions').select(TX_COLS).eq('ledger_id', current.id).is('dup_of', null).eq('needs_review', true)
    .order('occurred_on', { ascending: false }).limit(300));
  reviewTx.forEach(t => txIndex.set(t.id, t));
  renderList();
}
function txRow(t, withDate = false, rank = 0, part = 0) {
  const partial = part && part !== -t.amount;   // 只算到部分品項時，顯示該部分的金額
  const c = catOf(t), title = t.merchant || t.note || c?.name || '未分類';
  const src = t.source === 'card' ? `💳 ${t.bank || '信用卡'}` : t.source === 'csv' ? '🧾 發票' : t.source === 'ocr' ? '🧾 發票（照片）' : '';
  const catName = c ? c.name : '未分類';
  const sub = [withDate ? relDate(t.occurred_on) : '', partial ? `部分品項（整張 ${money(-t.amount)}）` : catName === title ? '' : catName, projOf(t) ? projName(projOf(t)) : '', src].filter(Boolean).join('・');   // 說明就是分類名稱時不重複顯示
  return `<li class="tx" data-id="${t.id}"><span class="ic">${esc(c?.icon || '❔')}</span><span class="t"><div class="tt">${rank ? ['🥇', '🥈', '🥉', '4️⃣', '5️⃣'][rank - 1] + ' ' : ''}${esc(title)}${t.needs_review ? ' <span class="tag warn">待確認</span>' : ''}</div>
      <div class="muted">${esc(sub)}</div></span>
      <b class="${t.amount < 0 ? 'neg' : 'pos'}">${t.amount < 0 ? '-' : '+'}${money(partial ? part : Math.abs(t.amount))}</b><span class="chev">›</span></li>`;
}
const FILTERS = { all: () => true, expense: t => t.amount < 0, income: t => t.amount > 0, review: () => true, card: t => t.source === 'card', csv: t => t.source === 'csv' || t.source === 'ocr' };   // 發票：CSV 匯入＋照片辨識
function renderList() {
  const q = $('lq').value.trim().toLowerCase(), isReview = listFilter === 'review';
  show('lNav', !isReview); show('lAllNote', isReview);
  const rows = (isReview ? reviewTx : monthTx).filter(FILTERS[listFilter])
    .filter(t => !q || [t.note, t.merchant, catOf(t)?.name, t.bank, projOf(t)?.name].some(x => String(x || '').toLowerCase().includes(q)));
  const exp = rows.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0), inc = rows.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0);
  $('lSum').textContent = rows.length ? `${rows.length} 筆・支出 ${money(exp)}${inc ? '・收入 ' + money(inc) : ''}` : '';
  let html = '', day = '';
  for (const t of rows) {
    if (t.occurred_on !== day) {
      day = t.occurred_on;
      const dExp = rows.filter(x => x.occurred_on === day && x.amount < 0).reduce((a, x) => a - x.amount, 0);
      html += `<li class="dayhead"><span>${dayLabel(day)}</span><span>${dExp ? '支出 ' + money(dExp) : ''}</span></li>`;
    }
    html += txRow(t);
  }
  $('txList').innerHTML = html || `<li class="empty">${isReview ? '沒有待確認的帳目 🎉' : q || listFilter !== 'all' ? '找不到符合的帳目' : '這個月還沒有帳目，按右下角 ＋ 記一筆'}</li>`;
}
$('lq').oninput = renderList;
async function setFilter(f) {
  listFilter = f; [...$('lFilt').children].forEach(b => b.classList.toggle('on', b.dataset.f === f));
  if (f === 'review') await loadReview(); else renderList();
}
$('lFilt').onclick = e => { const b = e.target.closest('button[data-f]'); if (b) setFilter(b.dataset.f); };
$('reviewBar').onclick = () => { showTab('tabList'); setFilter('review'); };
$('btnAll').onclick = () => { showTab('tabList'); setFilter('all'); };
// 點一筆 → 修改視窗（首頁、明細、分析頁的分類明細都可以）
const onTx = e => { const li = e.target.closest('li.tx[data-id]'); if (li) openSheet(li.dataset.id); };
$('txList').onclick = onTx; $('recent').onclick = onTx; $('top5').onclick = onTx; $('catDetail').addEventListener('click', onTx); $('projDetail').addEventListener('click', onTx);
async function afterChange() { await loadMonth(); if (!$('tabChart').classList.contains('hidden')) await loadCharts(); }

// ===== 分類管理（「我的」分頁）：改分類的名稱和圖示 =====
// 帳目和關鍵字規則都是用分類編號連結，改名後原本的帳目、規則、統計會自動跟著新名稱。
let catEditing = null;
function drawCatMgr() {
  const row = c => c.id === catEditing
    ? `<li class="row" data-cid="${c.id}"><input data-f="icon" maxlength="2" value="${esc(c.icon || '')}" aria-label="圖示" style="width:52px;flex:none;text-align:center"><input data-f="name" maxlength="10" value="${esc(c.name)}" aria-label="分類名稱"><button type="button" data-save>儲存</button><button type="button" class="ghost" data-cancel>取消</button></li>`
    : `<li class="row" data-cid="${c.id}"><span style="font-size:20px">${esc(c.icon || '🏷️')}</span><span style="flex:1">${esc(c.name)}</span><button class="link" type="button" data-edit>改名</button></li>`;
  const part = (k, title) => { const list = cats.filter(c => c.kind === k); return list.length ? `<li class="muted" style="font-size:12px;margin-top:6px">${title}</li>` + list.map(row).join('') : ''; };
  $('catMgr').innerHTML = part('expense', '支出分類') + part('income', '收入分類');
}
$('catMgr').onclick = async e => {
  const li = e.target.closest('li[data-cid]'); if (!li) return; const c = cats.find(x => x.id === li.dataset.cid); if (!c) return;
  if (e.target.closest('[data-edit]')) { catEditing = c.id; drawCatMgr(); $('catMgr').querySelector(`li[data-cid="${c.id}"] [data-f="name"]`)?.focus(); return; }
  if (e.target.closest('[data-cancel]')) { catEditing = null; drawCatMgr(); return; }
  if (!e.target.closest('[data-save]')) return;
  const name = li.querySelector('[data-f="name"]').value.trim(), icon = li.querySelector('[data-f="icon"]').value.trim() || '🏷️';
  if (!name) return toast('請輸入分類名稱');
  if (cats.some(x => x.id !== c.id && x.kind === c.kind && x.name === name)) return toast('已有同名的分類');
  if (name === c.name && icon === c.icon) { catEditing = null; drawCatMgr(); return; }
  e.target.closest('[data-save]').disabled = true;
  try {
    await run(sb.from('categories').update({ name, icon }).eq('id', c.id));
    c.name = name; c.icon = icon; catEditing = null; drawCatMgr(); toast(`已更新分類「${name}」`);
    loadMonth().catch(() => {});   // 首頁／明細／統計的分類名稱同步更新
  } catch (err) { e.target.closest('[data-save]').disabled = false; }
};
// ===== 專案管理（「我的」分頁）：新增、改名、結束／恢復 =====
let projEditing = null;
async function addProject(name, icon) {
  const same = projects.find(p => p.name === name);
  if (same) { toast(same.closed ? '這個專案已結束，請到「我的」恢復' : '已有這個專案'); return same.closed ? null : same; }
  const row = await run(sb.from('projects').insert({ ledger_id: current.id, name, icon: icon || '📁' }).select('id,name,icon,closed').single());
  projects.unshift(row); toast(`已新增專案「${name}」`); return row;
}
function drawProjMgr() {
  $('projMgr').innerHTML = projects.map(p => p.id === projEditing
    ? `<li class="row" data-pid="${p.id}" style="flex-wrap:nowrap"><input data-f="icon" maxlength="2" value="${esc(p.icon || '')}" aria-label="圖示" style="width:52px;flex:none;text-align:center"><input data-f="name" maxlength="20" value="${esc(p.name)}" aria-label="專案名稱"><button type="button" data-save>儲存</button></li>`
    : `<li class="row" data-pid="${p.id}" style="flex-wrap:nowrap"><span style="flex:1;min-width:0;overflow-wrap:anywhere"${p.closed ? ' class="muted"' : ''}>${esc(projName(p))}${p.closed ? ' <span class="tag">已結束</span>' : ''}</span><button class="link" type="button" data-edit>改名</button><button class="link" type="button" data-close>${p.closed ? '恢復' : '結束'}</button></li>`).join('');
}
$('npSave').onclick = async () => {
  const name = $('npName').value.trim(); if (!name) { $('npName').focus(); return toast('請輸入專案名稱'); }
  $('npSave').disabled = true;
  try { const p = await addProject(name, $('npIcon').value.trim()); if (p) { $('npName').value = ''; setCurProj(p.id); drawProjMgr(); } } finally { $('npSave').disabled = false; }
};
$('projMgr').onclick = async e => {
  const li = e.target.closest('li[data-pid]'), p = li && projects.find(x => x.id === li.dataset.pid); if (!p) return;
  if (e.target.closest('[data-edit]')) { projEditing = p.id; return drawProjMgr(); }
  let patch = null;
  if (e.target.closest('[data-close]')) patch = { closed: !p.closed };
  if (e.target.closest('[data-save]')) {
    const name = li.querySelector('[data-f="name"]').value.trim(), icon = li.querySelector('[data-f="icon"]').value.trim() || '📁';
    if (!name) return toast('請輸入專案名稱');
    if (projects.some(x => x !== p && x.name === name)) return toast('已有同名的專案');
    patch = { name, icon };
  }
  if (!patch) return;
  await run(sb.from('projects').update(patch).eq('id', p.id));
  Object.assign(p, patch); projEditing = null; setCurProj(curProj); drawProjMgr(); renderList();
  toast('closed' in patch ? (p.closed ? `「${p.name}」已結束，帳目都保留` : `「${p.name}」已恢復`) : '已更新專案');
  loadMonth().catch(() => {});
};
// ===== 記一筆／修改帳目（同一個底部視窗）=====
// 修改存檔後「待確認」自動解除；信用卡／發票帳目改了分類，會把商店名稱記成關鍵字規則，之後匯入同一家店直接用這個分類。
let editing = null, edKind = 'expense', edCat = null;
function drawCats() {
  $('edCats').innerHTML = cats.filter(c => c.kind === edKind).map(c => `<button type="button" data-cat="${c.id}" class="${c.id === edCat ? 'on' : ''}"><span>${esc(c.icon || '')}</span>${esc(c.name)}</button>`).join('')
    + `<button type="button" data-cat="" class="${edCat ? '' : 'on'}"><span>❔</span>未分類</button>`
    + `<button type="button" data-add="1"><span>＋</span>新增分類</button>`;
}
function drawProjs() {   // 已結束的專案只有在這筆原本就屬於它時才列出
  $('edProjs').innerHTML = `<button type="button" data-proj="" class="${edProj ? '' : 'on'}">不分專案</button>`
    + projects.filter(p => !p.closed || p.id === edProj || p.id === editing?.project_id).map(p => `<button type="button" data-proj="${p.id}" class="${p.id === edProj ? 'on' : ''}">${esc(projName(p))}</button>`).join('')
    + '<button type="button" data-addproj>＋ 新增專案</button>';
}
$('edProjs').onclick = e => {
  if (e.target.closest('[data-addproj]')) { show('newProj', true); $('epName').focus(); return; }
  const b = e.target.closest('button[data-proj]'); if (b) { edProj = b.dataset.proj || null; drawProjs(); }
};
$('epSave').onclick = async () => {
  const name = $('epName').value.trim(); if (!name) { $('epName').focus(); return toast('請輸入專案名稱'); }
  $('epSave').disabled = true;
  try { const p = await addProject(name, $('epIcon').value.trim()); if (p) { edProj = p.id; $('epName').value = ''; show('newProj', false); drawProjs(); setCurProj(curProj); drawProjMgr(); } } finally { $('epSave').disabled = false; }
};
function setEdKind(k) {
  edKind = k; if (edCat && cats.find(c => c.id === edCat)?.kind !== k) edCat = null;
  $('edExp').classList.toggle('on', k === 'expense'); $('edInc').classList.toggle('on', k === 'income'); drawCats();
}
function setEdDate(s) {
  $('edDate').value = s; const t = ymd(new Date());
  [...$('edDates').children].forEach(b => b.classList.toggle('on', addDays(t, +b.dataset.d) === s));
}
function openSheet(id) {
  const t = id ? txIndex.get(id) : null; if (id && !t) return;
  editing = t; edCat = t ? t.category_id : null;
  edProj = t ? t.project_id || null : curProj; show('newProj', false); drawProjs();
  $('edTitle').textContent = t ? '✏️ 修改帳目' : '＋ 記一筆';
  $('edAmt').value = t ? Math.abs(t.amount) : ''; drawCalc();
  setEdDate(t ? t.occurred_on : ymd(new Date()));
  $('edText').value = t ? (t.merchant || t.note || '') : '';
  $('edText').placeholder = t?.merchant ? '商店名稱' : '例：午餐、加油（可不填）';
  $('edSrc').textContent = t?.source === 'card' ? `來源：信用卡帳單${t.bank ? '（' + t.bank + '）' : ''}` : t?.source === 'csv' ? '來源：電子發票' : t?.source === 'ocr' ? '來源：發票照片' : '';
  show('edDel', !!t); $('edSave').textContent = t ? '儲存修改' : '記下來';
  setEdKind(t && t.amount > 0 ? 'income' : 'expense');
  loadItems(t);
  $('editDlg').showModal();
  if (!t) setTimeout(() => $('edAmt').focus(), 60);
}
// 發票的品項分類：沒指定＝跟整張走
let edItems = [];
async function loadItems(t) {
  edItems = []; $('edItems').innerHTML = ''; show('edItemBox', false);
  if (!t || (t.source !== 'csv' && t.source !== 'ocr') || t.amount > 0) return;
  const rows = await run(sb.from('transaction_items').select('id,name,amount,category_id,needs_review').eq('transaction_id', t.id).order('line_no'));
  if (editing !== t) return;
  edItems = (rows || []).map(r => ({ ...r, pick: r.category_id }));
  if (edItems.length < 2) return;
  $('edItems').innerHTML = edItems.map((it, i) => `<li><span class="n">${it.needs_review ? '<span class="tag warn">待確認</span> ' : ''}${esc(it.name)}</span><b>${money(it.amount)}</b>
    <select data-i="${i}" aria-label="${esc(it.name)} 的分類"><option value="">同整張</option>${cats.filter(c => c.kind === 'expense').map(c => `<option value="${c.id}"${c.id === it.category_id ? ' selected' : ''}>${esc(c.icon || '')} ${esc(c.name)}</option>`).join('')}</select></li>`).join('');
  show('edItemBox', true);
}
$('edItems').onchange = e => { const i = e.target.dataset.i; if (i !== undefined) edItems[i].pick = e.target.value || null; };
// 存檔：寫回品項分類，改過的品項名稱記成規則。整張改分類時，原本跟舊分類一樣的品項改回「同整張」。
async function saveItems(t) {
  const learn = [];
  for (const it of edItems) {
    const touched = it.pick !== it.category_id;
    let next = it.pick;
    if (edItems.length < 2 || (!touched && edCat !== t.category_id && next === t.category_id)) next = null;
    if (next !== it.category_id || it.needs_review) await run(sb.from('transaction_items').update({ category_id: next, needs_review: false }).eq('id', it.id));
    const kw = it.name.slice(0, 20).trim();
    if (touched && next && kw.length >= 2) learn.push({ ledger_id: current.id, keyword: kw, category_id: next, updated_at: new Date().toISOString() });
  }
  const uniq = [...new Map(learn.map(r => [r.keyword, r])).values()];
  if (!uniq.length) return;
  await run(sb.from('keyword_rules').upsert(uniq, { onConflict: 'ledger_id,keyword' }));
  rules = rules.filter(r => !uniq.some(x => x.keyword === r.keyword)).concat(uniq.map(x => ({ keyword: x.keyword, category_id: x.category_id })));
}
$('edCats').onclick = e => {
  const add = e.target.closest('button[data-add]');
  if (add) { show('newCat', true); $('ncName').focus(); return; }
  const b = e.target.closest('button[data-cat]'); if (!b) return; edCat = b.dataset.cat || null; drawCats();
};
// 自己新增分類：加在目前選的「支出／收入」下，排在「其他」之前；新增後直接選中
$('ncSave').onclick = async () => {
  const name = $('ncName').value.trim(), icon = $('ncIcon').value.trim() || '🏷️';
  if (!name) { $('ncName').focus(); return toast('請輸入分類名稱'); }
  const same = cats.find(c => c.kind === edKind && c.name === name);
  if (same) { edCat = same.id; show('newCat', false); $('ncName').value = ''; drawCats(); return toast('已有這個分類，已幫你選上'); }
  $('ncSave').disabled = true;
  try {
    const sorts = cats.filter(c => c.kind === edKind && c.sort < 99).map(c => c.sort);
    const row = await run(sb.from('categories').insert({ ledger_id: current.id, name, kind: edKind, icon, sort: (sorts.length ? Math.max(...sorts) : 0) + 1 }).select('id,name,kind,icon,sort').single());
    cats.push(row); cats.sort((a, b) => a.sort - b.sort); edCat = row.id; drawCatMgr();
    show('newCat', false); $('ncName').value = ''; drawCats(); toast(`已新增分類「${name}」`);
  } catch (err) { toast('新增分類失敗：' + (err.message || err)); }
  $('ncSave').disabled = false;
};
$('edDates').onclick = e => { const b = e.target.closest('button[data-d]'); if (b) setEdDate(addDays(ymd(new Date()), +b.dataset.d)); };
$('edDate').onchange = () => setEdDate($('edDate').value);
$('edExp').onclick = () => setEdKind('expense'); $('edInc').onclick = () => setEdKind('income');
$('edClose').onclick = () => $('editDlg').close();
$('editDlg').addEventListener('click', e => { if (e.target === $('editDlg')) $('editDlg').close(); });   // 點旁邊陰影關閉
$('edAmt').onkeydown = e => { if (e.key === 'Enter') $('edSave').click(); else if (e.key === '=') { e.preventDefault(); applyCalc(); } };
// 金額欄計算機：打 85*2 即時顯示結果；手機數字鍵盤沒有運算符號，所以下方有一排按鍵。儲存時存結果，算式不保存
const amtValue = () => { const v = calc($('edAmt').value); return v === null ? null : Math.round(v); };
function drawCalc() {
  const s = $('edAmt').value, v = s.trim() && hasOp(s) ? amtValue() : undefined;
  $('edCalc').textContent = v === undefined ? '' : v === null ? '算式還沒完成' : `＝ ${money(v)}`; show('edCalc', v !== undefined);
}
function applyCalc() { const v = amtValue(); if (v !== null) $('edAmt').value = v; drawCalc(); return v; }
$('edAmt').oninput = drawCalc;
$('edOps').onpointerdown = e => e.preventDefault();   // 不讓金額欄失焦，手機鍵盤才不會收起來
$('edOps').onclick = e => {
  const b = e.target.closest('button[data-op]'); if (!b) return; const el = $('edAmt'), op = b.dataset.op;
  if (op === '=') { applyCalc(); el.focus(); return; }
  const a = el.selectionStart ?? el.value.length, z = el.selectionEnd ?? a;
  el.value = el.value.slice(0, a) + op + el.value.slice(z); el.focus(); el.setSelectionRange(a + op.length, a + op.length); drawCalc();
};
$('btnManual').onclick = () => openSheet(null); $('fab').onclick = () => openSheet(null);
$('edDel').onclick = async () => {
  if (!editing || !confirm('刪除這筆帳？刪除後無法復原。')) return;
  await run(sb.from('transactions').delete().eq('id', editing.id)); txIndex.delete(editing.id);
  $('editDlg').close(); toast('已刪除'); afterChange();
};
$('edSave').onclick = async () => {
  const t = editing;
  const amt = amtValue(), date = $('edDate').value, text = $('edText').value.trim();
  if (amt === null && $('edAmt').value.trim()) { $('edAmt').focus(); return toast('金額的算式不完整，請檢查'); }
  if (!amt || amt <= 0) { $('edAmt').focus(); return toast('請輸入大於 0 的金額'); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return toast('請選擇日期');
  const amount = edKind === 'expense' ? -amt : amt;
  $('edSave').disabled = true;
  try {
    if (t) {
      const patch = { amount, occurred_on: date, category_id: edCat, needs_review: false, project_id: edProj };
      if (t.merchant) patch.merchant = text || t.merchant; else patch.note = text || null;
      await run(sb.from('transactions').update(patch).eq('id', t.id));
      await saveItems(t);
      const kw = ruleKeyword(patch.merchant);
      if (edCat && edCat !== t.category_id && kw && t.source !== 'manual') {
        const rule = { ledger_id: current.id, keyword: kw, category_id: edCat, updated_at: new Date().toISOString() };
        await run(sb.from('keyword_rules').upsert(rule, { onConflict: 'ledger_id,keyword' }));
        rules = rules.filter(r => r.keyword !== kw).concat([{ keyword: kw, category_id: edCat }]);
      }
    } else {
      await run(sb.from('transactions').insert({ ledger_id: current.id, amount, occurred_on: date, category_id: edCat, note: text || null, project_id: edProj }));
    }
    $('editDlg').close();
    const d = new Date(date + 'T00:00:00'), moved = d.getFullYear() !== month.getFullYear() || d.getMonth() !== month.getMonth();
    if (!t && moved) month = new Date(d.getFullYear(), d.getMonth(), 1);   // 新記的一筆不在目前月份：直接切過去，才看得到
    toast(t ? (moved ? `已修改 ✅（移到 ${d.getFullYear()} 年 ${d.getMonth() + 1} 月）` : '已修改 ✅') : '已記下 ✅');
    afterChange();
  } finally { $('edSave').disabled = false; }
};

// ===== 分析（即時，用資料庫現有帳目計算；純 SVG，不需外部套件）=====
async function loadCharts() {
  if (!current) return;
  await loadMonth();
  const exp = monthSum.filter(r => r.kind === 'expense'); const total = exp.reduce((a, r) => a + Number(r.total), 0);
  // 與上個月比較
  const prev = await run(sb.rpc('monthly_summary', { p_ledger: current.id, p_month: ymd(new Date(month.getFullYear(), month.getMonth() - 1, 1)) }));
  const prevExp = prev.filter(r => r.kind === 'expense').reduce((a, r) => a + Number(r.total), 0);
  $('kExp').textContent = money(total);
  if (!prevExp) { $('kCmp').textContent = '—'; $('kCmp').className = ''; }
  else { const p = Math.round((total - prevExp) / prevExp * 100); $('kCmp').textContent = `${p > 0 ? '▲' : p < 0 ? '▼' : '＝'} ${Math.abs(p)}%`; $('kCmp').className = p > 0 ? 'neg' : p < 0 ? 'pos' : ''; }
  const R = 60, C = 2 * Math.PI * R; let off = 0;
  const key = r => r.category_id || 'none';   // 未分類支出的 category_id 是 null
  const arcs = exp.map((r, i) => { const len = total ? Number(r.total) / total * C : 0;
    const s = `<circle data-cat="${key(r)}" r="${R}" cx="80" cy="80" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="24" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 80 80)"/>`; off += len; return s; }).join('');
  $('donut').innerHTML = `<svg width="160" height="160" viewBox="0 0 160 160"><circle r="${R}" cx="80" cy="80" fill="none" stroke="#f1f5f9" stroke-width="24"/>${arcs}
    <text x="80" y="75" text-anchor="middle" font-size="13" fill="#64748b">支出</text><text x="80" y="97" text-anchor="middle" font-size="19" font-weight="800" fill="#1e293b">${money(total)}</text></svg>`;
  if (openCat && !exp.some(r => key(r) === openCat)) openCat = null;   // 換月份後這個分類沒有帳目就收合
  $('legend').innerHTML = exp.length ? exp.map((r, i) => `<li data-cat="${key(r)}" class="${key(r) === openCat ? 'sel' : ''}"><i class="dot" style="background:${COLORS[i % COLORS.length]}"></i><span class="lname">${esc(r.icon || '')} ${esc(r.category)}</span><span class="muted">${total ? Math.round(Number(r.total) / total * 100) : 0}%</span><b class="lamt">${money(r.total)}</b><span class="chev">${key(r) === openCat ? '▾' : '›'}</span></li>`).join('') : '<li class="muted">本月沒有支出</li>';
  renderCatDetail(exp);
  const hs = {}; monthTx.filter(t => (t.source === 'card' || t.bank) && t.amount < 0).forEach(t => hs[t.bank || '未標示銀行'] = (hs[t.bank || '未標示銀行'] || 0) - t.amount);
  $('byBank').innerHTML = Object.keys(hs).length ? Object.entries(hs).map(([h, v]) => `<li class="row"><span style="flex:1">💳 ${esc(h)}</span><b class="neg">${money(v)}</b></li>`).join('')
    : '<li class="muted">本月還沒有信用卡帳單匯入</li>';
  await loadProjTotals();
  const tr = await run(sb.rpc('monthly_trend', { p_ledger: current.id, p_months: 6 }));
  const max = Math.max(1, ...tr.map(t => Math.max(Number(t.expense), Number(t.income))));
  const W = 320, H = 150, bw = 16, gap = W / tr.length;
  $('trend').innerHTML = `<svg width="100%" viewBox="0 0 ${W} ${H + 24}">` + tr.map((t, i) => {
    const x = i * gap + gap / 2, he = Number(t.expense) / max * H, hi = Number(t.income) / max * H, m = new Date(t.month + 'T00:00:00').getMonth() + 1;
    return `<rect x="${x - bw - 1}" y="${H - he}" width="${bw}" height="${he}" rx="4" fill="#f43f5e"><title>${m} 月支出 ${money(t.expense)}</title></rect>
      <rect x="${x + 1}" y="${H - hi}" width="${bw}" height="${hi}" rx="4" fill="#10b981"><title>${m} 月收入 ${money(t.income)}</title></rect>
      <text x="${x}" y="${H + 17}" text-anchor="middle" font-size="12" fill="#64748b">${m}月</text>`; }).join('') + '</svg>';
}
// 專案花費：跨月份合計，不受上方月份影響；點專案展開每一筆
async function loadProjTotals() {
  const tot = projects.length ? await run(sb.rpc('project_totals', { p_ledger: current.id })) : [];
  const of = p => (tot || []).find(r => r.project_id === p.id);
  if (openProj && !of(projects.find(p => p.id === openProj) || {})) openProj = null;
  $('byProj').innerHTML = projects.map(p => { const r = of(p); if (!r && p.closed) return '';
    const sub = r ? [r.first_on === r.last_on ? md(r.first_on) : `${md(r.first_on)}～${md(r.last_on)}`, `${r.tx_count} 筆`, Number(r.income) ? `收入／退款 ${money(r.income)}` : ''].filter(Boolean).join('・') : '還沒有帳目';
    return `<li class="row" data-proj="${p.id}" style="flex-wrap:nowrap;cursor:pointer"><span style="flex:1;min-width:0"><div style="font-weight:600;overflow-wrap:anywhere">${esc(projName(p))}${p.closed ? ' <span class="tag">已結束</span>' : ''}</div><div class="muted">${sub}</div></span><b class="neg">${money(r?.expense || 0)}</b><span class="muted">${p.id === openProj ? '▾' : '›'}</span></li>`; }).join('')
    || '<li class="muted">還沒有專案。到「我的」或記一筆時新增，例：台東之旅</li>';
  const box = $('projDetail'); show('projDetail', !!openProj); if (!openProj) { box.innerHTML = ''; return; }
  const want = openProj, rows = await run(sb.from('transactions').select(TX_COLS).eq('ledger_id', current.id).eq('project_id', want).is('dup_of', null).order('occurred_on', { ascending: false }).limit(1000));
  if (openProj !== want) return;
  rows.forEach(t => txIndex.set(t.id, t));
  box.innerHTML = `<div class="muted" style="padding:8px 0;font-weight:600">${esc(projName(projects.find(p => p.id === want)))} 明細</div><ul>${rows.map(t => txRow(t, true)).join('')}</ul>`;
}
$('byProj').onclick = e => { const li = e.target.closest('li[data-proj]'); if (!li) return; openProj = openProj === li.dataset.proj ? null : li.dataset.proj; loadProjTotals(); };
// 分析頁：點分類（圖例或圓餅）展開本月該分類的每一筆；再點一次收合。點其中一筆可修改
let openCat = null, chartExp = [];
function renderCatDetail(exp = chartExp) {
  chartExp = exp;
  document.querySelectorAll('#legend li[data-cat]').forEach(li => {
    const on = li.dataset.cat === openCat; li.classList.toggle('sel', on); li.querySelector('.chev').textContent = on ? '▾' : '›';
  });
  const box = $('catDetail');
  if (!openCat) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const r = exp.find(x => (x.category_id || 'none') === openCat);
  const want = openCat === 'none' ? null : openCat;
  const list = monthTx.filter(t => t.amount < 0).map(t => ({ t, part: portions(t).get(want) })).filter(x => x.part);
  box.innerHTML = `<div class="row cat-head"><strong style="flex:1">${esc(r?.icon || '')} ${esc(r?.category || '')} 明細　<span class="muted">${list.length} 筆</span></strong><b class="neg">${money(r?.total || 0)}</b></div>
    <ul>${list.map(x => txRow(x.t, true, 0, x.part)).join('') || '<li class="empty">這個月沒有這個分類的帳目</li>'}</ul>`;
  box.classList.remove('hidden');
}
// 一筆支出依分類拆成幾份（和資料庫的 ledger.entries 同一套算法）
function portions(t) {
  const total = -t.amount, moved = new Map();
  for (const s of monthSplits) if (s.transaction_id === t.id && s.category_id !== t.category_id) moved.set(s.category_id, (moved.get(s.category_id) || 0) + s.amount);
  for (const [k, v] of moved) if (v <= 0) moved.delete(k);
  const sum = [...moved.values()].reduce((a, v) => a + v, 0);
  if (sum > total) return new Map([[t.category_id, total]]);
  return new Map([...moved, [t.category_id, total - sum]]);
}
const toggleCat = e => { const el = e.target.closest('[data-cat]'); if (!el) return; openCat = openCat === el.dataset.cat ? null : el.dataset.cat; renderCatDetail(); };
$('legend').onclick = toggleCat; $('donut').onclick = toggleCat;

// ===== 匯入紀錄＋手動 CSV =====
async function loadImports() {
  if (!current) return;
  const ups = await run(sb.from('statement_uploads').select('status,error,created_at,kind').eq('ledger_id', current.id).order('created_at', { ascending: false }).limit(20));
  const ST = { pending: ['⏳ 等待辨識', ''], processing: ['🔄 辨識中', ''], done: ['✅ 已匯入', 'ok'], failed: ['❌ 失敗', 'bad'] };
  // created_at 是 UTC 字串：轉成本地時間顯示（原本直接切字串，台灣會少 8 小時、跨日時日期也錯）
  const when = s => { const d = new Date(s); const p = n => String(n).padStart(2, '0'); return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  // 已匯入（done）的上傳不再列出：帳目已進 App；只留等待中、辨識中和失敗的通知
  $('uploads').innerHTML = ups.filter(u => u.status !== 'done').map(u =>`<li><div class="row"><span style="flex:1">${u.kind === 'invoice' ? '🧾 發票照片' : '💳 帳單照片'}　<span class="muted">${when(u.created_at)}</span></span>
    <span class="tag ${(ST[u.status] || [])[1] || ''}">${(ST[u.status] || [u.status])[0]}</span></div>${u.status === 'failed' && u.error ? `<div class="err">${esc(u.error)}</div>` : ''}</li>`).join('');
  const rs = await run(sb.from('import_runs').select('source,period,title,inserted,duplicates,needs_review,note,created_at').eq('ledger_id', current.id).order('created_at', { ascending: false }).limit(30));
  const icon = { card: '💳', invoice: '🧾', manual_csv: '📄' };
  // 匯入紀錄：成功且沒有警示的不顯示；只留需要注意的（日期異常、與帳單合計不符、有無法辨識的行）
  const warnRuns = rs.filter(r => /⚠|無法辨識/.test(r.note || ''));
  show('runsCard', warnRuns.length > 0);
  $('importRuns').innerHTML = warnRuns.map(r =>`<li class="row" style="flex-wrap:nowrap"><span style="font-size:20px">${icon[r.source] || '📥'}</span><span style="flex:1;min-width:0"><div>${esc(r.title)}</div>
    <div class="muted">${when(r.created_at)}　新增 ${r.inserted}・重複略過 ${r.duplicates}${r.needs_review ? `・<span class="neg">待確認 ${r.needs_review}</span>` : ''}</div>${r.note ? `<div class="muted" style="font-size:12px">${esc(r.note)}</div>` : ''}</span></li>`).join('')
    ;
}
// 上傳信用卡帳單：壓縮成最長邊 2400px 的 JPEG 再上傳（辨識夠用，也省流量）
async function toJpeg(file) {
  try {
    const bmp = await createImageBitmap(file); const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  } catch { return file; }   // 解不開就原檔上傳
}
// 上傳照片（信用卡帳單／發票）：兩個按鈕共用，差別只在 kind；n8n 依 kind 用不同的辨識提示與匯入方式
async function uploadFiles(files, kind) {
  let ok = 0; const failed = [];
  for (const [i, f] of files.entries()) {
    $('uploadInfo').textContent = `上傳中 ${i + 1}／${files.length}…`;
    const blob = await toJpeg(f), path = `${current.id}/${crypto.randomUUID()}.jpg`;
    const { error } = await sb.storage.from('statements').upload(path, blob, { contentType: 'image/jpeg' });
    if (error) { toast('上傳失敗：' + error.message); failed.push(f); continue; }
    await run(sb.from('statement_uploads').insert({ ledger_id: current.id, holder: UPLOAD_HOLDER, storage_path: path, kind })); ok++;
  }
  $('uploadInfo').textContent = `已上傳 ${ok} 張${kind === 'invoice' ? '發票' : '信用卡帳單'}。電腦開著時約 5 分鐘內自動辨識；電腦關機時照片先保存，開機後處理。`;
  if (ok) toast(`已上傳 ${ok} 張 📷`); loadImports();
  return failed;
}
const uploadPhotos = kind => async e => {
  const files = [...e.target.files]; if (!files.length) return;
  await uploadFiles(files, kind); e.target.value = '';
};
$('billFiles').onchange = uploadPhotos('card'); $('invFiles').onchange = uploadPhotos('invoice');

// 貼上／拖放信用卡帳單截圖：先預覽、按「上傳辨識」才送出（避免剪貼簿裡的其他圖片被誤傳）
let pasted = [];
function renderPasted() {
  for (const img of $('pasteList').querySelectorAll('img')) URL.revokeObjectURL(img.src);
  $('pasteList').replaceChildren(...pasted.map((f, i) => {
    const box = document.createElement('div'), img = document.createElement('img'), del = document.createElement('button');
    box.className = 'pimg'; img.src = URL.createObjectURL(f); img.alt = `截圖 ${i + 1}`;
    del.type = 'button'; del.textContent = '✕'; del.setAttribute('aria-label', `移除截圖 ${i + 1}`);
    del.onclick = () => { pasted = pasted.filter(x => x !== f); renderPasted(); };
    box.append(img, del); return box;
  }));
  show('pasteTray', pasted.length > 0); $('pasteSend').textContent = `上傳辨識（${pasted.length} 張）`;
}
function addPasted(files) {
  const imgs = files.filter(f => f && f.type.startsWith('image/'));
  if (imgs.length) { pasted.push(...imgs); renderPasted(); }
  return imgs.length;
}
// 只有停在「匯入」頁、沒有開著視窗時才接收；貼文字不受影響
const canPaste = () => current && !$('tabImport').classList.contains('hidden') && !document.querySelector('dialog[open]');
document.addEventListener('paste', e => {
  if (canPaste() && addPasted([...(e.clipboardData?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()))) e.preventDefault();
});
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
for (const ev of ['dragover', 'drop']) document.addEventListener(ev, e => {
  if (!hasFiles(e) || !canPaste()) return;
  e.preventDefault(); $('pasteBtn').classList.toggle('over', ev === 'dragover');
  if (ev === 'drop' && !addPasted([...e.dataTransfer.files])) toast('只能放圖片檔');
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) $('pasteBtn').classList.remove('over'); });
// 按鈕：手機沒有 Ctrl+V，直接讀剪貼簿（瀏覽器會先詢問權限）
$('pasteBtn').onclick = async () => {
  try {
    const files = [];
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (type) files.push(new File([await item.getType(type)], 'paste', { type }));
    }
    if (!addPasted(files)) toast('剪貼簿裡沒有圖片，請先截圖');
  } catch { toast('讀不到剪貼簿，請改按 Ctrl+V 或用「拍信用卡帳單」選圖'); }
};
$('pasteClear').onclick = () => { pasted = []; renderPasted(); };
$('pasteSend').onclick = async () => {
  const files = pasted; if (!files.length) return;
  $('pasteSend').disabled = true;
  try { pasted = [...await uploadFiles(files, 'card'), ...pasted.filter(f => !files.includes(f))]; }
  finally { $('pasteSend').disabled = false; renderPasted(); }
};

$('csvFile').onchange = async e => {
  const file = e.target.files[0]; parsed = null; $('btnImport').disabled = true; if (!file) return;
  try {
    parsed = parseInvoiceCsv(await file.text());
    const sum = parsed.invoices.reduce((s, i) => s + i.total, 0), sk = parsed.skipped;
    $('importInfo').textContent = `共 ${parsed.invoices.length} 張發票、合計 ${sum.toLocaleString()} 元｜略過：作廢 ${sk.voided}、遮號 ${sk.masked}、格式不符 ${sk.bad}`;
    $('btnImport').disabled = parsed.invoices.length === 0;
  } catch (err) { $('importInfo').textContent = err.message; }
};
$('btnImport').onclick = async () => {
  if (!parsed) return; $('btnImport').disabled = true;
  const list = parsed.invoices.map(({ total, ...inv }) => inv);
  const tot = { inserted: 0, duplicates: 0, zero_total: 0 };
  for (let i = 0; i < list.length; i += 200) {
    const r = await run(sb.rpc('import_invoices', { p_ledger: current.id, p_invoices: list.slice(i, i + 200) }));
    for (const k in tot) tot[k] += r[k] || 0;
  }
  // 先清掉這次的檔案再顯示「完成」：使用者看到完成後立刻選下一個檔案，不會被後面的清除動作蓋掉（12/1 desktop 修正）
  parsed = null; $('csvFile').value = '';
  $('importInfo').textContent = `完成：新增 ${tot.inserted} 筆、已存在略過 ${tot.duplicates} 筆、金額為 0 略過 ${tot.zero_total} 筆`;
  await sb.from('import_runs').insert({ ledger_id: current.id, source: 'manual_csv', title: '手動匯入電子發票', inserted: tot.inserted, duplicates: tot.duplicates });
  loadMonth(); loadImports();
};

sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') render(); });
// ===== 版本與更新 =====
// 改版時一起改：這裡的 APP_VERSION、version.json、sw.js 的快取名稱、index.html／本檔 import 的 ?v=（dev/ui-mock-test.js 會檢查是否一致）
const APP_VERSION = 'v29'; $('appVer').textContent = APP_VERSION;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
// 清掉舊的 service worker 與快取後重新載入（手機卡在舊版時用）
async function hardReload() {
  try { for (const r of await navigator.serviceWorker?.getRegistrations?.() || []) await r.unregister(); } catch {}
  try { for (const k of await caches.keys()) await caches.delete(k); } catch {}
  location.replace(location.pathname + '?r=' + Date.now());
}
// 開啟 App、切回 App 時向伺服器確認版本；有新版就在頂端提示
async function checkUpdate() {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const { version } = await r.json();
    show('updBar', !!version && version !== APP_VERSION);
  } catch {}
}
$('btnUpd').onclick = hardReload; $('btnReload').onclick = hardReload;
checkUpdate();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkUpdate(); });
if (location.search.includes('r=')) history.replaceState(null, '', location.pathname);
render();
