# finance-pwa（記帳軟體 G1＋G2＋G3）

| 檔案 | 說明 |
|---|---|
| supabase/001_schema.sql | ledger schema：5 張表、身分判斷函式、邀請 RPC、RLS、權限 |
| supabase/002_rls_test.sql | RLS 自動測試 33 項，整段在交易內執行、最後 rollback，不留資料 |
| supabase/003_g2_invoice_import.sql | G2：品項明細表、賣方欄位、發票匯入 RPC（同號不重複、viewer 不能匯入） |
| supabase/004_g2_import_test.sql | G2 匯入測試 14 項（虛構資料，最後 rollback） |
| supabase/005_g3_report.sql | G3：月報 RPC（依分類加總支出／收入） |
| supabase/006_g3_report_test.sql | G3 測試 18 項（記帳、修改、刪除、月報、權限） |
| invoice-import.js | 發票 CSV 解析＋自動分類（在瀏覽器執行） |
| dev/invoice-import.test.mjs | 解析器測試 14 項：`node dev/invoice-import.test.mjs` |
| dev/00_supabase_stub.sql | 只在沙盒用的 Supabase 模擬，**不要**在 Supabase 執行 |
| index.html / app.js / config.js / sw.js / manifest.webmanifest / icon.svg | PWA 前端：登入、帳本、記一筆、月報、帳目列表、發票匯入、共用帳邀請、成員管理 |

## 部署（執行者：desktop Claude）
1. Supabase 專案 stock-analysis-system 改名 stanley-finance（網址與金鑰不變）。
2. SQL Editor 依序執行 001_schema.sql → 002_rls_test.sql（應 **33 pass / 0 fail**）→ 003_g2_invoice_import.sql → 004_g2_import_test.sql（應 **14 pass / 0 fail**）→ 005_g3_report.sql → 006_g3_report_test.sql（應 **18 pass / 0 fail**）。
3. Project Settings → API → Exposed schemas 加入 `ledger`。
4. config.js 填 Project URL 與 anon key（不可用 service_role key）。
5. GitHub 主帳號建公開 repo `finance-pwa`，推送，Pages 設 main / root。
6. Authentication → URL Configuration：Site URL 與 Redirect URLs 加入 `https://stanleyshen7916-creator.github.io/finance-pwa/`。
7. Playwright 實測：註冊 2 個測試帳號 → A 建共用帳 → 邀請 B（viewer）→ B 開連結登入後加入 → B 無法記帳 → A 升 B 為 editor。測完刪除測試帳號。
8. 股票儀表板抽查一次，確認沒受影響。

沙盒驗證（cloud-A 2026-11-30，PostgreSQL 16）：G1 33 pass / 0 fail、G2 匯入 14 pass / 0 fail、G3 月報 18 pass / 0 fail、解析器 14 pass / 0 fail、畫面流程 Playwright（假 Supabase）11 pass / 0 fail；故意弱化 2 條規則後，測試正確抓出 5 項 FAIL。
