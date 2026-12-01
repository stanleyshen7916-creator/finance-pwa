-- 記帳軟體：011_dashboard_year.sql 測試（年度消費與同期比較）。在 Supabase SQL Editor 以 postgres 整段執行。
-- 全程在一個交易內，最後 ROLLBACK：測試資料不會留下。結果：最後一個查詢列出每項 PASS／FAIL；驗收標準＝FAIL 為 0。
-- 注意：「去年 12/31」那筆用來確認同期以外的不算進去，所以不要在 12/31 執行（那天它剛好算同期）。
begin;
create temp table t_result(no serial, name text, ok boolean, detail text);
create temp table t_ids(k text primary key, v text);
grant all on t_result, t_ids to service_role, authenticated; grant usage, select on sequence t_result_no_seq to service_role, authenticated;
create function pg_temp.check_num(p_name text, p_sql text, p_expect bigint) returns void language plpgsql as $$
declare n bigint;
begin
  execute p_sql into n;
  insert into t_result(name, ok, detail) values (p_name, n is not distinct from p_expect, 'value='||coalesce(n::text,'null'));
end $$;
create function pg_temp.check_denied(p_name text, p_sql text) returns void language plpgsql as $$
begin
  begin execute p_sql; insert into t_result(name, ok, detail) values (p_name, false, '沒有被擋');
  exception when others then insert into t_result(name, ok, detail) values (p_name, true, sqlstate); end;
end $$;

insert into auth.users(id, email) values ('00000000-0000-0000-0000-0000000000a1','y@test.local');
with x as (insert into ledger.ledgers(name,type,owner_id) values ('Y 家庭','shared','00000000-0000-0000-0000-0000000000a1') returning id) insert into t_ids select 'y', id::text from x;
with x as (insert into ledger.ledgers(name,type,owner_id) values ('Y 個人','personal','00000000-0000-0000-0000-0000000000a1') returning id) insert into t_ids select 'o', id::text from x;
with x as (insert into ledger.categories(ledger_id,name,kind,icon) select v::uuid,'測試餐飲','expense','🍱' from t_ids where k='y' returning id) insert into t_ids select 'c', id::text from x;

-- 今年：1/1 花 200（有分類）、今天花 100、今天收入 1000；去年：1/1 花 50、去年今天花 70（有分類，商店名「全聯」）、去年 12/31 花 999（同期以外）
create temp view v_d as select (now() at time zone 'Asia/Taipei')::date as today,
  date_trunc('year', (now() at time zone 'Asia/Taipei')::date)::date as y0,
  ((now() at time zone 'Asia/Taipei')::date - interval '1 year')::date as ly_today;
insert into ledger.transactions(ledger_id,amount,occurred_on,category_id) select (select v::uuid from t_ids where k='y'), -200, y0, (select v::uuid from t_ids where k='c') from v_d;
insert into ledger.transactions(ledger_id,amount,occurred_on) select (select v::uuid from t_ids where k='y'), -100, today from v_d;
insert into ledger.transactions(ledger_id,amount,occurred_on) select (select v::uuid from t_ids where k='y'), 1000, today from v_d;
insert into ledger.transactions(ledger_id,amount,occurred_on) select (select v::uuid from t_ids where k='y'), -50, (y0 - interval '1 year')::date from v_d;
insert into ledger.transactions(ledger_id,amount,occurred_on,category_id,merchant) select (select v::uuid from t_ids where k='y'), -70, ly_today, (select v::uuid from t_ids where k='c'), '全聯' from v_d;
insert into ledger.transactions(ledger_id,amount,occurred_on) select (select v::uuid from t_ids where k='y'), -999, y0 - 1 from v_d;
insert into ledger.transactions(ledger_id,amount,occurred_on) select (select v::uuid from t_ids where k='o'), -5000, today from v_d;

create temp table t_j(j jsonb); grant all on t_j to service_role;
set local role service_role;
insert into t_j select ledger.dashboard_year((select v::uuid from t_ids where k='y'));
reset role;
select pg_temp.check_num('Y01 今年累計支出 300（不含其他帳本）', $q$select (j->>'ytd_expense')::bigint from t_j$q$, 300);
select pg_temp.check_num('Y02 今年累計收入 1000', $q$select (j->>'ytd_income')::bigint from t_j$q$, 1000);
select pg_temp.check_num('Y03 去年同期支出 120（不含同期以外的 999）', $q$select (j->>'last_ytd_expense')::bigint from t_j$q$, 120);
select pg_temp.check_num('Y04 今年筆數 2、去年同期筆數 2', $q$select (j->>'ytd_count')::bigint * 10 + (j->>'last_ytd_count')::bigint from t_j$q$, 22);
select pg_temp.check_num('Y05 每月資料 12 筆', $q$select jsonb_array_length(j->'months')::bigint from t_j$q$, 12);
select pg_temp.check_num('Y06 每月：今年合計 300', $q$select sum((m->>'expense')::bigint) from t_j, jsonb_array_elements(j->'months') m$q$, 300);
select pg_temp.check_num('Y07 每月：去年整月合計 1119（含 12/31）', $q$select sum((m->>'last_expense')::bigint) from t_j, jsonb_array_elements(j->'months') m$q$, 1119);
select pg_temp.check_num('Y08 分類：測試餐飲今年 200、去年同期 70', $q$select (c->>'total')::bigint * 1000 + (c->>'last_total')::bigint from t_j, jsonb_array_elements(j->'by_category') c where c->>'category' = '測試餐飲'$q$, 200070);
select pg_temp.check_num('Y09 本月支出含今天 100', $q$select ((j->>'mtd_expense')::bigint >= 100)::int::bigint from t_j$q$, 1);
select pg_temp.check_num('Y10 本月同期含去年今天 70', $q$select ((j->>'last_mtd_expense')::bigint >= 70)::int::bigint from t_j$q$, 1);
select pg_temp.check_num('Y11 不含商店名稱', $q$select (j::text like '%全聯%')::int::bigint from t_j$q$, 0);
set local role authenticated;
select pg_temp.check_denied('Y12 一般使用者不能呼叫年度看板 RPC', $q$select ledger.dashboard_year((select v::uuid from t_ids where k='y'))$q$);
reset role;

select no, case when ok then 'PASS' else 'FAIL' end as result, name, detail,
       (select count(*) filter (where ok) || ' pass / ' || count(*) filter (where not ok) || ' fail' from t_result) as summary
from t_result order by no;
rollback;
