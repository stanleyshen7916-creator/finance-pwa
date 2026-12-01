-- 記帳軟體 013：改成 Stanley 個人使用（2026-12-01，Stanley 指示：不會有家人共享）。
-- 1) 封鎖共享：一般使用者不能再建立／接受邀請、不能改成員權限或移除成員、不能新建或刪除帳本。
--    資料表（ledger_members、invites）與 RLS 保留不刪，可還原（見最後的「還原」註解）。
-- 2) 只保留一本帳：現有那本改名「我的記帳」、類型改 personal。
-- 3) 拿掉持卡人：信用卡明細改記「銀行」（transactions.bank），由 WF-FIN-1 辨識結果帶入；
--    statement_uploads.holder 保留（去重鍵仍用它），App 固定送同一個值。

-- ===== 1. 封鎖共享 =====
revoke execute on function ledger.create_invite(uuid, text, text) from authenticated;
revoke execute on function ledger.accept_invite(text) from authenticated;
revoke update, delete on ledger.ledger_members from authenticated;
revoke insert, delete on ledger.ledgers from authenticated;
delete from ledger.invites;

-- ===== 2. 只保留一本帳 =====
alter table ledger.ledgers disable trigger trg_ledger_guard;
update ledger.ledgers set name = '我的記帳', type = 'personal';
alter table ledger.ledgers enable trigger trg_ledger_guard;

-- ===== 3. 信用卡明細記銀行 =====
alter table ledger.transactions add column if not exists bank text check (bank is null or char_length(bank) <= 20);

drop function if exists ledger.import_card_lines(uuid, jsonb, text);
create or replace function ledger.import_card_lines(p_upload uuid, p_lines jsonb, p_title text default null, p_bank text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u ledger.statement_uploads%rowtype; ln jsonb; v_cat uuid; v_review boolean; v_key text; v_merchant text;
        v_amt bigint; v_date date; n_ins int := 0; n_dup int := 0; n_rev int := 0; n_bad int := 0; v_run uuid; v_tx uuid;
        seen jsonb := '{}'::jsonb; v_base text; v_n int;
        v_bank text := nullif(left(btrim(regexp_replace(coalesce(p_bank, ''), '\d{8,}', '****', 'g')), 20), '');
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
    insert into ledger.transactions(ledger_id, amount, occurred_on, category_id, note, merchant, source, external_ref, holder, bank, needs_review, created_by)
      values (u.ledger_id, -v_amt, v_date, v_cat, v_merchant, v_merchant, 'card', v_key, u.holder, v_bank, v_review, u.uploaded_by)
      on conflict (ledger_id, external_ref) where external_ref is not null do nothing
      returning id into v_tx;
    if v_tx is null then n_dup := n_dup + 1; else n_ins := n_ins + 1; if v_review then n_rev := n_rev + 1; end if; end if;
    v_tx := null;
  end loop;
  insert into ledger.import_runs(ledger_id, source, period, title, inserted, duplicates, needs_review, note, created_by)
    values (u.ledger_id, 'card', to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM'),
            coalesce(nullif(p_title, ''), coalesce(v_bank || ' ', '') || '信用卡帳單'), n_ins, n_dup, n_rev,
            case when n_bad > 0 then '無法辨識 ' || n_bad || ' 行' end, null)
    returning id into v_run;
  update ledger.statement_uploads set status = 'done', processed_at = now(), import_run_id = v_run, error = null where id = p_upload;
  return jsonb_build_object('inserted', n_ins, 'duplicates', n_dup, 'needs_review', n_rev, 'bad', n_bad, 'import_run_id', v_run);
end $$;
revoke all on function ledger.import_card_lines(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function ledger.import_card_lines(uuid, jsonb, text, text) to service_role;

-- ===== 還原（若日後要恢復共享）=====
-- grant execute on function ledger.create_invite(uuid, text, text), ledger.accept_invite(text) to authenticated;
-- grant update, delete on ledger.ledger_members to authenticated; grant insert, delete on ledger.ledgers to authenticated;
