-- 記帳軟體 v2（2026-12-01）：家庭用分類、一句話記帳的關鍵字學習、消費趨勢圖表、匯入紀錄。
-- 在 Supabase SQL Editor 以 postgres 整段執行一次（可重複執行）。接著執行 008_v2_test.sql，驗收標準 FAIL 為 0。

-- ===== 1. 新支出分類：老婆零用錢、兒子餐費、兒子零用錢 =====
-- 1a. 新帳本：預設分類加入這 3 項
create or replace function ledger.on_ledger_created() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into ledger.ledger_members(ledger_id, user_id, role) values (new.id, new.owner_id, 'owner');
  insert into ledger.categories(ledger_id, name, kind, icon, sort) values
    (new.id,'餐飲','expense','🍜',1),(new.id,'交通','expense','🚌',2),(new.id,'購物','expense','🛍️',3),
    (new.id,'居家','expense','🏠',4),(new.id,'娛樂','expense','🎬',5),(new.id,'醫療','expense','💊',6),
    (new.id,'老婆零用錢','expense','👛',7),(new.id,'兒子餐費','expense','🍱',8),(new.id,'兒子零用錢','expense','🪙',9),
    (new.id,'其他支出','expense','📦',99),(new.id,'薪資','income','💰',1),(new.id,'其他收入','income','➕',99);
  return new;
end $$;

-- 1b. 既有帳本：補上缺少的 3 項（同名已存在就略過）
insert into ledger.categories(ledger_id, name, kind, icon, sort)
select l.id, c.name, 'expense', c.icon, c.sort
from ledger.ledgers l
cross join (values ('老婆零用錢','👛',7),('兒子餐費','🍱',8),('兒子零用錢','🪙',9)) c(name, icon, sort)
where not exists (select 1 from ledger.categories x where x.ledger_id = l.id and x.name = c.name and x.kind = 'expense');
update ledger.categories set sort = 99 where name in ('其他支出','其他收入') and sort = 9;

-- ===== 2. 一句話記帳：關鍵字 → 分類（使用者改過一次就記住，家庭帳成員共用）=====
create table if not exists ledger.keyword_rules (
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  keyword text not null check (char_length(keyword) between 1 and 20),
  category_id uuid not null references ledger.categories(id) on delete cascade,
  updated_at timestamptz not null default now(),
  primary key (ledger_id, keyword)
);
alter table ledger.keyword_rules enable row level security;
drop policy if exists kw_select on ledger.keyword_rules;
drop policy if exists kw_write on ledger.keyword_rules;
create policy kw_select on ledger.keyword_rules for select to authenticated using (ledger.is_member(ledger_id));
create policy kw_write on ledger.keyword_rules for all to authenticated
  using (ledger.can_write(ledger_id)) with check (ledger.can_write(ledger_id));
grant select, insert, update, delete on ledger.keyword_rules to authenticated;

-- ===== 3. 圖表：最近 N 個月的支出／收入趨勢（security invoker，非成員拿到 0）=====
create or replace function ledger.monthly_trend(p_ledger uuid, p_months int default 6)
returns table(month date, expense bigint, income bigint)
language sql stable security invoker set search_path = '' as $$
  with m as (
    select (date_trunc('month', current_date) - make_interval(months => g))::date as month
    from generate_series(0, least(greatest(p_months, 1), 24) - 1) g)
  select m.month,
         coalesce(sum(-t.amount) filter (where t.amount < 0), 0)::bigint,
         coalesce(sum(t.amount)  filter (where t.amount > 0), 0)::bigint
  from m
  left join ledger.transactions t
    on t.ledger_id = p_ledger
   and t.occurred_on >= m.month and t.occurred_on < (m.month + interval '1 month')::date
  group by m.month order by m.month
$$;
revoke all on function ledger.monthly_trend(uuid, int) from public, anon;
grant execute on function ledger.monthly_trend(uuid, int) to authenticated;

-- ===== 4. 匯入紀錄：n8n 每月批次（信用卡帳單、電子發票）與 App 手動匯入都寫一筆，手機上可查 =====
create table if not exists ledger.import_runs (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  source text not null check (source in ('invoice','card','manual_csv')),
  period text,                          -- 例：2026-11
  title text not null,                  -- 例：國泰世華 11 月帳單
  inserted int not null default 0,
  duplicates int not null default 0,
  needs_review int not null default 0,  -- 分類不確定、待人確認的筆數
  note text,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,  -- n8n（service role）寫入時為 null
  created_at timestamptz not null default now()
);
create index if not exists import_runs_ledger_idx on ledger.import_runs(ledger_id, created_at desc);
alter table ledger.import_runs enable row level security;
drop policy if exists ir_select on ledger.import_runs;
drop policy if exists ir_insert on ledger.import_runs;
create policy ir_select on ledger.import_runs for select to authenticated using (ledger.is_member(ledger_id));
-- App 只能寫手動匯入的紀錄；n8n 用 service role（不受 RLS 限制）寫 invoice／card
create policy ir_insert on ledger.import_runs for insert to authenticated
  with check (ledger.can_write(ledger_id) and source = 'manual_csv' and created_by = auth.uid());
grant select, insert on ledger.import_runs to authenticated;

-- n8n 匯入的帳目來源標記為 card（信用卡帳單）；需要人確認的帳目用 needs_review 標記
alter table ledger.transactions drop constraint if exists transactions_source_check;
alter table ledger.transactions add constraint transactions_source_check check (source in ('manual','csv','ocr','card'));
alter table ledger.transactions add column if not exists needs_review boolean not null default false;
