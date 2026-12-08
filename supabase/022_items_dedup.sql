-- 記帳軟體 022：發票逐品項分類＋信用卡／發票重複排除（2026-12-08，Stanley 同意）。可重複執行。
-- 1) transaction_items 加 category_id／needs_review：品項分類和整張不同時，統計依品項拆開；整筆總額不變。
-- 2) transactions 加 dup_of：同一筆消費的另一個來源（例：刷卡紀錄）指向保留的那筆（例：發票），不刪資料、不計入統計。
-- 3) 統計函式改讀 ledger.entries（排除重複、拆品項）。
-- 還原：把四個統計函式的 ledger.entries 改回 ledger.transactions，再 update ledger.transactions set dup_of = null。

alter table ledger.transaction_items add column if not exists category_id uuid references ledger.categories(id) on delete set null;
alter table ledger.transaction_items add column if not exists needs_review boolean not null default false;
alter table ledger.transactions add column if not exists dup_of uuid references ledger.transactions(id) on delete set null;
create index if not exists transactions_dup_of_idx on ledger.transactions(dup_of) where dup_of is not null;

-- 品項寫入時：使用者教過的關鍵字規則優先於模型建議
create or replace function ledger.classify_item() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_cat uuid;
begin
  select k.category_id into v_cat from ledger.keyword_rules k join ledger.categories c on c.id = k.category_id
    where k.ledger_id = new.ledger_id and c.kind = 'expense' and position(lower(k.keyword) in lower(new.name)) > 0
    order by char_length(k.keyword) desc limit 1;
  if v_cat is not null then new.category_id := v_cat; new.needs_review := false; end if;
  return new;
end $$;
drop trigger if exists trg_item_classify on ledger.transaction_items;
create trigger trg_item_classify before insert on ledger.transaction_items for each row execute function ledger.classify_item();

-- 有分不出的品項：整筆列入待確認
create or replace function ledger.flag_item_review() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.needs_review then update ledger.transactions set needs_review = true where id = new.transaction_id; end if;
  return null;
end $$;
drop trigger if exists trg_item_review on ledger.transaction_items;
create trigger trg_item_review after insert on ledger.transaction_items for each row execute function ledger.flag_item_review();

-- 統計用的帳目：不含重複；品項分類和整筆不同的部分拆成另一列（is_main = false）。
-- 拆出的金額超過整筆（折扣造成）時不拆，整筆照原分類算。
create or replace view ledger.entries with (security_invoker = true) as
with ov as (
  select t.id as tx_id, i.category_id, sum(i.amount)::bigint as amt
  from ledger.transactions t join ledger.transaction_items i on i.transaction_id = t.id
  where t.amount < 0 and t.dup_of is null and i.category_id is not null and i.category_id is distinct from t.category_id
  group by 1, 2 having sum(i.amount) > 0),
fit as (
  select o.tx_id, sum(o.amt)::bigint as moved
  from ov o join ledger.transactions t on t.id = o.tx_id
  group by o.tx_id, t.amount having sum(o.amt) <= -t.amount)
select t.id, t.ledger_id, (t.amount + coalesce(f.moved, 0))::bigint as amount, t.occurred_on, t.category_id, t.source, t.bank, t.needs_review, true as is_main
from ledger.transactions t left join fit f on f.tx_id = t.id
where t.dup_of is null
union all
select t.id, t.ledger_id, -o.amt, t.occurred_on, o.category_id, t.source, t.bank, false, false
from ov o join fit f on f.tx_id = o.tx_id join ledger.transactions t on t.id = o.tx_id;
revoke all on ledger.entries from public, anon;
grant select on ledger.entries to authenticated, service_role;

-- 「不是同一筆」的紀錄，之後不再詢問
create table if not exists ledger.dup_dismissed (
  keep_id uuid not null references ledger.transactions(id) on delete cascade,
  drop_id uuid not null references ledger.transactions(id) on delete cascade,
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (keep_id, drop_id)
);
alter table ledger.dup_dismissed enable row level security;
drop policy if exists dd_select on ledger.dup_dismissed;
drop policy if exists dd_write on ledger.dup_dismissed;
create policy dd_select on ledger.dup_dismissed for select to authenticated using (ledger.is_member(ledger_id));
create policy dd_write on ledger.dup_dismissed for all to authenticated using (ledger.can_write(ledger_id)) with check (ledger.can_write(ledger_id));
grant select, insert, delete on ledger.dup_dismissed to authenticated;

-- 疑似重複：支出金額相同、日期差 3 天內、來源不同。保留順序：發票 > 信用卡 > 手動
create or replace function ledger.dup_candidates(p_ledger uuid)
returns table(keep_id uuid, keep_date date, keep_source text, keep_title text,
              drop_id uuid, drop_date date, drop_source text, drop_title text, amount bigint)
language sql stable security invoker set search_path = '' as $$
  with t as (
    select x.id, x.occurred_on, x.source, x.amount, x.external_ref, coalesce(x.merchant, x.note, '') as title,
           case when x.source in ('csv', 'ocr') then 3 when x.source = 'card' then 2 else 1 end as rk
    from ledger.transactions x where x.ledger_id = p_ledger and x.amount < 0 and x.dup_of is null)
  select k.id, k.occurred_on, k.source, k.title, d.id, d.occurred_on, d.source, d.title, -k.amount
  from t k join t d on d.amount = k.amount and abs(k.occurred_on - d.occurred_on) <= 3 and d.id <> k.id
    and (k.rk > d.rk or (k.source = 'csv' and d.source = 'ocr' and d.external_ref like 'photo:%'))
  where not exists (select 1 from ledger.dup_dismissed x where x.keep_id = k.id and x.drop_id = d.id)
    and not exists (select 1 from ledger.transactions x where x.dup_of = k.id and x.source = d.source)
  order by abs(k.occurred_on - d.occurred_on), k.occurred_on desc, k.id, d.id
  limit 100
$$;
revoke all on function ledger.dup_candidates(uuid) from public, anon;
grant execute on function ledger.dup_candidates(uuid) to authenticated, service_role;

create or replace function ledger.merge_duplicate(p_keep uuid, p_drop uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare k ledger.transactions%rowtype; d ledger.transactions%rowtype;
begin
  select * into k from ledger.transactions where id = p_keep;
  select * into d from ledger.transactions where id = p_drop;
  if k.id is null or d.id is null or k.id = d.id or k.ledger_id <> d.ledger_id then raise exception '找不到要合併的帳目'; end if;
  if k.dup_of is not null or d.dup_of is not null then raise exception '其中一筆已經合併過'; end if;
  update ledger.transactions set dup_of = k.id where dup_of = d.id;
  update ledger.transactions set dup_of = k.id, needs_review = false where id = d.id;
  if k.bank is null and d.bank is not null then update ledger.transactions set bank = d.bank where id = k.id; end if;
end $$;
create or replace function ledger.unmerge_duplicate(p_drop uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare d ledger.transactions%rowtype;
begin
  select * into d from ledger.transactions where id = p_drop;
  if d.dup_of is null then return; end if;
  update ledger.transactions set bank = null where id = d.dup_of and source <> 'card' and bank = d.bank;
  update ledger.transactions set dup_of = null where id = d.id;
end $$;
revoke all on function ledger.merge_duplicate(uuid, uuid), ledger.unmerge_duplicate(uuid) from public, anon;
grant execute on function ledger.merge_duplicate(uuid, uuid), ledger.unmerge_duplicate(uuid) to authenticated;

-- 現有函式：用字串替換再重建（同 021 的作法）。找不到替換位置就整段失敗。
create or replace function pg_temp.patch(p_fn text, p_old text, p_new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn::regproc);
begin
  if position(p_new in d) > 0 then return; end if;
  if position(p_old in d) = 0 then raise exception '% 找不到替換位置：%', p_fn, p_old; end if;
  execute replace(d, p_old, p_new);
end $$;

select pg_temp.patch('ledger.monthly_summary', 'where t.ledger_id = p_ledger', 'where t.amount <> 0 and t.ledger_id = p_ledger');
select pg_temp.patch('ledger.monthly_summary', 'ledger.transactions', 'ledger.entries');
select pg_temp.patch('ledger.monthly_trend', 'ledger.transactions', 'ledger.entries');
select pg_temp.patch('ledger.dashboard_year', 'ledger.transactions', 'ledger.entries');
select pg_temp.patch('ledger.dashboard_year', 'select tx.amount, tx.occurred_on, tx.category_id', 'select tx.amount, tx.occurred_on, tx.category_id, tx.is_main');
select pg_temp.patch('ledger.dashboard_year', 'count(*) from t where amount < 0', 'count(*) from t where is_main and amount <= 0');
select pg_temp.patch('ledger.dashboard_daily', 'ledger.transactions', 'ledger.entries');
select pg_temp.patch('ledger.dashboard_daily', '''needs_review'', ', '''dup_pending'', (select count(*) from ledger.dup_candidates(p_ledger)), ''needs_review'', ');

-- 發票照片：品項帶模型建議的分類；unsure＝模型分不出
select pg_temp.patch('ledger.import_invoice_photo', 'line_no, name, qty, unit_price, amount)', 'line_no, name, qty, unit_price, amount, category_id, needs_review)');
select pg_temp.patch('ledger.import_invoice_photo', 'round((it->>''amount'')::numeric)::bigint);',
  'round((it->>''amount'')::numeric)::bigint, (select id from ledger.categories where ledger_id = u.ledger_id and kind = ''expense'' and name = it->>''category'' limit 1), coalesce(it->>''unsure'', '''') = ''true'');');

-- 整張發票的分類只看賣方的規則：品項規則由 trg_item_classify 套在該品項，不再讓一個品項改掉整張
select pg_temp.patch('ledger.import_invoice_photo', 'v_hay := lower(v_seller || '' '' || coalesce((select string_agg(x->>''name'', '' '') from jsonb_array_elements(v_items) x), ''''));', 'v_hay := lower(v_seller);');
