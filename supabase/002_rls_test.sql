-- 記帳軟體 G1：RLS 自動測試。在 Supabase SQL Editor 以 postgres 整段執行。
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

-- ===== A 建個人帳與共用帳 =====
select pg_temp.as_user('a');
with x as (insert into ledger.ledgers(name,type) values ('A 個人','personal') returning id) insert into t_ids select 'pa', id::text from x;
with x as (insert into ledger.ledgers(name,type) values ('A 共用','shared') returning id) insert into t_ids select 'sa', id::text from x;
select pg_temp.check_count('01 建帳本自動成為 owner', $q$select count(*) from ledger.ledger_members where role='owner' and user_id=auth.uid()$q$, 2);
select pg_temp.check_count('02 新帳本自動建立 12 個預設分類（v2 起含 3 個家庭分類；只跑 001 時為 9）', $q$select count(*) from ledger.categories where ledger_id=(select v::uuid from t_ids where k='pa')$q$, 12);
select pg_temp.check('03 A 可在個人帳記帳', $q$insert into ledger.transactions(ledger_id,amount,note) select v::uuid,-120,'午餐' from t_ids where k='pa'$q$, true);
select pg_temp.check('04 不可冒用他人建立帳本', $q$insert into ledger.ledgers(name,type,owner_id) values ('偽造','personal','00000000-0000-0000-0000-00000000000b')$q$, false);
select pg_temp.check('05 個人帳不能邀請', $q$select ledger.create_invite((select v::uuid from t_ids where k='pa'),'b@test.local','viewer')$q$, false);
insert into t_ids values ('inv_b', ledger.create_invite((select v::uuid from t_ids where k='sa'),'B@test.local','viewer'));
insert into t_ids values ('inv_c_exp', ledger.create_invite((select v::uuid from t_ids where k='sa'),'c@test.local','editor'));
select pg_temp.reset_user();
update ledger.invites set expires_at = now() - interval '1 minute' where token = (select v from t_ids where k='inv_c_exp');

-- ===== B：看不到 A 的個人帳 =====
select pg_temp.as_user('b');
select pg_temp.check_count('06 B 看不到 A 的任何帳本', $q$select count(*) from ledger.ledgers$q$, 0);
select pg_temp.check_count('07 B 看不到 A 的帳目', $q$select count(*) from ledger.transactions$q$, 0);
select pg_temp.check('08 B 不能在 A 的個人帳記帳', $q$insert into ledger.transactions(ledger_id,amount) select v::uuid,-1 from t_ids where k='pa'$q$, false);
select pg_temp.check('09 B 不能修改 A 的帳本', $q$update ledger.ledgers set name='x' where id=(select v::uuid from t_ids where k='pa')$q$, false);
select pg_temp.check_count('10 B 看不到邀請資料表', $q$select count(*) from ledger.invites$q$, 0);
select pg_temp.reset_user();

-- ===== C：拿 B 的邀請連結不能加入；過期邀請無效 =====
select pg_temp.as_user('c');
select pg_temp.check('11 C 用別人的邀請無法加入', $q$select ledger.accept_invite((select v from t_ids where k='inv_b'))$q$, false);
select pg_temp.check('12 過期邀請無效', $q$select ledger.accept_invite((select v from t_ids where k='inv_c_exp'))$q$, false);
select pg_temp.check('13 不存在的邀請無效', $q$select ledger.accept_invite('not-a-token')$q$, false);
select pg_temp.reset_user();

-- ===== B 接受邀請成為 viewer =====
select pg_temp.as_user('b');
select pg_temp.check('14 B 接受自己的邀請', $q$select ledger.accept_invite((select v from t_ids where k='inv_b'))$q$, true);
select pg_temp.check('15 同一邀請不能再用', $q$select ledger.accept_invite((select v from t_ids where k='inv_b'))$q$, false);
select pg_temp.check_count('16 viewer 看得到共用帳、看不到個人帳', $q$select count(*) from ledger.ledgers$q$, 1);
select pg_temp.check_count('16b viewer 看得到成員清單（含 owner）', $q$select count(*) from ledger.list_members((select v::uuid from t_ids where k='sa'))$q$, 2);
select pg_temp.check('17 viewer 不能記帳', $q$insert into ledger.transactions(ledger_id,amount) select v::uuid,-50 from t_ids where k='sa'$q$, false);
select pg_temp.check('18 viewer 不能改分類', $q$update ledger.categories set name='x' where ledger_id=(select v::uuid from t_ids where k='sa')$q$, false);
select pg_temp.check('19 viewer 不能邀請', $q$select ledger.create_invite((select v::uuid from t_ids where k='sa'),'c@test.local','viewer')$q$, false);
select pg_temp.check('20 viewer 不能把自己升為 editor', $q$update ledger.ledger_members set role='editor' where user_id=auth.uid()$q$, false);
select pg_temp.reset_user();

-- ===== A 把 B 升為 editor =====
select pg_temp.as_user('a');
select pg_temp.check('21 owner 可把 B 升為 editor', $q$update ledger.ledger_members set role='editor' where user_id='00000000-0000-0000-0000-00000000000b'$q$, true);
select pg_temp.check('22 不能把 B 設成第二個 owner', $q$update ledger.ledger_members set role='owner' where user_id='00000000-0000-0000-0000-00000000000b'$q$, false);
select pg_temp.check('23 不能把個人帳改成共用帳', $q$update ledger.ledgers set type='shared' where id=(select v::uuid from t_ids where k='pa')$q$, false);
select pg_temp.reset_user();

select pg_temp.as_user('b');
select pg_temp.check('24 editor 可以記帳', $q$insert into ledger.transactions(ledger_id,amount,note) select v::uuid,-80,'晚餐' from t_ids where k='sa'$q$, true);
select pg_temp.check('25 editor 不能冒名記帳', $q$insert into ledger.transactions(ledger_id,amount,created_by) select v::uuid,-1,'00000000-0000-0000-0000-00000000000a' from t_ids where k='sa'$q$, false);
select pg_temp.check('26 B 無法移除 owner A', $q$delete from ledger.ledger_members where user_id='00000000-0000-0000-0000-00000000000a'$q$, false);
select pg_temp.check('27 editor 不能刪除帳本', $q$delete from ledger.ledgers where id=(select v::uuid from t_ids where k='sa')$q$, false);
select pg_temp.check('28 同一發票號碼不能重複匯入', $q$insert into ledger.transactions(ledger_id,amount,external_ref,source) select v::uuid,-10,'AB12345678','csv' from t_ids where k='sa' union all select v::uuid,-10,'AB12345678','csv' from t_ids where k='sa'$q$, false);
select pg_temp.reset_user();

-- ===== A 移除 B；anon 什麼都看不到 =====
select pg_temp.as_user('a');
select pg_temp.check('29 owner 可移除成員 B', $q$delete from ledger.ledger_members where user_id='00000000-0000-0000-0000-00000000000b'$q$, true);
select pg_temp.reset_user();
select pg_temp.as_user('b');
select pg_temp.check_count('30 被移除後 B 看不到共用帳', $q$select count(*) from ledger.ledgers$q$, 0);
select pg_temp.check_count('30b 非成員拿不到成員清單', $q$select count(*) from ledger.list_members((select v::uuid from t_ids where k='sa'))$q$, 0);
select pg_temp.reset_user();
set local role anon;
select pg_temp.check('31 未登入（anon）無法讀取', $q$select count(*) from ledger.ledgers$q$, false);
reset role;

select no, case when ok then 'PASS' else 'FAIL' end as result, name, detail,
       (select count(*) filter (where ok) || ' pass / ' || count(*) filter (where not ok) || ' fail' from t_result) as summary
from t_result order by no;
rollback;
