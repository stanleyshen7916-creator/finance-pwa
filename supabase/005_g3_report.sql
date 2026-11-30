-- 記帳軟體 G3：月報表 RPC（security invoker，RLS 照常生效：非成員只會拿到空結果）
-- 金額慣例：支出為負、收入為正。
create function ledger.monthly_summary(p_ledger uuid, p_month date)
returns table(category_id uuid, category text, icon text, kind text, total bigint, tx_count bigint)
language sql stable security invoker set search_path = '' as $$
  select c.id, coalesce(c.name, case when t.amount < 0 then '未分類支出' else '未分類收入' end), c.icon,
         case when t.amount < 0 then 'expense' else 'income' end,
         sum(abs(t.amount))::bigint, count(*)
  from ledger.transactions t
  left join ledger.categories c on c.id = t.category_id
  where t.ledger_id = p_ledger
    and t.occurred_on >= date_trunc('month', p_month)::date
    and t.occurred_on <  (date_trunc('month', p_month) + interval '1 month')::date
  group by 1, 2, 3, 4
  order by 4, 5 desc
$$;
revoke all on function ledger.monthly_summary(uuid, date) from public, anon;
grant execute on function ledger.monthly_summary(uuid, date) to authenticated;

-- 帳目列表常用的查詢索引已在 001 建立（ledger_id, occurred_on desc）
