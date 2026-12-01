-- 記帳軟體 v2：007_v2.sql 測試。在 Supabase SQL Editor 以 postgres 整段執行。
-- 全程在一個交易內，最後 ROLLBACK：測試帳號與資料不會留下。
-- 結果：最後一個查詢列出每項 PASS／FAIL；驗收標準＝FAIL 為 0。
begin;
create temp table t_result(no serial, name text, ok boolean, detail text);
grant all on t_result to authenticated, anon;
grant usage, select on sequence t_result_no_seq to authenticated, anon;

insert into auth.users(id, email) values
  ('00000000-0000-0000-0000-00000000000a','a@test.local'),
  ('00000000-0000-0000-0000-00000000000b','b@test.local'),
  ('00000000-0000-0000-0000-00000000000c','c@test.local');

create temp table t_ids(k text primary key, v text);
grant all on t_ids to authenticated, anon;

-- 切換身分的工具
create function pg_temp.as_user(p text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub',
    '00000000-0000-0000-0000-00000000000'||p, 'email', p||'@test.local', 'role','authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create function pg_temp.reset_user() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims','',true); end $$;
-- 執行一段 SQL，預期成功（expect_ok=true）或預期被擋
create function pg_temp.check(p_name text, p_sql text, p_expect_ok boolean) returns void language plpgsql as $$
declare v_err text; v_rows int;
begin
  begin
    execute p_sql; get diagnostics v_rows = row_count;
    -- RLS 擋 update/delete 時不報錯而是 0 列；把 0 列視為被擋
    if p_sql ~* '^\s*(update|delete)' and v_rows = 0 then v_err := '0 rows'; end if;
  exception when others then v_err := sqlerrm; end;
  insert into t_result(name, ok, detail) values (p_name, (v_err is null) = p_expect_ok, coalesce(v_err,'ok'));
end $$;
create function pg_temp.check_count(p_name text, p_sql text, p_expect int) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  insert into t_result(name, ok, detail) values (p_name, n = p_expect, 'count='||n);
end $$;

-- ===== 準備：A 建家庭帳、B 為 viewer、C 非成員 =====
select pg_temp.as_user('a');
with x as (insert into ledger.ledgers(name,type) values ('A 家庭','shared') returning id) insert into t_ids select 'sa', id::text from x;
insert into t_ids values ('inv_b', ledger.create_invite((select v::uuid from t_ids where k='sa'),'b@test.local','viewer'));
select pg_temp.reset_user();
select pg_temp.as_user('b'); select ledger.accept_invite((select v from t_ids where k='inv_b')); select pg_temp.reset_user();

-- 分類
select pg_temp.as_user('a');
select pg_temp.check_count('V01 新帳本有 3 個家庭分類', $q$select count(*) from ledger.categories where ledger_id=(select v::uuid from t_ids where k='sa') and name in ('老婆零用錢','兒子餐費','兒子零用錢') and kind='expense'$q$, 3);
select pg_temp.check_count('V02 新帳本共 12 個預設分類', $q$select count(*) from ledger.categories where ledger_id=(select v::uuid from t_ids where k='sa')$q$, 12);

-- 關鍵字學習
select pg_temp.check('V03 owner 可新增關鍵字規則', $q$insert into ledger.keyword_rules(ledger_id,keyword,category_id) select l, '買菜', (select id from ledger.categories where ledger_id=l and name='居家') from (select v::uuid l from t_ids where k='sa') s$q$, true);
select pg_temp.check('V04 owner 可改規則（upsert）', $q$insert into ledger.keyword_rules(ledger_id,keyword,category_id) select l, '買菜', (select id from ledger.categories where ledger_id=l and name='餐飲') from (select v::uuid l from t_ids where k='sa') s on conflict (ledger_id,keyword) do update set category_id=excluded.category_id, updated_at=now()$q$, true);
select pg_temp.reset_user();
select pg_temp.as_user('b');
select pg_temp.check_count('V05 viewer 讀得到規則，且是改過後的餐飲', $q$select count(*) from ledger.keyword_rules k join ledger.categories c on c.id=k.category_id where k.keyword='買菜' and c.name='餐飲'$q$, 1);
select pg_temp.check('V06 viewer 不能新增規則', $q$insert into ledger.keyword_rules(ledger_id,keyword,category_id) select l, '加油', (select id from ledger.categories where ledger_id=l and name='交通') from (select v::uuid l from t_ids where k='sa') s$q$, false);
select pg_temp.check('V07 viewer 不能刪規則', $q$delete from ledger.keyword_rules where keyword='買菜'$q$, false);
select pg_temp.reset_user();
select pg_temp.as_user('c');
select pg_temp.check_count('V08 非成員看不到規則', $q$select count(*) from ledger.keyword_rules$q$, 0);
select pg_temp.reset_user();

-- 趨勢
select pg_temp.as_user('a');
select pg_temp.check('V09 本月支出 -120', $q$insert into ledger.transactions(ledger_id,amount,occurred_on) select v::uuid, -120, date_trunc('month',current_date)::date + 2 from t_ids where k='sa'$q$, true);
select pg_temp.check('V10 本月收入 +50000', $q$insert into ledger.transactions(ledger_id,amount,occurred_on) select v::uuid, 50000, date_trunc('month',current_date)::date from t_ids where k='sa'$q$, true);
select pg_temp.check('V11 上個月支出 -300', $q$insert into ledger.transactions(ledger_id,amount,occurred_on) select v::uuid, -300, (date_trunc('month',current_date) - interval '1 month')::date + 5 from t_ids where k='sa'$q$, true);
select pg_temp.check('V12 7 個月前支出 -999（不在 6 個月內）', $q$insert into ledger.transactions(ledger_id,amount,occurred_on) select v::uuid, -999, (date_trunc('month',current_date) - interval '7 month')::date from t_ids where k='sa'$q$, true);
select pg_temp.check_count('V13 趨勢回傳 6 個月', $q$select count(*) from ledger.monthly_trend((select v::uuid from t_ids where k='sa'), 6)$q$, 6);
select pg_temp.check_count('V14 本月支出 120', $q$select expense from ledger.monthly_trend((select v::uuid from t_ids where k='sa'), 6) where month=date_trunc('month',current_date)::date$q$, 120);
select pg_temp.check_count('V15 本月收入 50000', $q$select income from ledger.monthly_trend((select v::uuid from t_ids where k='sa'), 6) where month=date_trunc('month',current_date)::date$q$, 50000);
select pg_temp.check_count('V16 上個月支出 300', $q$select expense from ledger.monthly_trend((select v::uuid from t_ids where k='sa'), 6) where month=(date_trunc('month',current_date) - interval '1 month')::date$q$, 300);
select pg_temp.check_count('V17 6 個月支出合計 420（不含 7 個月前）', $q$select sum(expense) from ledger.monthly_trend((select v::uuid from t_ids where k='sa'), 6)$q$, 420);
select pg_temp.reset_user();
select pg_temp.as_user('c');
select pg_temp.check_count('V18 非成員趨勢全為 0', $q$select sum(expense+income) from ledger.monthly_trend((select v::uuid from t_ids where k='sa'), 6)$q$, 0);
select pg_temp.reset_user();

-- 匯入紀錄
select pg_temp.as_user('a');
select pg_temp.check('V19 owner 可寫手動匯入紀錄', $q$insert into ledger.import_runs(ledger_id,source,title,inserted) select v::uuid, 'manual_csv', '手動匯入', 6 from t_ids where k='sa'$q$, true);
select pg_temp.check('V20 owner 不能假冒 n8n 寫 card 紀錄', $q$insert into ledger.import_runs(ledger_id,source,title) select v::uuid, 'card', '假帳單' from t_ids where k='sa'$q$, false);
select pg_temp.reset_user();
select pg_temp.check('V21 n8n（service role）可寫 card 紀錄', $q$insert into ledger.import_runs(ledger_id,source,period,title,inserted,needs_review,created_by) select v::uuid, 'card', '2026-11', '測試銀行 11 月帳單', 12, 2, null from t_ids where k='sa'$q$, true);
select pg_temp.check('V22 帳目可標 source=card、needs_review', $q$insert into ledger.transactions(ledger_id,amount,occurred_on,source,needs_review,created_by) select v::uuid, -450, current_date, 'card', true, '00000000-0000-0000-0000-00000000000a' from t_ids where k='sa'$q$, true);
select pg_temp.as_user('b');
select pg_temp.check_count('V23 viewer 看得到 2 筆匯入紀錄', $q$select count(*) from ledger.import_runs$q$, 2);
select pg_temp.check('V24 viewer 不能寫匯入紀錄', $q$insert into ledger.import_runs(ledger_id,source,title,created_by) select v::uuid, 'manual_csv', 'x', auth.uid() from t_ids where k='sa'$q$, false);
select pg_temp.reset_user();
select pg_temp.as_user('c');
select pg_temp.check_count('V25 非成員看不到匯入紀錄', $q$select count(*) from ledger.import_runs$q$, 0);
select pg_temp.reset_user();

select no, case when ok then 'PASS' else 'FAIL' end as result, name, detail,
       (select count(*) filter (where ok) || ' pass / ' || count(*) filter (where not ok) || ' fail' from t_result) as summary
from t_result order by no;
rollback;
