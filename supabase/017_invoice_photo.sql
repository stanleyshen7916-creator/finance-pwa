-- 記帳軟體 017：發票照片上傳（2026-12-02，Stanley：發票也必須列為會上傳的資料之一）。
-- 1) statement_uploads 加「種類」：card（信用卡帳單，預設）／invoice（發票）。App 上傳時指定，n8n 依種類用不同提示詞與匯入 RPC。
-- 2) import_invoice_photo：n8n（service role）把發票照片辨識結果匯入。
--    - 同一帳本同一發票號碼只記一次，和 CSV 匯入共用去重（external_ref＝發票號碼）；沒有號碼時用「賣方＋日期＋總額」的雜湊。
--    - 帳目金額以發票「總計」為準（沒有就用品項加總）；品項寫進 transaction_items。
--    - 分類：關鍵字規則（賣方＋品項）＞ 模型建議且信心 ≥ 0.8 ＞ 標「待確認」。來源 source＝'ocr'。
alter table ledger.statement_uploads add column if not exists kind text not null default 'card' check (kind in ('card', 'invoice'));

create or replace function ledger.import_invoice_photo(p_upload uuid, p_invoices jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u ledger.statement_uploads%rowtype; inv jsonb; it jsonb; v_items jsonb; v_total bigint; v_sum bigint; v_stated bigint;
        v_date date; v_seller text; v_no text; v_ref text; v_tax text; v_cat uuid; v_review boolean; v_tx uuid; v_hay text; v_first text;
        n_ins int := 0; n_dup int := 0; n_rev int := 0; n_bad int := 0; i int; v_run uuid;
begin
  select * into u from ledger.statement_uploads where id = p_upload for update;
  if not found then raise exception '找不到上傳紀錄'; end if;
  if u.status = 'done' then raise exception '這張照片已處理過'; end if;
  for inv in select * from jsonb_array_elements(coalesce(p_invoices, '[]'::jsonb)) loop
    begin
      v_date := (inv->>'date')::date;
      v_seller := left(btrim(regexp_replace(coalesce(inv->>'seller', ''), '\d{9,}', '****', 'g')), 60);
      v_items := coalesce(inv->'items', '[]'::jsonb);
      select coalesce(sum((x->>'amount')::bigint), 0) into v_sum from jsonb_array_elements(v_items) x;
      v_stated := case when coalesce(inv->>'total', '') <> '' then round((inv->>'total')::numeric)::bigint end;
      v_total := coalesce(nullif(v_stated, 0), v_sum);
    exception when others then n_bad := n_bad + 1; continue; end;
    if v_date is null or v_date > current_date + 1 or v_date < current_date - 800 or v_total is null or v_total = 0 then n_bad := n_bad + 1; continue; end if;
    if jsonb_array_length(v_items) = 0 then
      v_items := jsonb_build_array(jsonb_build_object('name', coalesce(nullif(v_seller, ''), '發票'), 'amount', v_total));
    end if;
    v_no := upper(btrim(coalesce(inv->>'no', '')));
    v_ref := case when v_no ~ '^[A-Z]{2}[0-9]{8}$' then v_no
                  else 'photo:' || md5(lower(regexp_replace(v_seller, '\s', '', 'g')) || v_date || ':' || v_total) end;
    v_tax := case when coalesce(inv->>'seller_tax_id', '') ~ '^[0-9]{8}$' then inv->>'seller_tax_id' end;
    v_first := left(coalesce(v_items->0->>'name', ''), 60);
    -- 分類
    v_hay := lower(v_seller || ' ' || coalesce((select string_agg(x->>'name', ' ') from jsonb_array_elements(v_items) x), ''));
    v_cat := null; v_review := false;
    select k.category_id into v_cat from ledger.keyword_rules k join ledger.categories c on c.id = k.category_id
      where k.ledger_id = u.ledger_id and c.kind = 'expense' and position(lower(k.keyword) in v_hay) > 0
      order by char_length(k.keyword) desc limit 1;
    if v_cat is null then
      select id into v_cat from ledger.categories where ledger_id = u.ledger_id and name = inv->>'category' and kind = 'expense' limit 1;
      v_review := v_cat is null or coalesce((inv->>'confidence')::numeric, 0) < 0.8;
    end if;
    insert into ledger.transactions(ledger_id, amount, occurred_on, category_id, note, source, external_ref, merchant, merchant_tax_id, needs_review, created_by)
      values (u.ledger_id, -v_total, v_date, v_cat, nullif(v_first, ''), 'ocr', v_ref, nullif(v_seller, ''), v_tax, v_review, u.uploaded_by)
      on conflict (ledger_id, external_ref) where external_ref is not null do nothing
      returning id into v_tx;
    if v_tx is null then n_dup := n_dup + 1; continue; end if;
    i := 0;
    for it in select * from jsonb_array_elements(v_items) loop
      begin
        i := i + 1;
        insert into ledger.transaction_items(transaction_id, ledger_id, line_no, name, qty, unit_price, amount)
          values (v_tx, u.ledger_id, i, left(coalesce(it->>'name', '品項'), 80), nullif(it->>'qty', '')::numeric, nullif(it->>'price', '')::numeric, round((it->>'amount')::numeric)::bigint);
      exception when others then i := i - 1; end;   -- 單一品項格式不對就略過，帳目本身照記
    end loop;
    n_ins := n_ins + 1; if v_review then n_rev := n_rev + 1; end if; v_tx := null;
  end loop;
  insert into ledger.import_runs(ledger_id, source, period, title, inserted, duplicates, needs_review, note, created_by)
    values (u.ledger_id, 'invoice', to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM'), '發票照片', n_ins, n_dup, n_rev,
            case when n_bad > 0 then '無法辨識 ' || n_bad || ' 張' end, null)
    returning id into v_run;
  update ledger.statement_uploads set status = 'done', processed_at = now(), import_run_id = v_run, error = null where id = p_upload;
  return jsonb_build_object('inserted', n_ins, 'duplicates', n_dup, 'needs_review', n_rev, 'bad', n_bad, 'import_run_id', v_run);
end $$;
revoke all on function ledger.import_invoice_photo(uuid, jsonb) from public, anon, authenticated;
grant execute on function ledger.import_invoice_photo(uuid, jsonb) to service_role;
