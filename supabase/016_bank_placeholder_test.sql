-- 記帳軟體：015_bank_placeholder.sql 測試。在 Supabase SQL Editor 以 postgres 整段執行（015 已套用後）。全程在交易內，最後 ROLLBACK。
-- 驗收標準：兩項都是 PASS。
begin;
create temp table t_result(no serial, name text, ok boolean, detail text);
insert into auth.users(id, email) values ('00000000-0000-0000-0000-0000000000b1','b@test.local');
create temp table t_ids(k text primary key, v text);
with l as (insert into ledger.ledgers(name,type,owner_id) values ('B 的帳','personal','00000000-0000-0000-0000-0000000000b1') returning id) insert into t_ids select 'l', id::text from l;
with u as (insert into ledger.statement_uploads(ledger_id,holder,storage_path,uploaded_by) select v::uuid,'Stanley',v||'/a.jpg','00000000-0000-0000-0000-0000000000b1' from t_ids where k='l' returning id) insert into t_ids select 'u1', id::text from u;
with u as (insert into ledger.statement_uploads(ledger_id,holder,storage_path,uploaded_by) select v::uuid,'Stanley',v||'/b.jpg','00000000-0000-0000-0000-0000000000b1' from t_ids where k='l' returning id) insert into t_ids select 'u2', id::text from u;
select ledger.import_card_lines((select v::uuid from t_ids where k='u1'), '[{"date":"2026-11-27","merchant":"測試甲","amount":30}]'::jsonb, '銀行名稱 信用卡帳單', '銀行名稱');
select ledger.import_card_lines((select v::uuid from t_ids where k='u2'), '[{"date":"2026-11-28","merchant":"測試乙","amount":50}]'::jsonb, '測試銀行 信用卡帳單', '測試銀行');
insert into t_result(name, ok, detail) select 'B01 範例文字「銀行名稱」不當銀行、標題改成「信用卡帳單」',
  (select bank is null from ledger.transactions where merchant='測試甲') and (select r.title from ledger.import_runs r join ledger.statement_uploads u on u.import_run_id = r.id where u.id = (select v::uuid from t_ids where k='u1')) = '信用卡帳單', 'ok';
insert into t_result(name, ok, detail) select 'B02 真的銀行照常記錄', (select bank from ledger.transactions where merchant='測試乙') = '測試銀行', 'ok';
select no, case when ok then 'PASS' else 'FAIL' end as result, name from t_result order by no;
rollback;
