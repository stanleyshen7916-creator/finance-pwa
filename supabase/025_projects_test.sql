-- 記帳軟體：024_projects.sql 測試。以 postgres 整段執行（024 已套用後）。全程在交易內，最後 ROLLBACK。驗收標準：10 pass / 0 fail。
begin;
create temp table t_result(no serial, name text, ok boolean, detail text);
grant all on t_result to authenticated; grant usage on sequence t_result_no_seq to authenticated;
insert into auth.users(id, email) values ('00000000-0000-0000-0000-0000000000e1','e1@test.local'), ('00000000-0000-0000-0000-0000000000e2','e2@test.local');
insert into ledger.ledgers(id,name,type,owner_id) values
  ('00000000-0000-0000-0000-00000000e0e1','E1 的帳','personal','00000000-0000-0000-0000-0000000000e1'),
  ('00000000-0000-0000-0000-00000000e0e2','E2 的帳','personal','00000000-0000-0000-0000-0000000000e2');
insert into ledger.projects(id, ledger_id, name) values ('00000000-0000-0000-0000-00000000e202','00000000-0000-0000-0000-00000000e0e2','E2 專案');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1"}', true);
insert into ledger.projects(id, ledger_id, name, icon) values ('00000000-0000-0000-0000-00000000e101','00000000-0000-0000-0000-00000000e0e1','測試旅行','🧳');
insert into t_result(name, ok, detail) select 'P01 擁有者可以新增專案，只看得到自己的', count(*) = 1 and min(name) = '測試旅行', count(*)::text from ledger.projects;
insert into ledger.transactions(id, ledger_id, amount, occurred_on, source, project_id) values
  ('00000000-0000-0000-0000-00000000e001','00000000-0000-0000-0000-00000000e0e1',-300,current_date,'manual','00000000-0000-0000-0000-00000000e101'),
  ('00000000-0000-0000-0000-00000000e002','00000000-0000-0000-0000-00000000e0e1',-200,current_date - 40,'manual','00000000-0000-0000-0000-00000000e101'),
  ('00000000-0000-0000-0000-00000000e003','00000000-0000-0000-0000-00000000e0e1',50,current_date,'manual','00000000-0000-0000-0000-00000000e101'),
  ('00000000-0000-0000-0000-00000000e004','00000000-0000-0000-0000-00000000e0e1',-1000,current_date,'manual',null);
insert into t_result(name, ok, detail) select 'P02 專案合計跨月份：支出 500、收入 50、3 筆，不含沒標專案的',
  count(*) = 1 and bool_and(expense = 500 and income = 50 and tx_count = 3 and first_on = current_date - 40 and last_on = current_date), jsonb_agg(to_jsonb(x))::text
  from ledger.project_totals('00000000-0000-0000-0000-00000000e0e1') x;
insert into t_result(name, ok, detail) select 'P03 每月統計不受專案影響（本月支出 1300）', sum(total) = 1300, sum(total)::text
  from ledger.monthly_summary('00000000-0000-0000-0000-00000000e0e1', current_date) where kind = 'expense';
do $$ begin
  begin update ledger.transactions set project_id = '00000000-0000-0000-0000-00000000e202' where id = '00000000-0000-0000-0000-00000000e004';
    insert into t_result(name, ok, detail) values ('P04 不能掛到別本帳的專案', false, '沒有擋下');
  exception when foreign_key_violation then insert into t_result(name, ok, detail) values ('P04 不能掛到別本帳的專案', true, ''); end;
  begin insert into ledger.projects(ledger_id, name) values ('00000000-0000-0000-0000-00000000e0e2', '入侵');
    insert into t_result(name, ok, detail) values ('P05 不能在別本帳新增專案', false, '沒有擋下');
  exception when insufficient_privilege then insert into t_result(name, ok, detail) values ('P05 不能在別本帳新增專案', true, ''); end;
  begin insert into ledger.projects(ledger_id, name) values ('00000000-0000-0000-0000-00000000e0e1', '測試旅行');
    insert into t_result(name, ok, detail) values ('P06 同名專案擋下', false, '沒有擋下');
  exception when unique_violation then insert into t_result(name, ok, detail) values ('P06 同名專案擋下', true, ''); end;
  begin delete from ledger.projects where id = '00000000-0000-0000-0000-00000000e101';
    insert into t_result(name, ok, detail) values ('P07 App 不能刪除專案', false, '沒有擋下');
  exception when insufficient_privilege then insert into t_result(name, ok, detail) values ('P07 App 不能刪除專案', true, ''); end;
end $$;
update ledger.projects set closed = true where id = '00000000-0000-0000-0000-00000000e101';
insert into t_result(name, ok, detail) select 'P08 結束專案後帳目與合計保留', (select closed from ledger.projects where id = '00000000-0000-0000-0000-00000000e101')
  and (select expense from ledger.project_totals('00000000-0000-0000-0000-00000000e0e1')) = 500, '';
-- 手動記的一筆有專案，合併進發票後專案要留著，合計只算一次
insert into ledger.transactions(id, ledger_id, amount, occurred_on, source) values ('00000000-0000-0000-0000-00000000e005','00000000-0000-0000-0000-00000000e0e1',-300,current_date,'csv');
select ledger.merge_duplicate('00000000-0000-0000-0000-00000000e005', '00000000-0000-0000-0000-00000000e001');
insert into t_result(name, ok, detail) select 'P09 合併重複：專案帶到保留的那筆，合計仍是 500',
  (select project_id = '00000000-0000-0000-0000-00000000e101' from ledger.transactions where id = '00000000-0000-0000-0000-00000000e005')
  and (select expense = 500 and tx_count = 3 from ledger.project_totals('00000000-0000-0000-0000-00000000e0e1')), '';
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e2"}', true);
insert into t_result(name, ok, detail) select 'P10 其他帳號看不到這本帳的專案與合計',
  not exists (select 1 from ledger.projects where ledger_id = '00000000-0000-0000-0000-00000000e0e1') and not exists (select 1 from ledger.project_totals('00000000-0000-0000-0000-00000000e0e1')), '';
reset role;
select no, case when ok then 'PASS' else 'FAIL' end as result, name, case when ok then '' else detail end as detail from t_result order by no;
rollback;
