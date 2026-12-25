-- 記帳軟體 024：專案（2026-12-25，Stanley 要求，例「台東之旅」）。可重複執行。
-- 專案是分類以外的另一個標籤：一筆帳最多一個專案，照樣計入每月統計，不影響分類、看板與匯入。
-- 1) projects 表：名稱、圖示、是否已結束。結束的專案不再出現在選單，帳目與合計保留。
-- 2) transactions.project_id：複合外鍵確保專案和帳目屬於同一本帳。
-- 3) project_totals：各專案跨月份合計（排除已合併的重複）。
-- 4) merge_duplicate：保留的那筆沒有專案時，帶入被合併那筆的專案（還原合併時不清掉）。
-- 還原：先把 App 退回 v26，再 drop function ledger.project_totals(uuid)、重跑 022 的 merge_duplicate、
--       alter table ledger.transactions drop column project_id、drop table ledger.projects。

create table if not exists ledger.projects (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 20),
  icon text check (icon is null or char_length(icon) <= 8),
  closed boolean not null default false,
  created_at timestamptz not null default now(),
  unique (ledger_id, name),
  unique (ledger_id, id)
);
alter table ledger.projects enable row level security;
drop policy if exists pj_select on ledger.projects;
drop policy if exists pj_insert on ledger.projects;
drop policy if exists pj_update on ledger.projects;
create policy pj_select on ledger.projects for select to authenticated using (ledger.is_member(ledger_id));
create policy pj_insert on ledger.projects for insert to authenticated with check (ledger.can_write(ledger_id));
create policy pj_update on ledger.projects for update to authenticated using (ledger.can_write(ledger_id)) with check (ledger.can_write(ledger_id));
revoke all on ledger.projects from public, anon, authenticated;
grant select, insert, update on ledger.projects to authenticated;   -- 不給 delete：用「結束」收起來，避免誤刪標籤

alter table ledger.transactions add column if not exists project_id uuid;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_project_fk' and conrelid = 'ledger.transactions'::regclass) then
    alter table ledger.transactions add constraint transactions_project_fk
      foreign key (ledger_id, project_id) references ledger.projects(ledger_id, id) on delete set null (project_id);
  end if;
end $$;
create index if not exists transactions_project_idx on ledger.transactions(project_id, occurred_on desc) where project_id is not null;

create or replace function ledger.project_totals(p_ledger uuid)
returns table(project_id uuid, expense bigint, income bigint, tx_count bigint, first_on date, last_on date)
language sql stable security invoker set search_path = '' as $$
  select t.project_id, coalesce(sum(-t.amount) filter (where t.amount < 0), 0)::bigint, coalesce(sum(t.amount) filter (where t.amount > 0), 0)::bigint,
         count(*), min(t.occurred_on), max(t.occurred_on)
  from ledger.transactions t
  where t.ledger_id = p_ledger and t.project_id is not null and t.dup_of is null
  group by t.project_id
$$;
revoke all on function ledger.project_totals(uuid) from public, anon;
grant execute on function ledger.project_totals(uuid) to authenticated, service_role;

-- 和 022 相同，只多最後一行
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
  if k.project_id is null and d.project_id is not null then update ledger.transactions set project_id = d.project_id where id = k.id; end if;
end $$;
notify pgrst, 'reload schema';
