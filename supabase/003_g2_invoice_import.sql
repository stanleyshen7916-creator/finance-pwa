-- 記帳軟體 G2：電子發票匯入（品項明細＋匯入 RPC）。接在 001 之後執行。
-- 匯入在瀏覽器解析 CSV，直接送進使用者自己的 Supabase；資料不經過任何雲端 AI。

alter table ledger.transactions
  add column merchant text,            -- 賣方名稱
  add column merchant_tax_id text;     -- 賣方統編

create table ledger.transaction_items (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references ledger.transactions(id) on delete cascade,
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,  -- 冗餘欄位，給 RLS 用
  line_no int not null,
  name text not null,
  qty numeric(12,3),
  unit_price numeric(12,3),
  amount bigint not null,              -- 可為負（折扣）或 0（贈品）
  unique (transaction_id, line_no)
);
create index on ledger.transaction_items(ledger_id);

-- 品項的 ledger_id 必須和所屬帳目一致（避免塞進別人的帳本）
create function ledger.guard_item_ledger() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.ledger_id <> (select ledger_id from ledger.transactions where id = new.transaction_id) then
    raise exception '品項與帳目的帳本不一致';
  end if;
  return new;
end $$;
create trigger trg_item_ledger before insert or update on ledger.transaction_items
  for each row execute function ledger.guard_item_ledger();

alter table ledger.transaction_items enable row level security;
create policy items_select on ledger.transaction_items for select to authenticated using (ledger.is_member(ledger_id));
create policy items_write on ledger.transaction_items for all to authenticated
  using (ledger.can_write(ledger_id)) with check (ledger.can_write(ledger_id));
grant select, insert, update, delete on ledger.transaction_items to authenticated;

-- 匯入 RPC：security invoker，所以 RLS 照常生效（viewer 會被擋）
-- p_invoices：[{no, date:'YYYY-MM-DD', seller, seller_tax_id, category, items:[{name, qty, price, amount}]}]
-- 同一帳本同一發票號碼只會匯入一次；整張發票加總為 0 的略過
create function ledger.import_invoices(p_ledger uuid, p_invoices jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare inv jsonb; it jsonb; v_total bigint; v_tx uuid; v_cat uuid; n_ins int := 0; n_dup int := 0; n_zero int := 0; i int;
begin
  if not ledger.can_write(p_ledger) then raise exception '沒有這本帳的記帳權限'; end if;
  for inv in select * from jsonb_array_elements(p_invoices) loop
    select coalesce(sum((x->>'amount')::bigint), 0) into v_total from jsonb_array_elements(inv->'items') x;
    if v_total = 0 then n_zero := n_zero + 1; continue; end if;
    select id into v_cat from ledger.categories
      where ledger_id = p_ledger and name = inv->>'category' and kind = 'expense' limit 1;
    insert into ledger.transactions(ledger_id, amount, occurred_on, category_id, note, source, external_ref, merchant, merchant_tax_id)
      values (p_ledger, -v_total, (inv->>'date')::date, v_cat,
              left(coalesce(inv->'items'->0->>'name', ''), 60), 'csv', inv->>'no', inv->>'seller', inv->>'seller_tax_id')
      on conflict (ledger_id, external_ref) where external_ref is not null do nothing
      returning id into v_tx;
    if v_tx is null then n_dup := n_dup + 1; continue; end if;
    i := 0;
    for it in select * from jsonb_array_elements(inv->'items') loop
      i := i + 1;
      insert into ledger.transaction_items(transaction_id, ledger_id, line_no, name, qty, unit_price, amount)
        values (v_tx, p_ledger, i, it->>'name', nullif(it->>'qty','')::numeric, nullif(it->>'price','')::numeric, (it->>'amount')::bigint);
    end loop;
    n_ins := n_ins + 1; v_tx := null;
  end loop;
  return jsonb_build_object('inserted', n_ins, 'duplicates', n_dup, 'zero_total', n_zero);
end $$;
revoke all on function ledger.import_invoices(uuid, jsonb) from public, anon;
grant execute on function ledger.import_invoices(uuid, jsonb) to authenticated;
