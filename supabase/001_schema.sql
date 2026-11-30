-- 記帳軟體 G1：ledger schema（放在既有 Supabase 專案，獨立 schema，日後可整個搬走）
-- 在 Supabase SQL Editor 以 postgres 執行。可重複執行前請先 drop schema ledger cascade。
create extension if not exists pgcrypto;
create schema if not exists ledger;

-- ===== 資料表 =====
create table ledger.ledgers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 60),
  type text not null check (type in ('personal','shared')),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table ledger.ledger_members (
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','editor','viewer')),
  joined_at timestamptz not null default now(),
  primary key (ledger_id, user_id)
);
create index on ledger.ledger_members(user_id);

create table ledger.invites (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  email text not null,
  role text not null check (role in ('editor','viewer')),
  token text not null unique default encode(gen_random_bytes(24),'hex'),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table ledger.categories (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('expense','income')),
  icon text,
  sort int not null default 0
);
create index on ledger.categories(ledger_id);

create table ledger.transactions (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  amount bigint not null check (amount <> 0),          -- 整數，單位：元
  occurred_on date not null default current_date,
  category_id uuid references ledger.categories(id) on delete set null,
  note text,
  source text not null default 'manual' check (source in ('manual','csv','ocr')),
  external_ref text,                                   -- 發票號碼，用於去重
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now()
);
create index on ledger.transactions(ledger_id, occurred_on desc);
create unique index on ledger.transactions(ledger_id, external_ref) where external_ref is not null;

-- ===== 身分判斷（security definer，避免 RLS 遞迴）=====
create function ledger.my_role(p_ledger uuid) returns text
language sql stable security definer set search_path = '' as
$$ select role from ledger.ledger_members where ledger_id = p_ledger and user_id = auth.uid() $$;

create function ledger.is_member(p_ledger uuid) returns boolean
language sql stable security definer set search_path = '' as
$$ select ledger.my_role(p_ledger) is not null $$;

create function ledger.can_write(p_ledger uuid) returns boolean
language sql stable security definer set search_path = '' as
$$ select coalesce(ledger.my_role(p_ledger) in ('owner','editor'), false) $$;

create function ledger.is_owner(p_ledger uuid) returns boolean
language sql stable security definer set search_path = '' as
$$ select coalesce(ledger.my_role(p_ledger) = 'owner', false) $$;

-- ===== 建帳本時：建立者自動成為 owner，並建預設分類 =====
create function ledger.on_ledger_created() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into ledger.ledger_members(ledger_id, user_id, role) values (new.id, new.owner_id, 'owner');
  insert into ledger.categories(ledger_id, name, kind, icon, sort) values
    (new.id,'餐飲','expense','🍜',1),(new.id,'交通','expense','🚌',2),(new.id,'購物','expense','🛍️',3),
    (new.id,'居家','expense','🏠',4),(new.id,'娛樂','expense','🎬',5),(new.id,'醫療','expense','💊',6),
    (new.id,'其他支出','expense','📦',9),(new.id,'薪資','income','💰',1),(new.id,'其他收入','income','➕',9);
  return new;
end $$;
create trigger trg_ledger_created after insert on ledger.ledgers
  for each row execute function ledger.on_ledger_created();

-- owner 不可轉移、帳本類型不可改（避免個人帳被改成共用帳後邀人）
create function ledger.guard_ledger_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.owner_id <> old.owner_id or new.type <> old.type then
    raise exception 'owner_id / type 不可修改';
  end if;
  return new;
end $$;
create trigger trg_ledger_guard before update on ledger.ledgers
  for each row execute function ledger.guard_ledger_update();

-- ===== RPC：邀請與接受邀請 =====
create function ledger.create_invite(p_ledger uuid, p_email text, p_role text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  if not ledger.is_owner(p_ledger) then raise exception '只有帳本擁有者可以邀請'; end if;
  if (select type from ledger.ledgers where id = p_ledger) <> 'shared' then
    raise exception '個人帳不能邀請成員';
  end if;
  if p_role not in ('editor','viewer') then raise exception '角色只能是 editor 或 viewer'; end if;
  insert into ledger.invites(ledger_id, email, role) values (p_ledger, lower(trim(p_email)), p_role)
    returning token into v_token;
  return v_token;
end $$;

create function ledger.accept_invite(p_token text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v ledger.invites%rowtype;
begin
  if auth.uid() is null then raise exception '請先登入'; end if;
  select * into v from ledger.invites where token = p_token for update;
  if not found then raise exception '邀請不存在'; end if;
  if v.accepted_at is not null then raise exception '邀請已使用'; end if;
  if v.expires_at < now() then raise exception '邀請已過期'; end if;
  if lower(coalesce(auth.jwt()->>'email','')) <> v.email then raise exception '邀請的 email 與登入帳號不符'; end if;
  insert into ledger.ledger_members(ledger_id, user_id, role) values (v.ledger_id, auth.uid(), v.role)
    on conflict (ledger_id, user_id) do nothing;
  update ledger.invites set accepted_at = now(), accepted_by = auth.uid() where id = v.id;
  return v.ledger_id;
end $$;


-- 成員清單（含 email，供前端成員管理顯示）；非成員回傳空集合
create function ledger.list_members(p_ledger uuid)
returns table(user_id uuid, email text, role text, joined_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.email::text, m.role, m.joined_at
  from ledger.ledger_members m join auth.users u on u.id = m.user_id
  where m.ledger_id = p_ledger and ledger.is_member(p_ledger)
  order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end, m.joined_at
$$;

-- ===== RLS =====
alter table ledger.ledgers enable row level security;
alter table ledger.ledger_members enable row level security;
alter table ledger.invites enable row level security;
alter table ledger.categories enable row level security;
alter table ledger.transactions enable row level security;

create policy ledgers_select on ledger.ledgers for select to authenticated using (owner_id = auth.uid() or ledger.is_member(id));  -- owner 條件讓 insert ... returning 在 trigger 加入成員前就能讀回
create policy ledgers_insert on ledger.ledgers for insert to authenticated with check (owner_id = auth.uid());
create policy ledgers_update on ledger.ledgers for update to authenticated using (ledger.is_owner(id)) with check (ledger.is_owner(id));
create policy ledgers_delete on ledger.ledgers for delete to authenticated using (ledger.is_owner(id));

-- 成員：只能經由 trigger／accept_invite 加入；owner 可改角色或移除非 owner；成員可自行退出
create policy members_select on ledger.ledger_members for select to authenticated using (ledger.is_member(ledger_id));
create policy members_update on ledger.ledger_members for update to authenticated
  using (ledger.is_owner(ledger_id) and role <> 'owner') with check (role in ('editor','viewer'));
create policy members_delete on ledger.ledger_members for delete to authenticated
  using (role <> 'owner' and (ledger.is_owner(ledger_id) or user_id = auth.uid()));

-- 邀請：只有 owner 看得到、可撤銷；建立一律走 create_invite
create policy invites_select on ledger.invites for select to authenticated using (ledger.is_owner(ledger_id));
create policy invites_delete on ledger.invites for delete to authenticated using (ledger.is_owner(ledger_id));

create policy cat_select on ledger.categories for select to authenticated using (ledger.is_member(ledger_id));
create policy cat_write  on ledger.categories for all to authenticated
  using (ledger.can_write(ledger_id)) with check (ledger.can_write(ledger_id));

create policy tx_select on ledger.transactions for select to authenticated using (ledger.is_member(ledger_id));
create policy tx_insert on ledger.transactions for insert to authenticated
  with check (ledger.can_write(ledger_id) and created_by = auth.uid());
create policy tx_update on ledger.transactions for update to authenticated
  using (ledger.can_write(ledger_id)) with check (ledger.can_write(ledger_id));
create policy tx_delete on ledger.transactions for delete to authenticated using (ledger.can_write(ledger_id));

-- ===== 權限 =====
revoke all on schema ledger from public, anon;
revoke all on all tables in schema ledger from public, anon;
grant usage on schema ledger to authenticated;
grant select, insert, update, delete on ledger.ledgers, ledger.categories, ledger.transactions to authenticated;
grant select, update, delete on ledger.ledger_members to authenticated;
grant select, delete on ledger.invites to authenticated;
revoke all on all functions in schema ledger from public, anon;
grant execute on function ledger.create_invite(uuid,text,text), ledger.accept_invite(text), ledger.list_members(uuid),
  ledger.is_member(uuid), ledger.can_write(uuid), ledger.is_owner(uuid), ledger.my_role(uuid) to authenticated;
