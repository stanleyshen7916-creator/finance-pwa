# 正式站 Playwright 實測（dev/e2e）

12/1 起記帳軟體改成**個人使用**（只有一本帳，沒有共享、邀請、成員、持卡人；資料庫端由 013_personal_only.sql 封鎖）。
實測用一個**專用測試帳號**：登入（確認沒有註冊／邀請／切換帳本）→ 記支出與收入並核對月報 → 匯入虛構發票 CSV 兩次（第二次應全部「已存在略過」）→ 分析頁圖表與分類明細 → 信用卡依銀行統計。

發票資料是虛構的（取自 `dev/invoice-import.test.mjs`），**不可**改用真實發票。

## 需要什麼

- Node.js，以及 Playwright（擇一）：
  - 在任一資料夾 `npm i playwright` 後，設定 `PLAYWRIGHT_PATH` 指到那份 `node_modules/playwright`；或
  - 在本 repo 根目錄 `npm i --no-save playwright`（不要把 node_modules 加進版控）。
- 一個測試帳號，Email 已驗證、密碼由執行者自己設定，**帳本先用 SQL 建好**（App 不能新建帳本）。不要用真人帳號。

## 1. 建立測試帳號與帳本（Supabase SQL Editor）

```sql
-- 建立已驗證、沒有密碼的帳號（example.com 是保留給測試的網域），並建一本「E2E 測試帳」（觸發器會加預設分類）
with u as (
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', '<測試帳號>', '', now(),
    '', '', '', '', '{"provider":"email","providers":["email"]}'::jsonb, '{"e2e_test":true}'::jsonb, now(), now())
  returning id, email),
i as (insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  select id::text, id, jsonb_build_object('sub', id::text, 'email', email, 'email_verified', true), 'email', now(), now() from u)
insert into ledger.ledgers (name, type, owner_id) select 'E2E 測試帳', 'personal', id from u;

-- 由執行者自己設定密碼（不要貼到任何對話或檔案）
update auth.users set encrypted_password = crypt('<密碼>', gen_salt('bf')), updated_at = now() where email = '<測試帳號>';
```

## 2. 執行

Windows PowerShell：

```powershell
.\dev\e2e\run-e2e.ps1
```

腳本會詢問 Email 和密碼（密碼不顯示）。也可以自己設定環境變數後直接跑：
`FIN_E2E_EMAIL`、`FIN_E2E_PASS`，選填 `FIN_E2E_BASE`（預設正式站網址）、`PLAYWRIGHT_PATH`，然後 `node dev/e2e/finance-e2e.js [截圖目錄]`。

截圖預設存到 `dev/e2e/out/`（已列入 .gitignore）。

## 3. 測完刪除測試帳號（必做）

```sql
with u as (select id from auth.users where email = '<測試帳號>')
, l as (delete from ledger.ledgers where owner_id in (select id from u) returning id)
delete from auth.users where id in (select id from u);
```

刪完確認 `select count(*) from auth.users where email = '<測試帳號>'` 為 0。
