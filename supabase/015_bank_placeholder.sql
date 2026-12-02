-- 記帳軟體 015：辨識結果的銀行是範例文字（「銀行名稱」等）時當作沒有銀行（2026-12-02，Stanley 手機上傳一張發票照片時發現）。
-- 模型有時會把提示裡的範例文字當成真的銀行名稱（拍的是發票、上面沒有銀行時）。同時把已匯入的資料改回沒有銀行。
create or replace function ledger.import_card_lines(p_upload uuid, p_lines jsonb, p_title text default null, p_bank text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u ledger.statement_uploads%rowtype; ln jsonb; v_cat uuid; v_review boolean; v_key text; v_merchant text;
        v_amt bigint; v_date date; n_ins int := 0; n_dup int := 0; n_rev int := 0; n_bad int := 0; v_run uuid; v_tx uuid;
        seen jsonb := '{}'::jsonb; v_base text; v_n int;
        v_bank text := nullif(left(btrim(regexp_replace(coalesce(p_bank, ''), '\d{8,}', '****', 'g')), 20), '');
        v_title text := p_title;
begin
  if v_bank in ('銀行名稱', '銀行', 'XX銀行', 'null', 'N/A') then v_bank := null; v_title := null; end if;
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
            coalesce(nullif(v_title, ''), coalesce(v_bank || ' ', '') || '信用卡帳單'), n_ins, n_dup, n_rev,
            case when n_bad > 0 then '無法辨識 ' || n_bad || ' 行' end, null)
    returning id into v_run;
  update ledger.statement_uploads set status = 'done', processed_at = now(), import_run_id = v_run, error = null where id = p_upload;
  return jsonb_build_object('inserted', n_ins, 'duplicates', n_dup, 'needs_review', n_rev, 'bad', n_bad, 'import_run_id', v_run);
end $$;
revoke all on function ledger.import_card_lines(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function ledger.import_card_lines(uuid, jsonb, text, text) to service_role;

-- 修正已匯入的資料
update ledger.transactions set bank = null where bank in ('銀行名稱', '銀行', 'XX銀行', 'null', 'N/A');
update ledger.import_runs set title = '信用卡帳單' where title in ('銀行名稱 信用卡帳單', '銀行 信用卡帳單');
