-- 記帳軟體：009_card.sql 測試（信用卡帳單上傳與匯入、營運看板）。在 Supabase SQL Editor 以 postgres 整段執行。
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

create function pg_temp.as_service() returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', '{"role":"service_role"}', true); execute 'set local role service_role'; end $$;
grant all on t_result, t_ids to service_role; grant usage, select on sequence t_result_no_seq to service_role;

-- ===== 準備：A 建家庭帳、B 為 viewer（只能看）、C 非成員；A 另建一本個人帳 =====
select pg_temp.as_user('a');
with x as (insert into ledger.ledgers(name,type) values ('A 家庭','shared') returning id) insert into t_ids select 'sa', id::text from x;
with x as (insert into ledger.ledgers(name,type) values ('A 個人','personal') returning id) insert into t_ids select 'pa', id::text from x;
insert into t_ids values ('inv_b', ledger.create_invite((select v::uuid from t_ids where k='sa'),'b@test.local','viewer'));
insert into ledger.keyword_rules(ledger_id,keyword,category_id) select l, '中油', (select id from ledger.categories where ledger_id=l and name='交通') from (select v::uuid l from t_ids where k='sa') s;
select pg_temp.reset_user();
select pg_temp.as_user('b'); select ledger.accept_invite((select v from t_ids where k='inv_b')); select pg_temp.reset_user();

-- ===== 上傳權限 =====
select pg_temp.as_user('a');
select pg_temp.check('C01 owner 可上傳到自己帳本的資料夾（Storage）', $q$insert into storage.objects(bucket_id,name) select 'statements', v||'/p1.jpg' from t_ids where k='sa'$q$, true);
select pg_temp.check('C02 owner 可寫上傳紀錄（持卡人＝老婆）', $q$insert into ledger.statement_uploads(ledger_id,holder,storage_path) select v::uuid, '老婆', v||'/p1.jpg' from t_ids where k='sa'$q$, true);
select pg_temp.check('C03 路徑與帳本不符被擋', $q$insert into ledger.statement_uploads(ledger_id,holder,storage_path) select (select v::uuid from t_ids where k='sa'), '老婆', v||'/x.jpg' from t_ids where k='pa'$q$, false);
select pg_temp.check('C04 不能直接寫成已完成', $q$insert into ledger.statement_uploads(ledger_id,holder,storage_path,status) select v::uuid, '老婆', v||'/p9.jpg', 'done' from t_ids where k='sa'$q$, false);
select pg_temp.check('C05 owner 不能改上傳狀態（只有 n8n 能改）', $q$update ledger.statement_uploads set status='done'$q$, false);
select pg_temp.check('C06 一般使用者不能呼叫匯入 RPC', $q$select ledger.import_card_lines((select id from ledger.statement_uploads limit 1), '[]'::jsonb)$q$, false);
select pg_temp.check('C07 一般使用者不能呼叫看板 RPC', $q$select ledger.dashboard_daily((select v::uuid from t_ids where k='sa'))$q$, false);
insert into t_ids select 'u1', id::text from ledger.statement_uploads limit 1;
select pg_temp.reset_user();
select pg_temp.as_user('b');
select pg_temp.check('C08 viewer 不能上傳圖片', $q$insert into storage.objects(bucket_id,name) select 'statements', v||'/p2.jpg' from t_ids where k='sa'$q$, false);
select pg_temp.check('C09 viewer 不能寫上傳紀錄', $q$insert into ledger.statement_uploads(ledger_id,holder,storage_path) select v::uuid, 'B', v||'/p2.jpg' from t_ids where k='sa'$q$, false);
select pg_temp.check_count('C10 viewer 看得到上傳狀態', $q$select count(*) from ledger.statement_uploads$q$, 1);
select pg_temp.reset_user();
select pg_temp.as_user('c');
select pg_temp.check('C11 非成員不能上傳到別人帳本', $q$insert into storage.objects(bucket_id,name) select 'statements', v||'/p3.jpg' from t_ids where k='sa'$q$, false);
select pg_temp.check_count('C12 非成員看不到上傳紀錄', $q$select count(*) from ledger.statement_uploads$q$, 0);
select pg_temp.reset_user();

-- ===== n8n 匯入（service role）=====
create temp table t_lines as select $j$[
 {"date":"2026-11-03","merchant":"全聯福利中心","amount":1234,"category":"餐飲","confidence":0.95},
 {"date":"2026-11-05","merchant":"星巴克","amount":150,"category":"餐飲","confidence":0.5},
 {"date":"2026-11-05","merchant":"星巴克","amount":150,"category":"餐飲","confidence":0.5},
 {"date":"2026-11-07","merchant":"中油 卡號4311222233334444","amount":900,"category":null},
 {"date":"2026-11-07","merchant":"壞資料","amount":"abc"},
 {"date":"2026-11-08","merchant":"某商店退款","amount":-200,"category":null}
]$j$::jsonb as j;
grant select on t_lines to service_role;
select pg_temp.as_service();
select pg_temp.check_count('C13 第一張帳單新增 5 筆（同日同店兩杯星巴克都算）', $q$select (ledger.import_card_lines((select v::uuid from t_ids where k='u1'), (select j from t_lines), '測試銀行 11 月')->>'inserted')::int$q$, 5);
select pg_temp.reset_user();
select pg_temp.check_count('C14 上傳狀態改為 done', $q$select count(*) from ledger.statement_uploads where status='done' and import_run_id is not null$q$, 1);
select pg_temp.check_count('C15 待確認 3 筆（低信心 2、退款未分類 1）', $q$select count(*) from ledger.transactions where source='card' and needs_review$q$, 3);
select pg_temp.check_count('C16 關鍵字規則優先：中油 → 交通、不需確認', $q$select count(*) from ledger.transactions t join ledger.categories c on c.id=t.category_id where t.merchant like '中油%' and c.name='交通' and not t.needs_review$q$, 1);
select pg_temp.check_count('C17 高信心建議：全聯 → 餐飲、不需確認', $q$select count(*) from ledger.transactions t join ledger.categories c on c.id=t.category_id where t.merchant='全聯福利中心' and c.name='餐飲' and not t.needs_review and t.amount=-1234$q$, 1);
select pg_temp.check_count('C18 卡號被遮掉', $q$select count(*) from ledger.transactions where merchant ~ '\d{8,}'$q$, 0);
select pg_temp.check_count('C19 持卡人都是老婆、建立者是上傳者 A', $q$select count(*) from ledger.transactions where source='card' and holder='老婆' and created_by='00000000-0000-0000-0000-00000000000a'$q$, 5);
select pg_temp.check_count('C20 退款記成收入 +200', $q$select count(*) from ledger.transactions where merchant='某商店退款' and amount=200$q$, 1);
select pg_temp.check_count('C21 匯入紀錄：新增 5、待確認 3、備註無法辨識 1 行', $q$select count(*) from ledger.import_runs where source='card' and title='測試銀行 11 月' and inserted=5 and needs_review=3 and note like '%1 行%'$q$, 1);

-- 同一張帳單的 Email 截圖再上傳一次 → 全部略過
select pg_temp.as_user('a');
insert into ledger.statement_uploads(ledger_id,holder,storage_path) select v::uuid, '老婆', v||'/p2.jpg' from t_ids where k='sa';
insert into t_ids select 'u2', id::text from ledger.statement_uploads where storage_path like '%/p2.jpg';
select pg_temp.reset_user();
select pg_temp.as_service();
select pg_temp.check_count('C22 同帳單截圖再匯入：新增 0', $q$select (ledger.import_card_lines((select v::uuid from t_ids where k='u2'), (select j from t_lines))->>'inserted')::int$q$, 0);
select pg_temp.check('C23 已處理的上傳不能再匯入', $q$select ledger.import_card_lines((select v::uuid from t_ids where k='u1'), (select j from t_lines))$q$, false);
select pg_temp.reset_user();
select pg_temp.check_count('C24 重複匯入後 card 帳目仍是 5 筆', $q$select count(*) from ledger.transactions where source='card'$q$, 5);

-- ===== 營運看板 =====
select pg_temp.as_user('a');
insert into ledger.transactions(ledger_id,amount,occurred_on,note) select v::uuid, -300, (now() at time zone 'Asia/Taipei')::date, '今天午餐' from t_ids where k='sa';
insert into ledger.transactions(ledger_id,amount,occurred_on,note) select v::uuid, -999, (now() at time zone 'Asia/Taipei')::date, '個人帳不算' from t_ids where k='pa';
select pg_temp.reset_user();
select pg_temp.as_service();
select pg_temp.check_count('C25 看板：今日消費 300（不含其他帳本）', $q$select (ledger.dashboard_daily((select v::uuid from t_ids where k='sa'))->>'today')::int$q$, 300);
select pg_temp.check_count('C26 看板：近 30 天每日資料 30 筆', $q$select jsonb_array_length(ledger.dashboard_daily((select v::uuid from t_ids where k='sa'))->'daily')$q$, 30);
select pg_temp.check_count('C27 看板：待確認 3 筆', $q$select (ledger.dashboard_daily((select v::uuid from t_ids where k='sa'))->>'needs_review')::int$q$, 3);
select pg_temp.check_count('C28 看板不含商店名稱', $q$select (ledger.dashboard_daily((select v::uuid from t_ids where k='sa'))::text like '%全聯%')::int$q$, 0);
select pg_temp.reset_user();

select no, case when ok then 'PASS' else 'FAIL' end as result, name, detail,
       (select count(*) filter (where ok) || ' pass / ' || count(*) filter (where not ok) || ' fail' from t_result) as summary
from t_result order by no;
rollback;
