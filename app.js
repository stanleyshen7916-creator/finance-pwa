import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { parseInvoiceCsv } from './invoice-import.js';

const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.APP_CONFIG;
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { db: { schema: 'ledger' } });
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROLE = { owner: '擁有者', editor: '可記帳', viewer: '只能看' };
let me = null, current = null, parsed = null, cats = [], kind = 'expense';
let invitePollUntil = 0;   // 送出邀請後 10 分鐘內，每 20 秒重新讀成員清單
let month = new Date(); month.setDate(1);
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const money = n => Number(n).toLocaleString('zh-TW');
// 家人用（12/1 Stanley 決定）：手機號碼＋密碼登入，不發簡訊、不寄信。
// 手機號碼在後台存成 <號碼>@family.example.com（保留網域，不會寄出任何信）；含 @ 的輸入照舊當 Email（舊帳號、測試帳號）。
const PHONE_DOMAIN = '@family.example.com';
function toLogin(v) {
  v = String(v || '').trim(); if (v.includes('@')) return v.toLowerCase();
  let d = v.replace(/\D/g, ''); if (d.startsWith('8869')) d = '0' + d.slice(3);
  return /^09\d{8}$/.test(d) ? d + PHONE_DOMAIN : '';
}
const shown = e => String(e || '').replace(PHONE_DOMAIN, '');

function toast(t) { const m = $('msg'); m.textContent = t; m.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => m.style.display = 'none', 3500); }
function show(id, on) { $(id).classList.toggle('hidden', !on); }
async function run(p) { const { data, error } = await p; if (error) { toast(error.message); throw error; } return data; }

// 邀請連結：?invite=<token>，登入後自動接受
const params = new URLSearchParams(location.search);
if (params.get('invite')) { sessionStorage.setItem('invite', params.get('invite')); history.replaceState(null, '', location.pathname); }

async function acceptPendingInvite() {
  const t = sessionStorage.getItem('invite'); if (!t) return;
  sessionStorage.removeItem('invite');
  const { error } = await sb.rpc('accept_invite', { p_token: t });
  toast(error ? '邀請無法使用：' + error.message : '已加入共用帳');
}

async function render() {
  const { data: { session } } = await sb.auth.getSession();
  me = session?.user ?? null;
  $('who').textContent = me ? shown(me.email) : '';
  show('auth', !me); show('home', !!me);
  $('inviteHint').textContent = sessionStorage.getItem('invite') ? '你收到一個共用帳邀請，請用受邀的手機號碼登入或註冊。' : '';
  if (!me) return;
  await acceptPendingInvite();
  await loadLedgers();
}

async function loadLedgers(reopen = true) {
  const ls = await run(sb.from('ledgers').select('id,name,type,owner_id').order('created_at'));
  $('ledgers').innerHTML = ls.length ? ls.map(l =>
    `<li class="row" data-id="${l.id}"><span style="flex:1">${esc(l.name)}</span><span class="tag">${l.type === 'shared' ? '共用' : '個人'}</span><button class="ghost" data-open="${l.id}">開啟</button></li>`
  ).join('') : '<li class="muted">還沒有帳本，先建立一本。</li>';
  if (current && !ls.find(l => l.id === current.id)) { current = null; show('detail', false); }
  else if (current && reopen) openLedger(ls.find(l => l.id === current.id));
  $('ledgers').onclick = e => { const id = e.target.dataset.open; if (id) openLedger(ls.find(l => l.id === id)); };
}

async function openLedger(l) {
  current = l;
  const role = await run(sb.rpc('my_role', { p_ledger: l.id }));
  current.role = role;
  $('dName').textContent = l.name; $('dRole').textContent = ROLE[role] || role; $('dType').textContent = l.type === 'shared' ? '共用帳' : '個人帳';
  show('inviteBox', role === 'owner' && l.type === 'shared'); $('invLink').textContent = '';
  show('btnDelete', role === 'owner'); show('btnLeave', role !== 'owner');
  const canWrite = role === 'owner' || role === 'editor';
  show('entryBox', canWrite); current.canWrite = canWrite;
  cats = await run(sb.from('categories').select('id,name,kind,icon,sort').eq('ledger_id', l.id).order('sort'));
  fillCats(); $('eDate').value = ymd(new Date());
  loadMonth();
  show('importBox', canWrite); $('importInfo').textContent = ''; $('csvFile').value = ''; $('btnImport').disabled = true; parsed = null;
  await loadMembers();
  show('detail', true);
}

// 成員清單：開帳本、切回頁面、邀請後輪詢時都會重新讀取（44.2）
async function loadMembers() {
  if (!current) return;
  const l = current, role = current.role;
  const ms = await run(sb.rpc('list_members', { p_ledger: l.id }));
  if (current !== l) return;   // 讀取期間已切換帳本
  $('members').innerHTML = ms.map(m => {
    const ctl = role === 'owner' && m.role !== 'owner'
      ? `<select data-role="${m.user_id}"><option value="viewer"${m.role === 'viewer' ? ' selected' : ''}>只能看</option><option value="editor"${m.role === 'editor' ? ' selected' : ''}>可記帳</option></select><button class="danger" data-rm="${m.user_id}">移除</button>`
      : `<span class="tag">${ROLE[m.role]}</span>`;
    return `<li class="row"><span style="flex:1">${esc(shown(m.email))}${m.user_id === me.id ? '（我）' : ''}</span>${ctl}</li>`;
  }).join('');
}

// 切回頁面時：帳本列表、我的權限、成員清單都重新讀；權限變了才整頁重開，避免清掉正在輸入的內容
async function refreshCurrent() {
  if (!me) return;
  await loadLedgers(false);
  if (!current) return;
  const role = await run(sb.rpc('my_role', { p_ledger: current.id }));
  if (role !== current.role) { toast('你在這本帳的權限已變更'); return openLedger(current); }
  await loadMembers();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshCurrent().catch(() => {}); });
setInterval(() => {
  if (Date.now() < invitePollUntil && document.visibilityState === 'visible') loadMembers().catch(() => {});
}, 20000);

$('members').onchange = async e => {
  const uid = e.target.dataset.role; if (!uid) return;
  await run(sb.from('ledger_members').update({ role: e.target.value }).eq('ledger_id', current.id).eq('user_id', uid));
  toast('已更新權限'); loadMembers();
};
$('members').onclick = async e => {
  const uid = e.target.dataset.rm; if (!uid || !confirm('確定移除這位成員？')) return;
  await run(sb.from('ledger_members').delete().eq('ledger_id', current.id).eq('user_id', uid));
  openLedger(current);
};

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
$('btnLogout').onclick = async () => { await sb.auth.signOut(); current = null; show('detail', false); render(); };

$('btnCreate').onclick = async () => {
  const name = $('newName').value.trim(); if (!name) return toast('請輸入帳本名稱');
  await run(sb.from('ledgers').insert({ name, type: $('newType').value }));
  $('newName').value = ''; loadLedgers();
};
$('btnInvite').onclick = async () => {
  const email = toLogin($('invEmail').value); if (!email) return toast('請輸入家人的手機號碼');
  const token = await run(sb.rpc('create_invite', { p_ledger: current.id, p_email: email, p_role: $('invRole').value }));
  const link = location.origin + location.pathname + '?invite=' + token;
  $('invLink').textContent = link + '（7 天內有效，傳給家人，用這支手機號碼登入或註冊即可加入）';
  invitePollUntil = Date.now() + 10 * 60 * 1000; loadMembers();
  try { await navigator.clipboard.writeText(link); toast('連結已複製'); } catch { toast('請手動複製連結'); }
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

$('csvFile').onchange = async e => {
  const file = e.target.files[0]; parsed = null; $('btnImport').disabled = true; if (!file) return;
  try {
    parsed = parseInvoiceCsv(await file.text());
    const sum = parsed.invoices.reduce((s, i) => s + i.total, 0);
    const cats = {}; parsed.invoices.forEach(i => cats[i.category] = (cats[i.category] || 0) + i.total);
    const sk = parsed.skipped;
    $('importInfo').textContent = `共 ${parsed.invoices.length} 張發票、合計 ${sum.toLocaleString()} 元｜` +
      Object.entries(cats).map(([k, v]) => `${k} ${v.toLocaleString()}`).join('、') +
      `｜略過：作廢 ${sk.voided}、遮號 ${sk.masked}、格式不符 ${sk.bad}`;
    $('btnImport').disabled = parsed.invoices.length === 0;
  } catch (err) { $('importInfo').textContent = err.message; }
};
$('btnImport').onclick = async () => {
  if (!parsed) return; $('btnImport').disabled = true;
  const list = parsed.invoices.map(({ total, ...inv }) => inv);
  const tot = { inserted: 0, duplicates: 0, zero_total: 0 };
  for (let i = 0; i < list.length; i += 200) {          // 分批送出，避免單次請求過大
    const r = await run(sb.rpc('import_invoices', { p_ledger: current.id, p_invoices: list.slice(i, i + 200) }));
    for (const k in tot) tot[k] += r[k] || 0;
  }
  $('importInfo').textContent = `完成：新增 ${tot.inserted} 筆、已存在略過 ${tot.duplicates} 筆、金額為 0 略過 ${tot.zero_total} 筆`;
  parsed = null; $('csvFile').value = ''; loadMonth();
};

function fillCats() {
  $('eCat').innerHTML = cats.filter(c => c.kind === kind).map(c => `<option value="${c.id}">${esc(c.icon || '')} ${esc(c.name)}</option>`).join('');
}
function setKind(k) { kind = k; $('kExp').classList.toggle('on', k === 'expense'); $('kInc').classList.toggle('on', k === 'income'); fillCats(); }
$('kExp').onclick = () => setKind('expense');
$('kInc').onclick = () => setKind('income');
$('btnAdd').onclick = async () => {
  const amt = Math.round(Number($('eAmt').value));
  if (!amt || amt <= 0) return toast('請輸入大於 0 的金額');
  await run(sb.from('transactions').insert({ ledger_id: current.id, amount: kind === 'expense' ? -amt : amt,
    occurred_on: $('eDate').value || ymd(new Date()), category_id: $('eCat').value || null, note: $('eNote').value.trim() || null }));
  $('eAmt').value = ''; $('eNote').value = ''; toast('已儲存');
  const d = new Date($('eDate').value); if (!isNaN(d)) { month = new Date(d.getFullYear(), d.getMonth(), 1); }
  loadMonth();
};
$('mPrev').onclick = () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); loadMonth(); };
$('mNext').onclick = () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); loadMonth(); };

async function loadMonth() {
  if (!current) return;
  $('mLabel').textContent = `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`;
  const from = ymd(month), to = ymd(new Date(month.getFullYear(), month.getMonth() + 1, 1));
  const [sum, txs] = await Promise.all([
    run(sb.rpc('monthly_summary', { p_ledger: current.id, p_month: from })),
    run(sb.from('transactions').select('id,amount,occurred_on,note,merchant,source,category_id')
      .eq('ledger_id', current.id).gte('occurred_on', from).lt('occurred_on', to)
      .order('occurred_on', { ascending: false }).order('created_at', { ascending: false }).limit(500)),
  ]);
  const exp = sum.filter(r => r.kind === 'expense').reduce((a, r) => a + Number(r.total), 0);
  const inc = sum.filter(r => r.kind === 'income').reduce((a, r) => a + Number(r.total), 0);
  $('sumExp').textContent = money(exp); $('sumInc').textContent = money(inc);
  $('sumNet').textContent = money(inc - exp); $('sumNet').className = inc - exp < 0 ? 'neg' : 'pos';
  const maxExp = Math.max(1, ...sum.filter(r => r.kind === 'expense').map(r => Number(r.total)));
  $('report').innerHTML = sum.length ? sum.map(r => `<li><div class="row"><span style="flex:1">${esc(r.icon || '')} ${esc(r.category)} <span class="muted">${r.tx_count} 筆</span></span>
      <b class="${r.kind === 'expense' ? 'neg' : 'pos'}">${money(r.total)}</b></div>
      ${r.kind === 'expense' ? `<div class="bar" style="width:${Math.round(Number(r.total) / maxExp * 100)}%"></div>` : ''}</li>`).join('')
    : '<li class="muted">這個月還沒有帳目。</li>';
  const catName = id => { const c = cats.find(x => x.id === id); return c ? `${c.icon || ''} ${c.name}` : '未分類'; };
  $('txList').innerHTML = txs.map(t => `<li class="row"><span class="muted" style="width:44px">${t.occurred_on.slice(5).replace('-', '/')}</span>
      <span style="flex:1">${esc(catName(t.category_id))}<br><span class="muted">${esc(t.merchant || t.note || '')}${t.source === 'csv' ? '（發票）' : ''}</span></span>
      <b class="${t.amount < 0 ? 'neg' : 'pos'}">${money(Math.abs(t.amount))}</b>
      ${current.canWrite ? `<button class="ghost" data-del="${t.id}" title="刪除">✕</button>` : ''}</li>`).join('') || '<li class="muted">—</li>';
}
$('txList').onclick = async e => {
  const id = e.target.dataset.del; if (!id || !confirm('刪除這筆帳？')) return;
  await run(sb.from('transactions').delete().eq('id', id)); loadMonth();
};

sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') render(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
render();
