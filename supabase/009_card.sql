-- 記帳軟體：信用卡帳單（App 上傳照片／截圖 → n8n 批次辨識 → 匯入）＋營運看板每日消費。接在 007 之後執行（可重複執行）。
-- 執行後跑 010_card_test.sql，驗收標準 FAIL 為 0。

-- ===== 1. 持卡人：每筆帳目記是誰的卡（例：Stanley、老婆），分析頁可分開看 =====
alter table ledger.transactions add column if not exists holder text check (holder is null or char_length(holder) between 1 and 12);

-- ===== 2. 上傳紀錄：App 上傳帳單圖片時寫一筆，n8n（service role）處理後更新狀態 =====
create table if not exists ledger.statement_uploads (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references ledger.ledgers(id) on delete cascade,
  holder text not null check (char_length(holder) between 1 and 12),
  storage_path text not null unique,          -- statements bucket 內的路徑：<ledger_id>/<uuid>.jpg
  status text not null default 'pending' check (status in ('pending','processing','done','failed')),
  error text,                                 -- 失敗原因（不含帳單內容）
  import_run_id uuid references ledger.import_runs(id) on delete set null,
  uploaded_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists statement_uploads_status_idx on ledger.statement_uploads(status, created_at);
alter table ledger.statement_uploads enable row level security;
drop policy if exists su_select on ledger.statement_uploads;
drop policy if exists su_insert on ledger.statement_uploads;
create policy su_select on ledger.statement_uploads for select to authenticated using (ledger.is_member(ledger_id));
create policy su_insert on ledger.statement_uploads for insert to authenticated
  with check (ledger.can_write(ledger_id) and uploaded_by = auth.uid() and status = 'pending'
              and split_part(storage_path, '/', 1) = ledger_id::text);
grant select, insert on ledger.statement_uploads to authenticated;   -- 不給 update／delete：只有 n8n 能改狀態

-- ===== 3. Storage：私有 bucket「statements」。App 只能上傳到自己有記帳權限的帳本資料夾，不能讀回或刪除 =====
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('statements', 'statements', false, 10485760, array['image/jpeg','image/png','image/webp','image/heic'])
on conflict (id) do nothing;
drop policy if exists statements_insert on storage.objects;
create policy statements_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'statements'
              and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
              and ledger.can_write(((storage.foldername(name))[1])::uuid));

-- ===== 4. n8n 匯入 RPC（只有 service role 可呼叫）=====
-- p_lines：[{date:'YYYY-MM-DD', merchant, amount（消費為正、退款為負）, category（模型建議的分類名稱，可為 null）, confidence（0～1）}]
-- 分類順序：關鍵字規則（使用者改過的）＞ 模型建議且信心 ≥ 0.8 ＞ 其他標「待確認」
-- 去重：card:<持卡人>:<日期>:<金額>:<商店 md5>#<同一張帳單內第幾次出現>。同一張帳單的紙本照片和 Email 截圖只會記一次。
create or replace function ledger.import_card_lines(p_upload uuid, p_lines jsonb, p_title text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u ledger.statement_uploads%rowtype; ln jsonb; v_cat uuid; v_review boolean; v_key text; v_merchant text;
        v_amt bigint; v_date date; n_ins int := 0; n_dup int := 0; n_rev int := 0; n_bad int := 0; v_run uuid; v_tx uuid;
        seen jsonb := '{}'::jsonb; v_base text; v_n int;
begin
  select * into u from ledger.statement_uploads where id = p_upload for update;
  if not found then raise exception '找不到上傳紀錄'; end if;
  if u.status = 'done' then raise exception '這張帳單已處理過'; end if;
  for ln in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    begin
      v_date := (ln->>'date')::date; v_amt := round((ln->>'amount')::numeric);
      v_merchant := left(btrim(regexp_replace(coalesce(ln->>'merchant',''), '\d{8,}', '****', 'g')), 60);  -- 遮掉卡號類長數字
    exception when others then n_bad := n_bad + 1; continue; end;
    if v_amt is null or v_amt = 0 or v_merchant = '' or v_date is null or v_date > current_date + 1 then n_bad := n_bad + 1; continue; end if;
    v_base := 'card:' || u.holder || ':' || v_date || ':' || v_amt || ':' || md5(lower(regexp_replace(v_merchant, '\s', '', 'g')));
    v_n := coalesce((seen->>v_base)::int, 0) + 1; seen := seen || jsonb_build_object(v_base, v_n);
    v_key := v_base || '#' || v_n;
    -- 分類
    v_cat := null; v_review := false;
    select k.category_id into v_cat from ledger.keyword_rules k join ledger.categories c on c.id = k.category_id
      where k.ledger_id = u.ledger_id and c.kind = case when v_amt > 0 then 'expense' else 'income' end
        and position(lower(k.keyword) in lower(v_merchant)) > 0
      order by char_length(k.keyword) desc limit 1;
    if v_cat is null then
      select id into v_cat from ledger.categories
        where ledger_id = u.ledger_id and name = ln->>'category' and kind = case when v_amt > 0 then 'expense' else 'income' end limit 1;
      v_review := v_cat is null or coalesce((ln->>'confidence')::numeric, 0) < 0.8;
    end if;
    insert into ledger.transactions(ledger_id, amount, occurred_on, category_id, note, merchant, source, external_ref, holder, needs_review, created_by)
      values (u.ledger_id, -v_amt, v_date, v_cat, v_merchant, v_merchant, 'card', v_key, u.holder, v_review, u.uploaded_by)
      on conflict (ledger_id, external_ref) where external_ref is not null do nothing
      returning id into v_tx;
    if v_tx is null then n_dup := n_dup + 1; else n_ins := n_ins + 1; if v_review then n_rev := n_rev + 1; end if; end if;
    v_tx := null;
  end loop;
  insert into ledger.import_runs(ledger_id, source, period, title, inserted, duplicates, needs_review, note, created_by)
    values (u.ledger_id, 'card', to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM'),
            coalesce(nullif(p_title, ''), u.holder || ' 的信用卡帳單'), n_ins, n_dup, n_rev,
            case when n_bad > 0 then '無法辨識 ' || n_bad || ' 行' end, null)
    returning id into v_run;
  update ledger.statement_uploads set status = 'done', processed_at = now(), import_run_id = v_run, error = null where id = p_upload;
  return jsonb_build_object('inserted', n_ins, 'duplicates', n_dup, 'needs_review', n_rev, 'bad', n_bad, 'import_run_id', v_run);
end $$;
revoke all on function ledger.import_card_lines(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function ledger.import_card_lines(uuid, jsonb, text) to service_role;

-- created_by 必填：n8n 匯入時用上傳者；上傳者帳號被刪時改為帳本擁有者
create or replace function ledger.fill_card_created_by() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.created_by is null then select owner_id into new.created_by from ledger.ledgers where id = new.ledger_id; end if;
  return new;
end $$;
drop trigger if exists trg_fill_created_by on ledger.transactions;
create trigger trg_fill_created_by before insert on ledger.transactions for each row execute function ledger.fill_card_created_by();

-- ===== 5. 營運看板（Command Center，筆電本機 server.js 以 service role 呼叫）：只回彙總數字，不含商店、備註 =====
create or replace function ledger.dashboard_daily(p_ledger uuid, p_days int default 30)
returns jsonb language sql stable security definer set search_path = '' as $$
  with d as (select ((now() at time zone 'Asia/Taipei')::date - g) as day from generate_series(0, least(greatest(p_days,1), 92) - 1) g),
  daily as (
    select d.day, coalesce(sum(-t.amount) filter (where t.amount < 0), 0)::bigint as expense
    from d left join ledger.transactions t on t.ledger_id = p_ledger and t.occurred_on = d.day
    group by d.day),
  m as (select date_trunc('month', (now() at time zone 'Asia/Taipei')::date)::date as m0),
  bycat as (
    select coalesce(c.name, '未分類') as category, coalesce(c.icon, '❔') as icon, sum(-t.amount)::bigint as total
    from ledger.transactions t left join ledger.categories c on c.id = t.category_id, m
    where t.ledger_id = p_ledger and t.amount < 0 and t.occurred_on >= m.m0
    group by 1, 2 order by 3 desc limit 8)
  select jsonb_build_object(
    'today', (select expense from daily where day = (now() at time zone 'Asia/Taipei')::date),
    'month_expense', (select coalesce(sum(-amount), 0) from ledger.transactions, m where ledger_id = p_ledger and amount < 0 and occurred_on >= m.m0),
    'month_income', (select coalesce(sum(amount), 0) from ledger.transactions, m where ledger_id = p_ledger and amount > 0 and occurred_on >= m.m0),
    'needs_review', (select count(*) from ledger.transactions where ledger_id = p_ledger and needs_review),
    'pending_uploads', (select count(*) from ledger.statement_uploads where ledger_id = p_ledger and status in ('pending','processing')),
    'daily', (select jsonb_agg(jsonb_build_object('day', day, 'expense', expense) order by day) from daily),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'icon', icon, 'total', total)), '[]'::jsonb) from bycat),
    'generated_at', now())
$$;
revoke all on function ledger.dashboard_daily(uuid, int) from public, anon, authenticated;
grant execute on function ledger.dashboard_daily(uuid, int) to service_role;

-- ===== 6. service role（n8n、Command Center）需要的最小權限 =====
grant usage on schema ledger to service_role;
grant select, update on ledger.statement_uploads to service_role;   -- 讀待處理清單、標記 processing／failed
grant select on ledger.categories to service_role;                  -- 辨識時把分類清單給本機模型
