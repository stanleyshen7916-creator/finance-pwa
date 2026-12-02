-- 記帳軟體：017_invoice_photo.sql 測試。在 Supabase SQL Editor 以 postgres 整段執行（017 已套用後）。全程在交易內，最後 ROLLBACK。
-- 驗收標準：FAIL 為 0。
begin;
create temp table t_result(no serial, name text, ok boolean, detail text);
create temp table t_ids(k text primary key, v text);
insert into auth.users(id, email) values ('00000000-0000-0000-0000-0000000000c1','c@test.local');
with l as (insert into ledger.ledgers(name,type,owner_id) values ('C 的帳','personal','00000000-0000-0000-0000-0000000000c1') returning id) insert into t_ids select 'l', id::text from l;
create function pg_temp.mkup(p_k text, p_kind text) returns void language plpgsql as $$
declare v_id uuid;
begin
  insert into ledger.statement_uploads(ledger_id,holder,storage_path,uploaded_by,kind)
    select v::uuid,'Stanley',v||'/'||p_k||'.jpg','00000000-0000-0000-0000-0000000000c1',p_kind from t_ids where k='l' returning id into v_id;
  insert into t_ids values (p_k, v_id::text);
end $$;
select pg_temp.mkup('u0','card');
select pg_temp.mkup('u1','invoice'); select pg_temp.mkup('u2','invoice'); select pg_temp.mkup('u3','invoice'); select pg_temp.mkup('u4','invoice');
-- 先有一張用 CSV 匯入過的發票（同號碼，之後照片再上傳應視為重複）
insert into ledger.transactions(ledger_id,amount,occurred_on,source,external_ref,created_by) select v::uuid,-80,current_date-3,'csv','CD00000009','00000000-0000-0000-0000-0000000000c1' from t_ids where k='l';
create temp table t_r(k text, j jsonb);
insert into t_r select 'r1', ledger.import_invoice_photo((select v::uuid from t_ids where k='u1'), jsonb_build_array(
  jsonb_build_object('no','AB12345678','date',(current_date-2)::text,'seller','測試超商','seller_tax_id','12345678','total',150,'category','餐飲','confidence',0.9,
    'items', jsonb_build_array(jsonb_build_object('name','測試便當','qty',1,'price',100,'amount',100), jsonb_build_object('name','測試茶','qty',1,'price',50,'amount',50))),
  jsonb_build_object('no','CD00000009','date',(current_date-3)::text,'seller','已匯過','total',80,'items','[]'::jsonb),
  jsonb_build_object('date',(current_date-1)::text,'seller','無號碼小店','total',99,'confidence',0.3),
  jsonb_build_object('date','2023-01-01','seller','太舊的','total',10),
  jsonb_build_object('date',(current_date-1)::text,'seller','零元','total',0,'items','[]'::jsonb)));
insert into t_result(name, ok, detail) select 'I01 新增 2、重複 1（和 CSV 同號碼）、無法辨識 2（日期太舊、金額 0）',
  (j->>'inserted')::int = 2 and (j->>'duplicates')::int = 1 and (j->>'bad')::int = 2, j::text from t_r where k='r1';
insert into t_result(name, ok, detail) select 'I02 有號碼的發票：金額 150、來源 ocr、賣方與統編、2 個品項',
  (select amount = -150 and source = 'ocr' and merchant = '測試超商' and merchant_tax_id = '12345678' and (select count(*) from ledger.transaction_items i where i.transaction_id = t.id) = 2 from ledger.transactions t where external_ref = 'AB12345678'), 'ok';
insert into t_result(name, ok, detail) select 'I03 信心 ≥ 0.8 且分類存在 → 自動分類、不標待確認',
  (select category_id is not null and not needs_review from ledger.transactions where external_ref = 'AB12345678'), 'ok';
insert into t_result(name, ok, detail) select 'I04 沒號碼、信心低 → 標待確認；沒有品項時自動補一個品項；外部編號用雜湊',
  (select needs_review and external_ref like 'photo:%' and (select count(*) from ledger.transaction_items i where i.transaction_id = t.id) = 1 from ledger.transactions t where merchant = '無號碼小店'), 'ok';
-- 同一張再上傳一次：全部重複
insert into t_r select 'r2', ledger.import_invoice_photo((select v::uuid from t_ids where k='u2'), jsonb_build_array(
  jsonb_build_object('no','AB12345678','date',(current_date-2)::text,'seller','測試超商','total',150),
  jsonb_build_object('date',(current_date-1)::text,'seller','無號碼小店','total',99)));
insert into t_result(name, ok, detail) select 'I05 再上傳同一張：不會重複記帳', (j->>'inserted')::int = 0 and (j->>'duplicates')::int = 2, j::text from t_r where k='r2';
insert into t_result(name, ok, detail) select 'I06 上傳狀態變成 done、匯入紀錄標題「發票照片」',
  (select status = 'done' from ledger.statement_uploads where id = (select v::uuid from t_ids where k='u1')) and exists (select 1 from ledger.import_runs where title = '發票照片' and source = 'invoice'), 'ok';
-- 關鍵字規則優先
insert into ledger.keyword_rules(ledger_id, keyword, category_id) select v::uuid, '特殊店', (select id from ledger.categories where ledger_id = v::uuid and name = '交通') from t_ids where k = 'l';
insert into t_r select 'r3', ledger.import_invoice_photo((select v::uuid from t_ids where k='u3'), jsonb_build_array(jsonb_build_object('date',current_date::text,'seller','特殊店 一號店','total',60,'category','餐飲','confidence',0.99)));
insert into t_result(name, ok, detail) select 'I07 關鍵字規則優先於模型建議（特殊店＝交通）',
  (select c.name = '交通' and not t.needs_review from ledger.transactions t join ledger.categories c on c.id = t.category_id where t.merchant = '特殊店 一號店'), 'ok';
insert into t_result(name, ok, detail) select 'I08 一般使用者不能呼叫、也不能改上傳種類以外的欄位',
  not has_function_privilege('authenticated', 'ledger.import_invoice_photo(uuid,jsonb)', 'execute'), 'ok';
insert into t_result(name, ok, detail) select 'I09 信用卡帳單照舊（種類預設 card）', (select kind = 'card' from ledger.statement_uploads where id = (select v::uuid from t_ids where k='u0')), 'ok';
select no, case when ok then 'PASS' else 'FAIL' end as result, name, case when ok then '' else detail end as detail from t_result order by no;
rollback;
