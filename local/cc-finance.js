// Command Center 營運看板「我的記帳」資料來源（佇列 44.5）。由筆電 server.js 引用，不放進瀏覽器。
// 只回彙總數字，不含商店與備註。資料不寫進 Notion。
//   financeDaily()：今日、本月、近 31 天每日（本月分析要含 1 號）、本月分類前 8、待確認、待辨識（RPC dashboard_daily）
//   financeYear()：本年度累計、去年同期、每月對照、分類今年 vs 去年同期（RPC dashboard_year，011）
// 環境變數（C:\AI_Agent\...\Runtime\.env）：FIN_SUPABASE_URL、FIN_SERVICE_KEY、FIN_LEDGER_ID（帳本 id）
// server.js 的接法：
//   const { financeDaily, financeYear } = require('./cc-finance.js');
//   // GET /api/finance/daily → res.json(await financeDaily())；GET /api/finance/year → res.json(await financeYear())
'use strict';
const cache = {};
async function rpc(name, args, maxAgeMs = 60_000) {
  const { FIN_SUPABASE_URL: url, FIN_SERVICE_KEY: key, FIN_LEDGER_ID: ledger } = process.env;
  if (!url || !key || !ledger) return { error: '尚未設定 FIN_SUPABASE_URL／FIN_SERVICE_KEY／FIN_LEDGER_ID' };
  const c = cache[name];
  if (c && Date.now() - c.at < maxAgeMs) return c.data;   // Supabase 免費方案：即時，但 1 分鐘內重複開啟用快取
  const r = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Content-Profile': 'ledger', 'Accept-Profile': 'ledger' },
    body: JSON.stringify({ p_ledger: ledger, ...args }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) return { error: `記帳資料讀取失敗（${r.status}）` };
  const data = await r.json();
  cache[name] = { at: Date.now(), data };
  return data;
}
const financeDaily = ({ days = 31 } = {}) => rpc('dashboard_daily', { p_days: days });
const financeYear = () => rpc('dashboard_year', {});
module.exports = { financeDaily, financeYear };
