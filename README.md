# finance-pwa（我的記帳）

> **2026-12-01 起改成 Stanley 個人使用**：只有一本帳「我的記帳」，沒有家人共享、邀請、成員、持卡人。
> 資料庫端由 `supabase/013_personal_only.sql` 封鎖（邀請 RPC、成員權限、新建／刪除帳本），資料表保留、可還原；測試 `014_personal_only_test.sql` 應為 **15 pass / 0 fail**。
> 信用卡明細改記銀行（`transactions.bank`），由 n8n 的 WF-FIN-1 辨識結果帶入；分析頁「信用卡（依銀行）」。
> **修改帳目（12/1）**：點任一筆帳目（記帳首頁、明細、分析頁分類明細）打開「修改帳目」，可改支出／收入、金額、日期、分類、說明，存檔後解除「待確認」；信用卡／發票帳目改分類會記住商店名稱，下次匯入自動套用。畫面測試 `node dev/ui-mock-test.js`（攔截 Supabase、不連正式資料庫）應為 **30 pass / 0 fail**（手機模擬 `UI_MOBILE=1` 同樣 30/0）。
> **v3 操作改版（12/1，版本 v14）**：首頁以「本月支出」為主；有待確認時首頁出現提示，點一下集中處理；「記一筆」與「修改」共用底部視窗（分類用圖示格、日期有今天／昨天）；帳目列以說明／商店為標題、點一下修改，刪除移到視窗內；明細依日期分組、可搜尋與篩選（支出／收入／待確認／信用卡／發票），右下角 ＋ 記一筆；分析頁加「比上個月」；匯入頁失敗原因直接顯示。截圖：`node dev/ui-shots.js [資料夾]`（假資料）。
> **改版規則**：app.js 的 APP_VERSION、version.json、sw.js 快取名稱、index.html／app.js 的 `?v=` 一起改，ui-mock-test 會檢查。
> **發票照片上傳（12/2，版本 v15）**：「匯入」分頁有「拍信用卡帳單」「拍發票」兩個按鈕（statement_uploads.kind＝card／invoice）；n8n WF-FIN-1 依種類用不同提示詞，發票走 `import_invoice_photo`（017，測試 018 共 9/0）：以發票號碼去重（和 CSV 匯入共用，同一張不會重複），金額以總計為準、品項寫進品項表，來源 source＝ocr。ui-mock-test 33 項、test-wffin 29 項。
> **計算機（12/25，版本 v28）**：金額欄可直接輸入算式（＋－×÷、括號、%），即時顯示結果，下方有運算按鍵；一句話記帳也可寫「便當 85*2」。四捨五入到元，只存結果、不存算式。純前端，不需改資料庫。`node dev/nl-parse.test.mjs` 應為 **55 pass / 0 fail**。
> **專案（12/25，版本 v27）**：分類以外的標籤，例「台東之旅」。首頁「專案」選了之後，新記的帳目自動帶入；修改視窗可改專案或新增；分析頁「專案花費」列出跨月份合計與明細；「我的」可改名、結束、恢復。照樣計入每月統計，匯入的帳目預設不分專案。資料庫 `supabase/024_projects.sql`（可重複執行），測試 `025_projects_test.sql` 應為 **10 pass / 0 fail**。**先執行 024，再合併前端**，順序反了 App 會讀不到帳目。
> 下方 G1～v2.1 的「共用帳、邀請、viewer／editor、持卡人」說明是歷史紀錄，002／008／010 裡用一般使用者建帳本或邀請的測試在 013 之後不再適用。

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

## v2（2026-12-01）：淺色手機版、一句話記帳、圖表、家庭帳、匯入頁

1. Supabase SQL Editor 依序執行 `supabase/007_v2.sql`（可重複執行）、`supabase/008_v2_test.sql`，後者應為 **25 pass / 0 fail**。
   之後重跑 002／004／006 應分別為 33／14／18 pass、0 fail（002 第 02 項已改成 12 個預設分類）。
2. 一句話記帳解析器：`node dev/nl-parse.test.mjs` 應為 16 pass / 0 fail。
3. 前端檔案：index.html、app.js、nl-parse.js、sw.js（快取 v7）、manifest.webmanifest、icon.svg。
4. n8n 每月匯入（信用卡帳單、電子發票）用 service role 寫 `ledger.transactions`（source＝card／csv，不確定的標 needs_review＝true）
   與 `ledger.import_runs`（source＝card／invoice），手機「匯入」分頁即可看到。

## v2.1（2026-12-01）：信用卡帳單上傳＋營運看板

1. 007 之後執行 `supabase/009_card.sql`（建立私有 bucket「statements」、上傳紀錄表、持卡人欄位、匯入與看板 RPC），再執行 `supabase/010_card_test.sql`，應為 **28 pass / 0 fail**。
2. App「匯入」分頁可上傳帳單照片／截圖（選持卡人）；圖片只能上傳、不能從 App 讀回。
3. 筆電批次辨識：`local/card-import.mjs`（`--self-test` 應為 15 pass / 0 fail；`--dry-run --show` 只辨識不匯入）。由 n8n 在批次窗口呼叫，需要 Ollama 視覺模型（預設 qwen2.5vl:7b）。
4. Command Center 營運看板：`local/cc-finance.js`（server.js 引用，提供 /api/finance/daily）＋ `local/cc-finance-widget.html`（貼進營運看板）。
   金鑰只放筆電 .env：FIN_SUPABASE_URL、FIN_SERVICE_KEY、FIN_LEDGER_ID。記帳資料不寫進 Notion。
