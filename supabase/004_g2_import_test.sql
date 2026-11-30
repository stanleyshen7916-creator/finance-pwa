-- 記帳軟體 G1：G2 發票匯入測試。在 Supabase SQL Editor 以 postgres 整段執行。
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

-- ===== 準備：A 建共用帳、邀請 B 為 viewer =====
select pg_temp.as_user('a');
with x as (insert into ledger.ledgers(name,type) values ('A 共用','shared') returning id) insert into t_ids select 'sa', id::text from x;
insert into t_ids values ('inv_b', ledger.create_invite((select v::uuid from t_ids where k='sa'),'b@test.local','viewer'));
select pg_temp.reset_user();
select pg_temp.as_user('b'); select ledger.accept_invite((select v from t_ids where k='inv_b')); select pg_temp.reset_user();

-- 測試資料（虛構）：一張有折扣、一張全是贈品（加總 0）
create temp table t_payload(j jsonb); grant all on t_payload to authenticated, anon;
insert into t_payload values ('[
 {"no":"ZZ00000001","date":"2026-11-01","seller":"測試超商","seller_tax_id":"00000000","category":"餐飲",
  "items":[{"name":"測試飲料","qty":"2","price":"30","amount":"60"},{"name":"測試折扣","qty":"1","price":"-15","amount":"-15"}]},
 {"no":"ZZ00000002","date":"2026-11-02","seller":"測試加油站","seller_tax_id":"11111111","category":"交通",
  "items":[{"name":"測試汽油","qty":"3.41","price":"32.7","amount":"112"},{"name":"折抵","qty":"3","price":"-1","amount":"-3"}]},
 {"no":"ZZ00000003","date":"2026-11-03","seller":"測試店","seller_tax_id":"22222222","category":"其他支出",
  "items":[{"name":"贈品","qty":"1","price":"0","amount":"0"}]}
]');

select pg_temp.as_user('a');
select pg_temp.check('G01 editor/owner 可匯入', $q$select ledger.import_invoices((select v::uuid from t_ids where k='sa'),(select j from t_payload))$q$, true);
select pg_temp.check_count('G02 匯入 2 筆帳（加總 0 的略過）', $q$select count(*) from ledger.transactions where source='csv'$q$, 2);
select pg_temp.check_count('G03 金額＝品項加總並記為支出（-45）', $q$select amount from ledger.transactions where external_ref='ZZ00000001'$q$, -45);
select pg_temp.check_count('G04 品項明細 4 筆（含折扣）', $q$select count(*) from ledger.transaction_items$q$, 4);
select pg_temp.check_count('G05 自動帶入分類（交通）', $q$select count(*) from ledger.transactions t join ledger.categories c on c.id=t.category_id where t.external_ref='ZZ00000002' and c.name='交通'$q$, 1);
select pg_temp.check_count('G06 小數數量保留（3.41）', $q$select (qty*100)::int from ledger.transaction_items where name='測試汽油'$q$, 341);
select pg_temp.check_count('G07 重複匯入不會重複記帳', $q$select (ledger.import_invoices((select v::uuid from t_ids where k='sa'),(select j from t_payload))->>'duplicates')::int$q$, 2);
select pg_temp.check_count('G08 重複匯入後仍是 2 筆', $q$select count(*) from ledger.transactions where source='csv'$q$, 2);
select pg_temp.reset_user();

select pg_temp.as_user('b');
select pg_temp.check('G09 viewer 不能匯入', $q$select ledger.import_invoices((select v::uuid from t_ids where k='sa'),(select j from t_payload))$q$, false);
select pg_temp.check_count('G10 viewer 看得到品項明細', $q$select count(*) from ledger.transaction_items$q$, 4);
select pg_temp.check('G11 viewer 不能改品項', $q$update ledger.transaction_items set amount=1$q$, false);
select pg_temp.reset_user();

select pg_temp.as_user('c');
select pg_temp.check_count('G12 非成員看不到品項', $q$select count(*) from ledger.transaction_items$q$, 0);
select pg_temp.check('G13 非成員不能匯入', $q$select ledger.import_invoices((select v::uuid from t_ids where k='sa'),(select j from t_payload))$q$, false);
select pg_temp.reset_user();

select pg_temp.as_user('a');
with x as (insert into ledger.ledgers(name,type) values ('A 個人','personal') returning id) insert into t_ids select 'pa', id::text from x;
select pg_temp.check('G14 品項不能掛到別本帳', $q$insert into ledger.transaction_items(transaction_id,ledger_id,line_no,name,amount) select (select id from ledger.transactions where external_ref='ZZ00000001'), v::uuid, 9, 'x', 1 from t_ids where k='pa'$q$, false);
select pg_temp.reset_user();

select no, case when ok then 'PASS' else 'FAIL' end as result, name, detail,
       (select count(*) filter (where ok) || ' pass / ' || count(*) filter (where not ok) || ' fail' from t_result) as summary
from t_result order by no;
rollback;
