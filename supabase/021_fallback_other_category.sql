-- 記帳軟體 021：辨識後無法分類的項目先歸「其他支出」（退款／折抵歸「其他收入」），並維持「待確認」讓 Stanley 自己分類（2026-12-03）。
-- 規則順序不變：①關鍵字規則（Stanley 分類過的會回寫成規則）②模型建議的分類 ③都沒有 → 其他支出／其他收入，needs_review = true。
-- 作法：用現有函式定義做字串替換再重建，避免整段重打。還原：用 009／013／017 的函式定義重建。
do $mig$
declare d text; tail_card text; tail_inv text;
begin
  -- 信用卡帳單
  d := pg_get_functiondef('ledger.import_card_lines'::regproc);
  tail_card := E'v_review := v_cat is null or coalesce((ln->>''confidence'')::numeric, 0) < 0.8;\n    end if;';
  if position(tail_card in d) = 0 then raise exception 'import_card_lines 找不到替換位置'; end if;
  d := replace(d, tail_card, tail_card || E'\n    if v_cat is null then\n      select id into v_cat from ledger.categories where ledger_id = u.ledger_id\n        and kind = case when v_amt > 0 then ''expense'' else ''income'' end\n        and name = case when v_amt > 0 then ''其他支出'' else ''其他收入'' end limit 1;\n      v_review := true;\n    end if;');
  execute d;
  -- 發票照片
  d := pg_get_functiondef('ledger.import_invoice_photo'::regproc);
  tail_inv := E'v_review := v_cat is null or coalesce((inv->>''confidence'')::numeric, 0) < 0.8;\n    end if;';
  if position(tail_inv in d) = 0 then raise exception 'import_invoice_photo 找不到替換位置'; end if;
  d := replace(d, tail_inv, tail_inv || E'\n    if v_cat is null then\n      select id into v_cat from ledger.categories where ledger_id = u.ledger_id and kind = ''expense'' and name = ''其他支出'' limit 1;\n      v_review := true;\n    end if;');
  execute d;
end $mig$;
