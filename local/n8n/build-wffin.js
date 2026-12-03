'use strict';
// 產生 WF-FIN-1.json（在 n8n 介面「Import from File」匯入）：信用卡帳單照片辨識（2026-12-01，Stanley 指定改用 n8n）。
// 每 5 分鐘：把逾時的「辨識中」放回待辨識 → 檢查本機 Ollama → 取下一張待辨識（同時只處理一張）→ 標記辨識中 → 讀分類 →
// 下載圖片 → Ollama 視覺模型辨識（本機，不用 Claude token）→ 整理 → import_card_lines → 刪除圖片；任何一步失敗就標記 failed。
// 電腦關機時：手機上傳的照片留在 Supabase（狀態「待辨識」），開機後 n8n 起來就會依序處理。
// 用法：node build-wffin.js <Supabase 憑證 id> [n8n 上的 workflow id（重匯時覆蓋同一個）]   （憑證類型 Supabase API，名稱「Finance Supabase（service）」，由 Stanley 在 n8n 建立）
const fs = require('fs'); const path = require('path');
const CRED_ID = process.argv[2] || 'REPLACE_WITH_CREDENTIAL_ID';
const SUPA = 'https://kvffithbxqstrpbausbo.supabase.co';
const OLLAMA = 'http://host.docker.internal:11435';
const MODEL = 'qwen2.5vl:7b';
const STALE_MIN = 20;
const LOGIC = fs.readFileSync(path.join(__dirname, 'fin-card-logic.js'), 'utf8');
const cred = { supabaseApi: { id: CRED_ID, name: 'Finance Supabase（service）' } };
const id = (n) => `f1a2b3c4-0f1a-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ledgerHeaders = (extra = []) => ({ parameters: [{ name: 'Accept-Profile', value: 'ledger' }, { name: 'Content-Profile', value: 'ledger' }, ...extra] });
const supa = (n, name, method, url, pos, more = {}, extra = {}) => ({
  parameters: { method, url, authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
    sendHeaders: true, headerParameters: ledgerHeaders(more.headers || []),
    ...(more.body ? { sendBody: true, specifyBody: 'json', jsonBody: more.body } : {}),
    options: { timeout: more.timeout || 30000, ...(more.file ? { response: { response: { responseFormat: 'file' } } } : {}) } },
  id: id(n), name, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: pos, credentials: cred, ...extra,
});
const code = (n, name, js, pos, mode) => ({ parameters: { ...(mode ? { mode } : {}), jsCode: js }, id: id(n), name, type: 'n8n-nodes-base.code', typeVersion: 2, position: pos });
const withLogic = (js) => `${LOGIC}\n// ---- 本節點 ----\n${js}`;
const CLAIMED = `$('已取得這張？').first().json`;

const nodes = [
  { parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 5 }] } }, id: id(1), name: '每 5 分鐘', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [0, 0] },
  { parameters: { inputSource: 'passthrough' }, id: id(18), name: '手動或其他流程呼叫', type: 'n8n-nodes-base.executeWorkflowTrigger', typeVersion: 1.1, position: [0, 200] },
  supa(2, '逾時的辨識中放回待辨識', 'PATCH',
    `={{ '${SUPA}/rest/v1/statement_uploads?status=eq.processing&or=(processed_at.is.null,processed_at.lt.' + encodeURIComponent($now.minus({ minutes: ${STALE_MIN} }).toUTC().toISO()) + ')' }}`,
    [220, 0], { headers: [{ name: 'Prefer', value: 'return=minimal' }], body: JSON.stringify({ status: 'pending' }) }, { alwaysOutputData: true }),
  { parameters: { url: `${OLLAMA}/api/tags`, options: { timeout: 10000 } }, id: id(3), name: '檢查 Ollama', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [440, 0], onError: 'continueRegularOutput', alwaysOutputData: true },
  supa(4, '讀待辨識清單', 'GET', `${SUPA}/rest/v1/statement_uploads?status=in.(pending,processing)&order=created_at&limit=50&select=id,ledger_id,holder,storage_path,status,kind,retries`,
    [660, 0], {}, { alwaysOutputData: true }),
  code(5, '挑下一張', withLogic(`const h = $('檢查 Ollama').first().json || {};
const ollamaOk = !h.error && Array.isArray(h.models) && h.models.some(m => String(m.name || m.model || '').startsWith('${MODEL}'));
const r = pickNext($input.all().map(i => i.json), ollamaOk);
return r.next ? [{ json: r.next }] : [];`), [880, 0], 'runOnceForAllItems'),
  supa(6, '標記辨識中', 'PATCH', `={{ '${SUPA}/rest/v1/statement_uploads?id=eq.' + $json.id + '&status=eq.pending' }}`,
    [1100, 0], { headers: [{ name: 'Prefer', value: 'return=representation' }], body: `={{ JSON.stringify({ status: 'processing', processed_at: $now.toUTC().toISO(), error: null }) }}` }, { alwaysOutputData: true }),
  code(7, '已取得這張？', `const rows = $input.all().map(i => i.json).filter(r => r && r.id);
// 被別的執行搶走就停
return rows.length ? [{ json: rows[0] }] : [];`, [1320, 0], 'runOnceForAllItems'),
  supa(8, '讀分類', 'GET', `={{ '${SUPA}/rest/v1/categories?ledger_id=eq.' + $json.ledger_id + '&kind=eq.expense&select=name&order=sort' }}`, [1540, 0], {}, { alwaysOutputData: true }),
  code(9, '分類清單', `return [{ json: { categories: $input.all().map(i => i.json.name).filter(Boolean) } }];`, [1760, 0], 'runOnceForAllItems'),
  supa(10, '下載圖片', 'GET', `={{ '${SUPA}/storage/v1/object/statements/' + ${CLAIMED}.storage_path }}`, [1980, 0], { file: true, timeout: 60000 }, { onError: 'continueErrorOutput' }),
  code(11, '組辨識請求', withLogic(`const buf = await this.helpers.getBinaryDataBuffer(0, 'data');
const cats = $('分類清單').first().json.categories;
const kind = ${CLAIMED}.kind || 'card';
return [{ json: { body: { model: '${MODEL}', stream: false, format: 'json', options: { temperature: 0 }, keep_alive: '5m',
  messages: [{ role: 'user', content: buildPrompt(cats, kind), images: [buf.toString('base64')] }] } } }];`), [2200, -100], 'runOnceForAllItems'),
  { parameters: { method: 'POST', url: `${OLLAMA}/api/chat`, sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.body) }}', options: { timeout: 900000 } },
    id: id(12), name: 'Ollama 視覺辨識', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [2420, -100], onError: 'continueErrorOutput' },
  code(13, '整理明細', withLogic(`const u = ${CLAIMED};
const kind = u.kind || 'card';
const r = parseOllama($input.first().json, $('分類清單').first().json.categories, new Date(), kind);
if (r.error) return [{ json: { ok: false, error: r.error } }];
// 發票照片 → import_invoice_photo；信用卡帳單 → import_card_lines
if (kind === 'invoice') return [{ json: { ok: true, rpc: 'import_invoice_photo', body: { p_upload: u.id, p_invoices: r.invoices } } }];
return [{ json: { ok: true, rpc: 'import_card_lines', body: { p_upload: u.id, p_lines: r.lines, p_bank: r.bank || null, p_title: (r.bank ? r.bank + ' ' : '') + '信用卡帳單' }, note: reconcileNote(r) } }];`), [2640, -100], 'runOnceForAllItems'),
  { parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{ id: 'c1a2b3c4-0f1a-4000-8000-000000000001', leftValue: '={{ $json.ok }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} },
    id: id(14), name: '有明細？', type: 'n8n-nodes-base.if', typeVersion: 2.2, position: [2860, -100] },
  supa(15, '匯入明細', 'POST', `={{ '${SUPA}/rest/v1/rpc/' + $json.rpc }}`, [3080, -200], { body: '={{ JSON.stringify($json.body) }}', timeout: 60000 }, { onError: 'continueErrorOutput' }),
  // 自動對帳（不用 AI、不耗 token）：把對帳結果寫進 import_runs.note，App 匯入分頁會顯示；失敗不影響後面的刪除圖片
  supa(19, '寫對帳備註', 'PATCH', `={{ '${SUPA}/rest/v1/import_runs?id=eq.' + ($('匯入明細').first().json.import_run_id || '00000000-0000-0000-0000-000000000000') }}`, [3190, -260],
    { headers: [{ name: 'Prefer', value: 'return=minimal' }], body: `={{ JSON.stringify({ note: String($('整理明細').first().json.note || '').slice(0, 300) || null }) }}` }, { onError: 'continueRegularOutput' }),
  supa(16, '刪除圖片', 'DELETE', `={{ '${SUPA}/storage/v1/object/statements/' + ${CLAIMED}.storage_path }}`, [3300, -260], {}, { onError: 'continueRegularOutput' }),
  supa(17, '標記失敗', 'PATCH', `={{ '${SUPA}/rest/v1/statement_uploads?id=eq.' + ${CLAIMED}.id + '&status=eq.processing' }}`, [3300, 120],
    { headers: [{ name: 'Prefer', value: 'return=minimal' }],
      body: `={{ ($prevNode.name === 'Ollama 視覺辨識' && /timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED/i.test(String(($json.error && $json.error.message) || $json.error || ''))) ? (((${CLAIMED}.retries || 0) + 1 >= 3) ? JSON.stringify({ status: 'failed', retries: (${CLAIMED}.retries || 0) + 1, error: ('本機辨識連續逾時 3 次（Ollama 太忙或沒回應）。原圖還在，可改回待辨識重跑').slice(0, 200) }) : JSON.stringify({ status: 'pending', retries: (${CLAIMED}.retries || 0) + 1, error: null })) : JSON.stringify({ status: 'failed', error: (($prevNode.name === '下載圖片' ? '下載圖片失敗（圖片不存在或已刪除）：' : $prevNode.name === 'Ollama 視覺辨識' ? '本機辨識失敗（Ollama）：' : $prevNode.name === '匯入明細' ? '匯入帳本失敗：' : '') + String(typeof $json.error === 'string' ? $json.error : (($json.error && $json.error.message) || 'n8n 處理失敗'))).slice(0, 200) }) }}` }),  // Ollama 逾時／連不上＝暫時狀況（排隊或模型換入），放回待辨識下次再試；其他錯誤仍標失敗
];
const to = (node) => ({ node, type: 'main', index: 0 });
const connections = {
  '每 5 分鐘': { main: [[to('逾時的辨識中放回待辨識')]] },
  '手動或其他流程呼叫': { main: [[to('逾時的辨識中放回待辨識')]] },   // 測試用：n8n execute --id=... 需要這個起點
  '逾時的辨識中放回待辨識': { main: [[to('檢查 Ollama')]] },
  '檢查 Ollama': { main: [[to('讀待辨識清單')]] },
  '讀待辨識清單': { main: [[to('挑下一張')]] },
  '挑下一張': { main: [[to('標記辨識中')]] },
  '標記辨識中': { main: [[to('已取得這張？')]] },
  '已取得這張？': { main: [[to('讀分類')]] },
  '讀分類': { main: [[to('分類清單')]] },
  '分類清單': { main: [[to('下載圖片')]] },
  '下載圖片': { main: [[to('組辨識請求')], [to('標記失敗')]] },
  '組辨識請求': { main: [[to('Ollama 視覺辨識')]] },
  'Ollama 視覺辨識': { main: [[to('整理明細')], [to('標記失敗')]] },
  '整理明細': { main: [[to('有明細？')]] },
  '有明細？': { main: [[to('匯入明細')], [to('標記失敗')]] },
  '匯入明細': { main: [[to('寫對帳備註')], [to('標記失敗')]] },
  '寫對帳備註': { main: [[to('刪除圖片')]] },
};
const wf = { ...(process.argv[3] ? { id: process.argv[3] } : {}), name: 'WF-FIN-1 信用卡帳單照片辨識（Supabase → 本機 Ollama → 匯入）', nodes, connections,
  settings: { executionOrder: 'v1', timezone: 'Asia/Taipei', saveDataSuccessExecution: 'none', saveDataErrorExecution: 'all', saveManualExecutions: true } };
const out = path.join(__dirname, 'WF-FIN-1.json');
fs.writeFileSync(out, JSON.stringify(wf, null, 2));
console.log(`寫出 ${out}（${nodes.length} 個節點，憑證 id ${CRED_ID === 'REPLACE_WITH_CREDENTIAL_ID' ? '尚未指定' : CRED_ID}）`);
