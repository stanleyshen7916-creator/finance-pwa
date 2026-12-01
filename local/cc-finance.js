// Command Center 營運看板「家庭記帳」資料來源（佇列 44.5）。由筆電 server.js 引用，不放進瀏覽器。
// 只回彙總數字（今日、本月、近 30 天每日、分類前 8 名、待確認、待辨識），不含商店與備註。資料不寫進 Notion。
// 環境變數（C:\AI_Agent\...\Runtime\.env）：FIN_SUPABASE_URL、FIN_SERVICE_KEY、FIN_LEDGER_ID（家庭帳的 id）
// server.js 的接法（依現有路由寫法調整）：
//   const { financeDaily } = require('./cc-finance.js');
//   // GET /api/finance/daily → res.json(await financeDaily())
'use strict';
let cache = { at: 0, data: null };
async function financeDaily({ days = 30, maxAgeMs = 60_000 } = {}) {
  const { FIN_SUPABASE_URL: url, FIN_SERVICE_KEY: key, FIN_LEDGER_ID: ledger } = process.env;
  if (!url || !key || !ledger) return { error: '尚未設定 FIN_SUPABASE_URL／FIN_SERVICE_KEY／FIN_LEDGER_ID' };
  if (cache.data && Date.now() - cache.at < maxAgeMs) return cache.data;   // Supabase 免費方案：即時，但 1 分鐘內重複開啟用快取
  const r = await fetch(`${url}/rest/v1/rpc/dashboard_daily`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Content-Profile': 'ledger', 'Accept-Profile': 'ledger' },
    body: JSON.stringify({ p_ledger: ledger, p_days: days }),
  });
  if (!r.ok) return { error: `記帳資料讀取失敗（${r.status}）` };
  cache = { at: Date.now(), data: await r.json() };
  return cache.data;
}
module.exports = { financeDaily };
