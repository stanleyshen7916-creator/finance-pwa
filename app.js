import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { parseInvoiceCsv } from './invoice-import.js';
import { parse as parseSentence } from './nl-parse.js';

const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.APP_CONFIG;
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { db: { schema: 'ledger' } });
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROLE = { owner: '擁有者', editor: '可記帳', viewer: '只能看' };
const TYPE = { shared: '家庭帳', personal: '個人帳' };
const HOLDERS = ['Stanley', '老婆'];   // 信用卡持卡人（上傳帳單時選）
let holder = HOLDERS[0];
const COLORS = ['#6366f1', '#f43f5e', '#f59e0b', '#10b981', '#06b6d4', '#a855f7', '#ec4899', '#84cc16', '#64748b', '#0ea5e9', '#f97316', '#14b8a6'];
let me = null, current = null, ledgers = [], parsed = null, cats = [], rules = [], kind = 'expense', nlItems = [];
let invitePollUntil = 0;   // 送出邀請後 10 分鐘內，每 20 秒重新讀成員清單
let month = new Date(); month.setDate(1);
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const money = n => Number(n).toLocaleString('zh-TW');
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// 家人用（12/1）：手機號碼＋密碼登入，不發簡訊、不寄信。號碼在後台存成 <號碼>@family.example.com（保留網域，不會寄信）；
// 含 @ 的輸入照舊當 Email（舊帳號、測試帳號）。
const PHONE_DOMAIN = '@family.example.com';
function toLogin(v) {
  v = String(v || '').trim(); if (v.includes('@')) return v.toLowerCase();
  let d = v.replace(/\D/g, ''); if (d.startsWith('8869')) d = '0' + d.slice(3);
  return /^09\d{8}$/.test(d) ? d + PHONE_DOMAIN : '';
}
const shown = e => String(e || '').replace(PHONE_DOMAIN, '');

function toast(t) { const m = $('msg'); m.textContent = t; m.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => m.style.display = 'none', 3000); }
function show(id, on) { $(id).classList.toggle('hidden', !on); }
async function run(p) { const { data, error } = await p; if (error) { toast(error.message); throw error; } return data; }

// ===== 分頁 =====
function showTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.add('hidden'));
  show(name, true); if (name === 'tabBook') show('tabBook2', true);
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  if (name === 'tabChart') loadCharts(); if (name === 'tabImport') loadImports();
  window.scrollTo(0, 0);
}
$('tabs').onclick = e => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); };

// ===== 邀請連結：?invite=<token>，登入後自動接受 =====
const params = new URLSearchParams(location.search);
if (params.get('invite')) { sessionStorage.setItem('invite', params.get('invite')); history.replaceState(null, '', location.pathname); }
async function acceptPendingInvite() {
  const t = sessionStorage.getItem('invite'); if (!t) return;
  sessionStorage.removeItem('invite');
  const { data, error } = await sb.rpc('accept_invite', { p_token: t });
  toast(error ? '邀請無法使用：' + error.message : '已加入家庭帳 🎉');
  if (!error && data) store.set('lastLedger', data);
}

async function render() {
  const { data: { session } } = await sb.auth.getSession();
  me = session?.user ?? null;
  $('who').textContent = me ? shown(me.email).replace(/^(\d{4})\d{3}(\d{3})$/, '$1•••$2') : '';
  show('auth', !me); show('home', !!me); show('tabs', !!me);
  $('inviteHint').textContent = sessionStorage.getItem('invite') ? '你收到家庭帳邀請，請用受邀的手機號碼登入或註冊。' : '';
  if (!me) return;
  await acceptPendingInvite();
  await loadLedgers();
}

// ===== 帳本 =====
async function loadLedgers(reopen = true) {
  ledgers = await run(sb.from('ledgers').select('id,name,type,owner_id').order('created_at'));
  $('ledgers').innerHTML = ledgers.length ? ledgers.map(l =>
    `<li class="row"><span style="flex:1">${l.type === 'shared' ? '👪' : '👤'} ${esc(l.name)}</span><span class="tag">${TYPE[l.type]}</span><button class="ghost" data-open="${l.id}">開啟</button></li>`
  ).join('') : '<li class="empty">還沒有帳本</li>';
  $('ledgerPick').innerHTML = ledgers.map(l => `<option value="${l.id}">${l.type === 'shared' ? '👪' : '👤'} ${esc(l.name)}</option>`).join('');
  show('ledgerPick', ledgers.length > 1); show('noLedger', !ledgers.length);
  if (!ledgers.length) { current = null; show('detail', false); showTab('tabBook'); return; }
  const keep = current && ledgers.find(l => l.id === current.id);
  if (keep) { $('ledgerPick').value = keep.id; if (reopen) await openLedger(keep); return; }
  const last = ledgers.find(l => l.id === store.get('lastLedger')) || ledgers.find(l => l.type === 'shared') || ledgers[0];
  await openLedger(last);
}
$('ledgers').onclick = e => { const id = e.target.dataset.open; if (id) { openLedger(ledgers.find(l => l.id === id)); showTab('tabHome'); } };
$('ledgerPick').onchange = e => openLedger(ledgers.find(l => l.id === e.target.value));

async function openLedger(l) {
  current = l; store.set('lastLedger', l.id); $('ledgerPick').value = l.id;
  const role = await run(sb.rpc('my_role', { p_ledger: l.id }));
  current.role = role;
  $('dName').textContent = l.name; $('dRole').textContent = ROLE[role] || role; $('dType').textContent = TYPE[l.type];
  show('inviteBox', role === 'owner' && l.type === 'shared'); $('invLink').textContent = '';
  show('btnDelete', role === 'owner'); show('btnLeave', role !== 'owner');
  const canWrite = role === 'owner' || role === 'editor'; current.canWrite = canWrite;
  show('entryBox', canWrite); show('viewerNote', !canWrite); show('importBox', canWrite); show('uploadBox', canWrite);
  [cats, rules] = await Promise.all([
    run(sb.from('categories').select('id,name,kind,icon,sort').eq('ledger_id', l.id).order('sort')),
    run(sb.from('keyword_rules').select('keyword,category_id').eq('ledger_id', l.id)),
  ]);
  fillCats(); $('eDate').value = ymd(new Date()); clearNl();
  $('importInfo').textContent = ''; $('csvFile').value = ''; $('btnImport').disabled = true; parsed = null;
  show('detail', true);
  await Promise.all([loadMonth(), loadMembers()]);
}

// 成員清單：開帳本、切回頁面、邀請後輪詢、改權限後都會重新讀取
async function loadMembers() {
  if (!current) return;
  const l = current, role = current.role;
  const ms = await run(sb.rpc('list_members', { p_ledger: l.id }));
  if (current !== l) return;
  $('members').innerHTML = ms.map(m => {
    const ctl = role === 'owner' && m.role !== 'owner'
      ? `<select data-role="${m.user_id}"><option value="viewer"${m.role === 'viewer' ? ' selected' : ''}>只能看</option><option value="editor"${m.role === 'editor' ? ' selected' : ''}>可記帳</option></select><button class="danger" data-rm="${m.user_id}">移除</button>`
      : `<span class="tag">${ROLE[m.role]}</span>`;
    return `<li class="row"><span style="flex:1">📱 ${esc(shown(m.email))}${m.user_id === me.id ? '（我）' : ''}</span>${ctl}</li>`;
  }).join('');
}
async function refreshCurrent() {
  if (!me) return;
  await loadLedgers(false);
  if (!current) return;
  const role = await run(sb.rpc('my_role', { p_ledger: current.id }));
  if (role !== current.role) { toast('你在這本帳的權限已變更'); return openLedger(current); }
  await Promise.all([loadMembers(), loadMonth()]);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshCurrent().catch(() => {}); });
setInterval(() => { if (Date.now() < invitePollUntil && document.visibilityState === 'visible') loadMembers().catch(() => {}); }, 20000);

$('members').onchange = async e => {
  const uid = e.target.dataset.role; if (!uid) return;
  await run(sb.from('ledger_members').update({ role: e.target.value }).eq('ledger_id', current.id).eq('user_id', uid));
  toast('已更新權限'); loadMembers();
};
$('members').onclick = async e => {
  const uid = e.target.dataset.rm; if (!uid || !confirm('確定移除這位成員？')) return;
  await run(sb.from('ledger_members').delete().eq('ledger_id', current.id).eq('user_id', uid));
  loadMembers();
};

// ===== 登入 =====
$('btnLogin').onclick = async () => {
  const email = toLogin($('email').value); if (!email) return toast('請輸入 09 開頭的 10 碼手機號碼');
  await run(sb.auth.signInWithPassword({ email, password: $('pw').value })); render();
};
$('btnSignup').onclick = async () => {
  const email = toLogin($('email').value); if (!email) return toast('請輸入 09 開頭的 10 碼手機號碼');
  if ($('pw').value.length < 6) return toast('密碼至少 6 碼');
  const d = await run(sb.auth.signUp({ email, password: $('pw').value }));
  if (!d.session) toast('註冊失敗：後台仍要求 Email 驗證，請通知 Stanley'); else render();
};
$('pw').onkeydown = e => { if (e.key === 'Enter') $('btnLogin').click(); };
$('btnLogout').onclick = async () => { await sb.auth.signOut(); current = null; show('detail', false); render(); };

$('btnCreate').onclick = async () => {
  const name = $('newName').value.trim(); if (!name) return toast('請輸入帳本名稱');
  const [l] = await run(sb.from('ledgers').insert({ name, type: $('newType').value }).select('id,name,type,owner_id'));
  $('newName').value = ''; store.set('lastLedger', l.id); current = null; await loadLedgers(); toast('已建立「' + name + '」');
};
$('btnInvite').onclick = async () => {
  const email = toLogin($('invEmail').value); if (!email) return toast('請輸入家人的手機號碼');
  const token = await run(sb.rpc('create_invite', { p_ledger: current.id, p_email: email, p_role: $('invRole').value }));
  const link = location.origin + location.pathname + '?invite=' + token;
  $('invLink').textContent = link + '（7 天內有效，傳給家人，用這支手機號碼登入或註冊即可加入）';
  invitePollUntil = Date.now() + 10 * 60 * 1000; loadMembers();
  try { await navigator.clipboard.writeText(link); toast('連結已複製，貼給家人就好'); } catch { toast('請手動複製連結'); }
};
$('btnDelete').onclick = async () => {
  if (!confirm(`確定刪除「${current.name}」？所有帳目會一起刪除。`)) return;
  await run(sb.from('ledgers').delete().eq('id', current.id)); current = null; show('detail', false); loadLedgers();
};
$('btnLeave').onclick = async () => {
  if (!confirm('確定退出這本帳？')) return;
  await run(sb.from('ledger_members').delete().eq('ledger_id', current.id).eq('user_id', me.id));
  current = null; show('detail', false); loadLedgers();
};

// ===== 一句話記帳 =====
const catOpts = (k, sel) => `<option value="">❔ 未分類</option>` + cats.filter(c => c.kind === k)
  .map(c => `<option value="${c.id}"${c.id === sel ? ' selected' : ''}>${esc(c.icon || '')} ${esc(c.name)}</option>`).join('');
function clearNl() { $('nlInput').value = ''; nlItems = []; drawNl(); }
function drawNl() {
  $('nlPreview').innerHTML = nlItems.map((it, i) => `<div class="pv"><span class="tag" style="${it.kind === 'income' ? 'background:#d1fae5;color:#047857' : 'background:#ffe4e6;color:#be123c'}">${it.kind === 'income' ? '收入' : '支出'}</span>
    <div style="flex:1;min-width:0"><div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(it.label)}</div><div class="muted">${it.date === ymd(new Date()) ? '今天' : it.date}</div></div>
    <select data-i="${i}">${catOpts(it.kind, it.categoryId)}</select><span class="amt ${it.kind === 'income' ? 'pos' : 'neg'}">${money(it.amount)}</span></div>`).join('');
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
      occurred_on: it.date, category_id: it.categoryId, note: it.label }))));
    // 使用者改過分類的關鍵字：記住，下次直接用（家庭帳成員共用）
    const learn = nlItems.filter(it => it.categoryId && it.categoryId !== it.guessed && it.keyword && it.keyword.length <= 20)
      .map(it => ({ ledger_id: current.id, keyword: it.keyword, category_id: it.categoryId, updated_at: new Date().toISOString() }));
    if (learn.length) { await run(sb.from('keyword_rules').upsert(learn, { onConflict: 'ledger_id,keyword' }));
      rules = rules.filter(r => !learn.find(x => x.keyword === r.keyword)).concat(learn.map(x => ({ keyword: x.keyword, category_id: x.category_id }))); }
    toast(nlItems.length > 1 ? `已儲存 ${nlItems.length} 筆 ✅` : '已儲存 ✅');
    const d = new Date(nlItems[0].date + 'T00:00:00'); month = new Date(d.getFullYear(), d.getMonth(), 1);
    clearNl(); loadMonth();
  } finally { $('nlSave').disabled = false; }
};

// ===== 詳細輸入 =====
function fillCats() { $('eCat').innerHTML = catOpts(kind); }
function setKind(k) { kind = k; $('kExp').classList.toggle('on', k === 'expense'); $('kInc').classList.toggle('on', k === 'income'); fillCats(); }
$('kExp').onclick = () => setKind('expense');
$('kInc').onclick = () => setKind('income');
$('btnAdd').onclick = async () => {
  const amt = Math.round(Number($('eAmt').value));
  if (!amt || amt <= 0) return toast('請輸入大於 0 的金額');
  await run(sb.from('transactions').insert({ ledger_id: current.id, amount: kind === 'expense' ? -amt : amt,
    occurred_on: $('eDate').value || ymd(new Date()), category_id: $('eCat').value || null, note: $('eNote').value.trim() || null }));
  $('eAmt').value = ''; $('eNote').value = ''; toast('已儲存 ✅');
  const d = new Date($('eDate').value + 'T00:00:00'); if (!isNaN(d)) month = new Date(d.getFullYear(), d.getMonth(), 1);
  loadMonth();
};

// ===== 月份、明細 =====
const step = n => () => { month = new Date(month.getFullYear(), month.getMonth() + n, 1); loadMonth(); if (!$('tabChart').classList.contains('hidden')) loadCharts(); };
['m', 'c', 'l'].forEach(p => { $(p + 'Prev').onclick = step(-1); $(p + 'Next').onclick = step(1); });
let monthSum = [], monthTx = [];
async function loadMonth() {
  if (!current) return;
  const lbl = `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`; ['mLabel', 'cLabel', 'lLabel'].forEach(id => $(id).textContent = lbl);
  const from = ymd(month), to = ymd(new Date(month.getFullYear(), month.getMonth() + 1, 1));
  const [sum, txs] = await Promise.all([
    run(sb.rpc('monthly_summary', { p_ledger: current.id, p_month: from })),
    run(sb.from('transactions').select('id,amount,occurred_on,note,merchant,source,category_id,needs_review,holder')
      .eq('ledger_id', current.id).gte('occurred_on', from).lt('occurred_on', to)
      .order('occurred_on', { ascending: false }).order('created_at', { ascending: false }).limit(500)),
  ]);
  monthSum = sum; monthTx = txs;
  const exp = sum.filter(r => r.kind === 'expense').reduce((a, r) => a + Number(r.total), 0);
  const inc = sum.filter(r => r.kind === 'income').reduce((a, r) => a + Number(r.total), 0);
  $('sumExp').textContent = money(exp); $('sumInc').textContent = money(inc); $('sumNet').textContent = money(inc - exp);
  $('txList').innerHTML = txs.map(t => txRow(t)).join('') || '<li class="empty">這個月還沒有帳目</li>';
  $('recent').innerHTML = txs.slice(0, 5).map(t => txRow(t)).join('') || '<li class="empty">記第一筆吧 ✨</li>';
}
// 一筆帳目的列表項目（明細、最近記錄、分析頁的分類明細共用）；分析頁只看不刪，所以不帶刪除鈕
function txRow(t, withDel = true) {
  const c = cats.find(x => x.id === t.category_id);
  return `<li class="tx"><span class="ic">${esc(c?.icon || '❔')}</span><span class="t"><div>${esc(c?.name || '未分類')}${t.needs_review ? ' <span class="tag warn">待確認</span>' : ''}</div>
      <div class="muted">${t.occurred_on.slice(5).replace('-', '/')}　${esc(t.merchant || t.note || '')}${t.source === 'csv' ? '（發票）' : t.source === 'card' ? `（💳${esc(t.holder || '信用卡')}）` : ''}</div></span>
      <b class="${t.amount < 0 ? 'neg' : 'pos'}">${t.amount < 0 ? '-' : '+'}${money(Math.abs(t.amount))}</b>
      ${withDel && current.canWrite ? `<button data-del="${t.id}" title="刪除">✕</button>` : ''}</li>`;
}
const onDel = async e => {
  const id = e.target.dataset.del; if (!id || !confirm('刪除這筆帳？')) return;
  await run(sb.from('transactions').delete().eq('id', id)); loadMonth();
};
$('txList').onclick = onDel; $('recent').onclick = onDel;

// ===== 圖表（即時，用資料庫現有帳目計算；純 SVG，不需外部套件）=====
async function loadCharts() {
  if (!current) return;
  await loadMonth();
  const exp = monthSum.filter(r => r.kind === 'expense'); const total = exp.reduce((a, r) => a + Number(r.total), 0);
  const R = 52, C = 2 * Math.PI * R; let off = 0;
  const key = r => r.category_id || 'none';   // 未分類支出的 category_id 是 null
  const arcs = exp.map((r, i) => { const len = total ? Number(r.total) / total * C : 0;
    const s = `<circle data-cat="${key(r)}" r="${R}" cx="70" cy="70" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="22" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)" style="cursor:pointer"/>`; off += len; return s; }).join('');
  $('donut').innerHTML = `<svg width="140" height="140" viewBox="0 0 140 140"><circle r="${R}" cx="70" cy="70" fill="none" stroke="#f1f5f9" stroke-width="22"/>${arcs}
    <text x="70" y="66" text-anchor="middle" font-size="12" fill="#64748b">支出</text><text x="70" y="86" text-anchor="middle" font-size="17" font-weight="800" fill="#1e293b">${money(total)}</text></svg>`;
  // 圖例：百分比後面加金額；點一下展開該分類本月的每一筆，再點一下收合（12/1 Stanley 要求）
  if (openCat && !exp.some(r => key(r) === openCat)) openCat = null;   // 換月份後這個分類沒有帳目就收合
  $('legend').innerHTML = exp.length ? exp.map((r, i) => `<li data-cat="${key(r)}" class="${key(r) === openCat ? 'sel' : ''}"><i class="dot" style="background:${COLORS[i % COLORS.length]}"></i><span class="lname">${esc(r.icon || '')} ${esc(r.category)}</span><span class="muted">${total ? Math.round(Number(r.total) / total * 100) : 0}%</span><b class="lamt">${money(r.total)}</b><span class="chev">${key(r) === openCat ? '▾' : '›'}</span></li>`).join('') : '<li class="muted">本月沒有支出</li>';
  renderCatDetail(exp);
  const hs = {}; monthTx.filter(t => t.source === 'card' && t.amount < 0).forEach(t => hs[t.holder || '未標示'] = (hs[t.holder || '未標示'] || 0) - t.amount);
  $('byHolder').innerHTML = Object.keys(hs).length ? Object.entries(hs).map(([h, v]) => `<li class="row"><span style="flex:1">💳 ${esc(h)}</span><b class="neg">${money(v)}</b></li>`).join('')
    : '<li class="muted">本月還沒有信用卡帳單匯入</li>';
  const tr = await run(sb.rpc('monthly_trend', { p_ledger: current.id, p_months: 6 }));
  const max = Math.max(1, ...tr.map(t => Math.max(Number(t.expense), Number(t.income))));
  const W = 320, H = 150, bw = 16, gap = W / tr.length;
  $('trend').innerHTML = `<svg width="100%" viewBox="0 0 ${W} ${H + 24}">` + tr.map((t, i) => {
    const x = i * gap + gap / 2, he = Number(t.expense) / max * H, hi = Number(t.income) / max * H, m = new Date(t.month + 'T00:00:00').getMonth() + 1;
    return `<rect x="${x - bw - 1}" y="${H - he}" width="${bw}" height="${he}" rx="4" fill="#f43f5e"><title>${m} 月支出 ${money(t.expense)}</title></rect>
      <rect x="${x + 1}" y="${H - hi}" width="${bw}" height="${hi}" rx="4" fill="#10b981"><title>${m} 月收入 ${money(t.income)}</title></rect>
      <text x="${x}" y="${H + 17}" text-anchor="middle" font-size="12" fill="#64748b">${m}月</text>`; }).join('') + '</svg>';
}

// 分析頁：點分類（圖例或圓餅）展開本月該分類的每一筆；再點一次收合。只看不刪，資料用已載入的 monthTx，不另外查資料庫
let openCat = null, chartExp = [];
function renderCatDetail(exp = chartExp) {
  chartExp = exp;
  document.querySelectorAll('#legend li[data-cat]').forEach(li => {
    const on = li.dataset.cat === openCat; li.classList.toggle('sel', on); li.querySelector('.chev').textContent = on ? '▾' : '›';
  });
  const box = $('catDetail');
  if (!openCat) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const r = exp.find(x => (x.category_id || 'none') === openCat);
  const list = monthTx.filter(t => t.amount < 0 && (openCat === 'none' ? !t.category_id : t.category_id === openCat));
  box.innerHTML = `<div class="row cat-head"><strong style="flex:1">${esc(r?.icon || '')} ${esc(r?.category || '')} 明細　<span class="muted">${list.length} 筆</span></strong><b class="neg">${money(r?.total || 0)}</b></div>
    <ul>${list.map(t => txRow(t, false)).join('') || '<li class="empty">這個月沒有這個分類的帳目</li>'}</ul>`;
  box.classList.remove('hidden');
}
const toggleCat = e => { const el = e.target.closest('[data-cat]'); if (!el) return; openCat = openCat === el.dataset.cat ? null : el.dataset.cat; renderCatDetail(); };
$('legend').onclick = toggleCat; $('donut').onclick = toggleCat;

// ===== 匯入紀錄＋手動 CSV =====
async function loadImports() {
  if (!current) return;
  const ups = await run(sb.from('statement_uploads').select('holder,status,error,created_at').eq('ledger_id', current.id).order('created_at', { ascending: false }).limit(20));
  const ST = { pending: '⏳ 等待辨識（電腦開機後自動處理）', processing: '🔄 辨識中', done: '✅ 已匯入', failed: '❌ 失敗' };
  $('uploads').innerHTML = ups.map(u => `<li class="row"><span style="flex:1">💳 ${esc(u.holder)}　<span class="muted">${u.created_at.slice(5, 16).replace('T', ' ')}</span></span>
    <span class="tag${u.status === 'failed' ? ' warn' : ''}" title="${esc(u.error || '')}">${ST[u.status] || u.status}</span></li>`).join('');
  const rs = await run(sb.from('import_runs').select('source,period,title,inserted,duplicates,needs_review,created_at').eq('ledger_id', current.id).order('created_at', { ascending: false }).limit(30));
  const icon = { card: '💳', invoice: '🧾', manual_csv: '📄' };
  $('importRuns').innerHTML = rs.map(r => `<li class="tx"><span class="ic">${icon[r.source] || '📥'}</span><span class="t"><div>${esc(r.title)}</div>
    <div class="muted">${r.created_at.slice(0, 10)}　新增 ${r.inserted}・略過 ${r.duplicates}${r.needs_review ? `・<span class="neg">待確認 ${r.needs_review}</span>` : ''}</div></span></li>`).join('')
    || '<li class="empty">還沒有匯入紀錄</li>';
}
// ===== 上傳信用卡帳單：壓縮成最長邊 2400px 的 JPEG 再上傳（辨識夠用，也省流量）=====
$('holderSeg').innerHTML = HOLDERS.map(h => `<button data-h="${esc(h)}"${h === holder ? ' class="on"' : ''}>💳 ${esc(h)}</button>`).join('');
$('holderSeg').onclick = e => { const b = e.target.closest('button'); if (!b) return; holder = b.dataset.h;
  [...$('holderSeg').children].forEach(x => x.classList.toggle('on', x === b)); };
async function toJpeg(file) {
  try {
    const bmp = await createImageBitmap(file); const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  } catch { return file; }   // 解不開就原檔上傳
}
$('billFiles').onchange = async e => {
  const files = [...e.target.files]; if (!files.length) return;
  let ok = 0;
  for (const [i, f] of files.entries()) {
    $('uploadInfo').textContent = `上傳中 ${i + 1}／${files.length}…`;
    const blob = await toJpeg(f), path = `${current.id}/${crypto.randomUUID()}.jpg`;
    const { error } = await sb.storage.from('statements').upload(path, blob, { contentType: 'image/jpeg' });
    if (error) { toast('上傳失敗：' + error.message); continue; }
    await run(sb.from('statement_uploads').insert({ ledger_id: current.id, holder, storage_path: path })); ok++;
  }
  e.target.value = '';
  $('uploadInfo').textContent = `已上傳 ${ok} 張（${holder}）。電腦開機時幾分鐘內會自動辨識；電腦關機時照片先保存，開機後自動處理，完成後會出現在帳目裡。`;
  if (ok) toast(`已上傳 ${ok} 張 📷`); loadImports();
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
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
render();
