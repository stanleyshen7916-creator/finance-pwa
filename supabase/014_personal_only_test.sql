-- 記帳軟體：013_personal_only.sql 測試。在 Supabase SQL Editor 以 postgres 整段執行（013 已套用後）。
-- 全程在一個交易內，最後 ROLLBACK。驗收標準＝FAIL 為 0。
-- 注意：013 之後一般使用者不能建帳本、不能邀請，所以 002／008／010 裡「用一般使用者建帳本／邀請」的測試不再適用。
begin;
create temp table t_result(no serial, name text, ok boolean, detail text);
create temp table t_ids(k text primary key, v text);
grant all on t_result, t_ids to authenticated, service_role; grant usage, select on sequence t_result_no_seq to authenticated, service_role;
create function pg_temp.as_user(p text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000'||p, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create function pg_temp.reset_user() returns void language plpgsql as $$ begin execute 'reset role'; perform set_config('request.jwt.claims','',true); end $$;
create function pg_temp.check(p_name text, p_sql text, p_expect_ok boolean) returns void language plpgsql as $$
declare v_err text; v_rows int;
begin
  begin execute p_sql; get diagnostics v_rows = row_count;
    if p_sql ~* '^\s*(update|delete)' and v_rows = 0 then v_err := '0 列（被 RLS 擋下）'; end if;
  exception when others then v_err := sqlerrm; end;
  insert into t_result(name, ok, detail) values (p_name, (v_err is null) = p_expect_ok, coalesce(v_err, 'ok'));
end $$;
create function pg_temp.check_val(p_name text, p_sql text, p_expect text) returns void language plpgsql as $$
declare v text; begin execute p_sql into v; insert into t_result(name, ok, detail) values (p_name, v is not distinct from p_expect, 'value='||coalesce(v,'null')); end $$;

-- 準備：P＝帳本擁有者（由 postgres 建帳本，觸發器會加成員與預設分類）、X＝另一個帳號
insert into auth.users(id, email) values ('00000000-0000-0000-0000-0000000000a1','p@test.local'), ('00000000-0000-0000-0000-0000000000a2','x@test.local');
with l as (insert into ledger.ledgers(name,type,owner_id) values ('P 的帳','personal','00000000-0000-0000-0000-0000000000a1') returning id) insert into t_ids select 'l', id::text from l;

select pg_temp.as_user('a1');
select pg_temp.check('P01 擁有者可以記帳', $q$insert into ledger.transactions(ledger_id,amount,note) select v::uuid,-120,'午餐' from t_ids where k='l'$q$, true);
select pg_temp.check('P02 擁有者可以上傳帳單紀錄', $q$insert into ledger.statement_uploads(ledger_id,holder,storage_path) select v::uuid,'Stanley',v||'/t.jpg' from t_ids where k='l'$q$, true);
select pg_temp.check('P03 擁有者可以改分類', $q$update ledger.categories set icon='🍔' where name='餐飲' and ledger_id=(select v::uuid from t_ids where k='l')$q$, true);
select pg_temp.check('P04 不能建立邀請', $q$select ledger.create_invite((select v::uuid from t_ids where k='l'),'x@test.local','editor')$q$, false);
select pg_temp.check('P05 不能接受邀請', $q$select ledger.accept_invite('abc')$q$, false);
select pg_temp.check('P06 不能新建帳本', $q$insert into ledger.ledgers(name,type) values ('第二本','personal')$q$, false);
select pg_temp.check('P07 不能刪除帳本', $q$delete from ledger.ledgers where id=(select v::uuid from t_ids where k='l')$q$, false);
select pg_temp.check('P08 不能改成員權限', $q$update ledger.ledger_members set role='viewer'$q$, false);
select pg_temp.check('P09 擁有者仍可改帳本名稱', $q$update ledger.ledgers set name='P 的帳 2' where id=(select v::uuid from t_ids where k='l')$q$, true);
select pg_temp.reset_user();
select pg_temp.as_user('a2');
select pg_temp.check_val('P10 別的帳號看不到這本帳', $q$select count(*)::text from ledger.ledgers$q$, '0');
select pg_temp.check('P11 別的帳號不能寫入這本帳', $q$insert into ledger.transactions(ledger_id,amount,note) select v::uuid,-1,'x' from t_ids where k='l'$q$, false);
select pg_temp.reset_user();

-- 匯入帶銀行（service role，和 WF-FIN-1 一樣用具名參數）
insert into t_ids select 'u', id::text from ledger.statement_uploads where ledger_id=(select v::uuid from t_ids where k='l');
set local role service_role;
select ledger.import_card_lines(p_upload => (select v::uuid from t_ids where k='u'),
  p_lines => '[{"date":"2026-11-03","merchant":"測試商店A","amount":1200,"category":"餐飲","confidence":0.9},{"date":"2026-11-05","merchant":"測試商店B","amount":300}]'::jsonb,
  p_title => '測試銀行 信用卡帳單', p_bank => '測試銀行');
reset role;
select pg_temp.check_val('P12 匯入 2 筆都記上銀行', $q$select count(*)::text from ledger.transactions where source='card' and bank='測試銀行'$q$, '2');
select pg_temp.check_val('P13 匯入紀錄標題', $q$select title from ledger.import_runs where source='card' order by created_at desc limit 1$q$, '測試銀行 信用卡帳單');
select pg_temp.check_val('P14 不帶 p_bank（舊呼叫方式）仍可呼叫', $q$select count(*)::text from pg_proc where proname='import_card_lines' and pronargdefaults=2$q$, '1');
select pg_temp.check_val('P15 一般使用者不能呼叫匯入 RPC', $q$select has_function_privilege('authenticated','ledger.import_card_lines(uuid,jsonb,text,text)','execute')::text$q$, 'false');

select no, case when ok then 'PASS' else 'FAIL' end as result, name, detail,
       (select count(*) filter (where ok) || ' pass / ' || count(*) filter (where not ok) || ' fail' from t_result) as summary
from t_result order by no;
rollback;
