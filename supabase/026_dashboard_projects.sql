-- 記帳軟體 026：Command Center 營運看板「我的記帳｜專案」分析（2026-12-28，Stanley 同意後已套用到 stanley-finance）。可重複執行。
-- 只新增一個唯讀函式，不改任何資料表與資料。只回彙總數字（專案名稱、金額、筆數、日期範圍、分類合計），不含商店與備註。
-- 只給 service role（Command Center 後端）呼叫。跨月份合計，排除已合併的重複（與 App 的 project_totals 一致）。
-- 還原：drop function ledger.dashboard_projects(uuid);
create or replace function ledger.dashboard_projects(p_ledger uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with t as (
    select tx.project_id, tx.category_id, tx.amount, tx.occurred_on
    from ledger.transactions tx
    where tx.ledger_id = p_ledger and tx.project_id is not null and tx.dup_of is null),
  tot as (
    select project_id,
      coalesce(sum(-amount) filter (where amount < 0), 0)::bigint as expense,
      coalesce(sum(amount) filter (where amount > 0), 0)::bigint as income,
      count(*) as tx_count, min(occurred_on) as first_on, max(occurred_on) as last_on
    from t group by project_id),
  cat as (
    select t.project_id, coalesce(c.name, '未分類') as category, coalesce(c.icon, '❔') as icon, sum(-t.amount)::bigint as total
    from t left join ledger.categories c on c.id = t.category_id
    where t.amount < 0
    group by 1, 2, 3)
  select jsonb_build_object(
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', p.id, 'name', p.name, 'icon', p.icon, 'closed', p.closed,
          'expense', coalesce(tot.expense, 0), 'income', coalesce(tot.income, 0), 'tx_count', coalesce(tot.tx_count, 0),
          'first_on', tot.first_on, 'last_on', tot.last_on,
          'by_category', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'icon', icon, 'total', total) order by total desc)
                                   from cat where cat.project_id = p.id), '[]'::jsonb))
        order by coalesce(tot.expense, 0) desc, p.created_at desc)
      from ledger.projects p left join tot on tot.project_id = p.id
      where p.ledger_id = p_ledger), '[]'::jsonb),
    'generated_at', now())
$$;
revoke all on function ledger.dashboard_projects(uuid) from public, anon, authenticated;
grant execute on function ledger.dashboard_projects(uuid) to service_role;
notify pgrst, 'reload schema';
