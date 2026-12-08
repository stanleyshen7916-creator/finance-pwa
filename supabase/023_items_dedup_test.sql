-- 記帳軟體：022_items_dedup.sql 測試。以 postgres 整段執行（022 已套用後）。全程在交易內，最後 ROLLBACK。驗收標準：FAIL 為 0。
begin;
create temp table t_result(no serial, name text, ok boolean, detail text);
insert into auth.users(id, email) values ('00000000-0000-0000-0000-0000000000d1','d@test.local');
insert into ledger.ledgers(id,name,type,owner_id) values ('00000000-0000-0000-0000-00000000d0d0','D 的帳','personal','00000000-0000-0000-0000-0000000000d1');
create function pg_temp.cat(p text) returns uuid language sql as $$ select id from ledger.categories where ledger_id = '00000000-0000-0000-0000-00000000d0d0' and name = p $$;
create function pg_temp.total(p_cat text) returns bigint language sql as $$
  select coalesce(sum(total), 0)::bigint from ledger.monthly_summary('00000000-0000-0000-0000-00000000d0d0', current_date) where kind = 'expense' and (p_cat is null or category = p_cat) $$;
insert into ledger.keyword_rules(ledger_id, keyword, category_id) values ('00000000-0000-0000-0000-00000000d0d0', '衛生紙', pg_temp.cat('居家'));
insert into ledger.statement_uploads(id,ledger_id,holder,storage_path,uploaded_by,kind) values
  ('00000000-0000-0000-0000-00000000d001','00000000-0000-0000-0000-00000000d0d0','Stanley','00000000-0000-0000-0000-00000000d0d0/a.jpg','00000000-0000-0000-0000-0000000000d1','invoice');
select ledger.import_invoice_photo('00000000-0000-0000-0000-00000000d001', jsonb_build_array(jsonb_build_object(
  'no','AB11112222','date',current_date::text,'seller','測試超市','total',500,'category','餐飲','confidence',0.95,
  'items', jsonb_build_array(
    jsonb_build_object('name','便當','amount',200,'category','餐飲'),
    jsonb_build_object('name','衛生紙','amount',100,'category','餐飲'),
    jsonb_build_object('name','感冒藥','amount',150,'category','醫療'),
    jsonb_build_object('name','神秘品項','amount',50,'unsure',true)))));
insert into t_result(name, ok, detail) select 'D01 品項分類：規則優先（衛生紙＝居家）、模型建議（感冒藥＝醫療）',
  (select category_id = pg_temp.cat('居家') from ledger.transaction_items where name = '衛生紙') and (select category_id = pg_temp.cat('醫療') from ledger.transaction_items where name = '感冒藥'), 'items';
insert into t_result(name, ok, detail) select 'D02 有分不出的品項 → 整筆待確認', (select needs_review from ledger.transactions where external_ref = 'AB11112222'), 'review';
insert into t_result(name, ok, detail) select 'D03 統計依品項拆開（餐飲 250、居家 100、醫療 150），總額不變 500',
  pg_temp.total('餐飲') = 250 and pg_temp.total('居家') = 100 and pg_temp.total('醫療') = 150 and pg_temp.total(null) = 500,
  concat_ws(',', pg_temp.total('餐飲'), pg_temp.total('居家'), pg_temp.total('醫療'), pg_temp.total(null));
insert into ledger.transactions(id,ledger_id,amount,occurred_on,source,merchant,bank,created_by) values
  ('00000000-0000-0000-0000-00000000d0c1','00000000-0000-0000-0000-00000000d0d0',-500,current_date,'card','TEST MARKET','甲銀行','00000000-0000-0000-0000-0000000000d1');
insert into t_result(name, ok, detail) select 'D04 合併前重複計算（1000）', pg_temp.total(null) = 1000, pg_temp.total(null)::text;
insert into t_result(name, ok, detail) select 'D05 疑似重複一組：保留發票、排除刷卡',
  count(*) = 1 and bool_and(keep_source = 'ocr' and drop_source = 'card' and amount = 500), count(*)::text from ledger.dup_candidates('00000000-0000-0000-0000-00000000d0d0');
insert into t_result(name, ok, detail) select 'D06 看板回報待確認重複 1 組', (ledger.dashboard_daily('00000000-0000-0000-0000-00000000d0d0', 31)->>'dup_pending')::int = 1, 'dup_pending';
select ledger.merge_duplicate((select id from ledger.transactions where external_ref = 'AB11112222'), '00000000-0000-0000-0000-00000000d0c1');
insert into t_result(name, ok, detail) select 'D07 合併後只算一次、銀行帶到發票、不再列出',
  pg_temp.total(null) = 500 and (select bank = '甲銀行' from ledger.transactions where external_ref = 'AB11112222')
  and not exists (select 1 from ledger.dup_candidates('00000000-0000-0000-0000-00000000d0d0')), pg_temp.total(null)::text;
insert into t_result(name, ok, detail) select 'D08 看板月支出、年支出、筆數、趨勢都排除重複',
  (ledger.dashboard_daily('00000000-0000-0000-0000-00000000d0d0', 31)->>'month_expense')::int = 500
  and (ledger.dashboard_year('00000000-0000-0000-0000-00000000d0d0')->>'ytd_expense')::int = 500
  and (ledger.dashboard_year('00000000-0000-0000-0000-00000000d0d0')->>'ytd_count')::int = 1
  and (select expense from ledger.monthly_trend('00000000-0000-0000-0000-00000000d0d0', 1)) = 500, 'dash';
select ledger.unmerge_duplicate('00000000-0000-0000-0000-00000000d0c1');
insert into t_result(name, ok, detail) select 'D09 還原後兩筆都算、發票銀行清掉', pg_temp.total(null) = 1000 and (select bank is null from ledger.transactions where external_ref = 'AB11112222'), pg_temp.total(null)::text;
insert into ledger.dup_dismissed(keep_id, drop_id, ledger_id) select id, '00000000-0000-0000-0000-00000000d0c1', ledger_id from ledger.transactions where external_ref = 'AB11112222';
insert into t_result(name, ok, detail) select 'D10 選「不是同一筆」後不再詢問', not exists (select 1 from ledger.dup_candidates('00000000-0000-0000-0000-00000000d0d0')), 'dismiss';
-- 折扣讓拆出金額超過整筆：不拆
insert into ledger.transactions(id,ledger_id,amount,occurred_on,source,category_id,created_by) values
  ('00000000-0000-0000-0000-00000000d0c2','00000000-0000-0000-0000-00000000d0d0',-80,current_date,'csv',pg_temp.cat('餐飲'),'00000000-0000-0000-0000-0000000000d1');
insert into ledger.transaction_items(transaction_id,ledger_id,line_no,name,amount,category_id) values
  ('00000000-0000-0000-0000-00000000d0c2','00000000-0000-0000-0000-00000000d0d0',1,'大件',100,pg_temp.cat('購物'));
insert into t_result(name, ok, detail) select 'D11 拆出金額超過整筆時不拆', pg_temp.total('購物') = 0 and pg_temp.total(null) = 1080, concat_ws(',', pg_temp.total('購物'), pg_temp.total(null));
insert into t_result(name, ok, detail) select 'D12 其他帳號看不到統計列與重複清單', true, 'rls';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000ff"}', true);
create temp table t_other as select (select count(*) from ledger.entries) as e, (select count(*) from ledger.dup_candidates('00000000-0000-0000-0000-00000000d0d0')) as d;
reset role;
update t_result set ok = (select e = 0 and d = 0 from t_other) where name like 'D12%';
select no, case when ok then 'PASS' else 'FAIL' end as result, name, case when ok then '' else detail end as detail from t_result order by no;
rollback;
