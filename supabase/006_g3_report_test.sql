-- 記帳軟體 G1：G3 手動記帳與月報測試。在 Supabase SQL Editor 以 postgres 整段執行。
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

-- ===== 準備：A 建共用帳、B 為 viewer、C 非成員 =====
select pg_temp.as_user('a');
with x as (insert into ledger.ledgers(name,type) values ('A 共用','shared') returning id) insert into t_ids select 'sa', id::text from x;
insert into t_ids values ('inv_b', ledger.create_invite((select v::uuid from t_ids where k='sa'),'b@test.local','viewer'));
select pg_temp.reset_user();
select pg_temp.as_user('b'); select ledger.accept_invite((select v from t_ids where k='inv_b')); select pg_temp.reset_user();

select pg_temp.as_user('a');
select pg_temp.check('R01 手動記一筆支出（餐飲 -120）', $q$insert into ledger.transactions(ledger_id,amount,occurred_on,category_id,note) select l, -120, '2026-11-05', (select id from ledger.categories where ledger_id=l and name='餐飲') , '午餐' from (select v::uuid l from t_ids where k='sa') s$q$, true);
select pg_temp.check('R02 再記一筆餐飲 -80', $q$insert into ledger.transactions(ledger_id,amount,occurred_on,category_id) select l, -80, '2026-11-20', (select id from ledger.categories where ledger_id=l and name='餐飲') from (select v::uuid l from t_ids where k='sa') s$q$, true);
select pg_temp.check('R03 記一筆收入（薪資 +50000）', $q$insert into ledger.transactions(ledger_id,amount,occurred_on,category_id) select l, 50000, '2026-11-25', (select id from ledger.categories where ledger_id=l and name='薪資') from (select v::uuid l from t_ids where k='sa') s$q$, true);
select pg_temp.check('R04 未分類支出 -30', $q$insert into ledger.transactions(ledger_id,amount,occurred_on) select v::uuid, -30, '2026-11-30' from t_ids where k='sa'$q$, true);
select pg_temp.check('R05 下個月的帳 -999（不應算進 11 月）', $q$insert into ledger.transactions(ledger_id,amount,occurred_on) select v::uuid, -999, '2026-12-01' from t_ids where k='sa'$q$, true);
select pg_temp.check_count('R06 11 月餐飲合計 200', $q$select total from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-15') where category='餐飲'$q$, 200);
select pg_temp.check_count('R07 11 月餐飲 2 筆', $q$select tx_count from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-15') where category='餐飲'$q$, 2);
select pg_temp.check_count('R08 11 月支出總額 230（不含 12/1）', $q$select sum(total) from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-01') where kind='expense'$q$, 230);
select pg_temp.check_count('R09 11 月收入 50000', $q$select sum(total) from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-01') where kind='income'$q$, 50000);
select pg_temp.check_count('R10 未分類支出有列出', $q$select count(*) from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-01') where category='未分類支出'$q$, 1);
select pg_temp.check('R11 可修改帳目金額', $q$update ledger.transactions set amount=-100 where note='午餐'$q$, true);
select pg_temp.check_count('R12 修改後餐飲合計 180', $q$select total from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-01') where category='餐飲'$q$, 180);
select pg_temp.check('R13 金額不可為 0', $q$insert into ledger.transactions(ledger_id,amount) select v::uuid, 0 from t_ids where k='sa'$q$, false);
select pg_temp.reset_user();

select pg_temp.as_user('b');
select pg_temp.check_count('R14 viewer 看得到月報', $q$select sum(total) from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-01') where kind='expense'$q$, 210);
select pg_temp.check('R15 viewer 不能刪帳目', $q$delete from ledger.transactions where note='午餐'$q$, false);
select pg_temp.reset_user();

select pg_temp.as_user('c');
select pg_temp.check_count('R16 非成員月報是空的', $q$select count(*) from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-01')$q$, 0);
select pg_temp.reset_user();

select pg_temp.as_user('a');
select pg_temp.check('R17 owner 可刪帳目', $q$delete from ledger.transactions where note='午餐'$q$, true);
select pg_temp.check_count('R18 刪除後餐飲剩 1 筆', $q$select tx_count from ledger.monthly_summary((select v::uuid from t_ids where k='sa'),'2026-11-01') where category='餐飲'$q$, 1);
select pg_temp.reset_user();

select no, case when ok then 'PASS' else 'FAIL' end as result, name, detail,
       (select count(*) filter (where ok) || ' pass / ' || count(*) filter (where not ok) || ' fail' from t_result) as summary
from t_result order by no;
rollback;
