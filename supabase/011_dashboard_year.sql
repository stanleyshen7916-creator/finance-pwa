-- 記帳軟體 011：Command Center 營運看板「家庭記帳」年度消費與同期比較（佇列 44.5 追加，2026-12-01）。
-- 只回彙總數字（年度累計、每月、分類），不含商店與備註；只給 service role（Bridge）呼叫。
-- 「同期」＝去年 1/1 到去年的今天（2/29 遇平年取 2/28）；本月同期＝去年同月 1 日到去年的今天。
create or replace function ledger.dashboard_year(p_ledger uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with p as (
    select (now() at time zone 'Asia/Taipei')::date as today,
           ((now() at time zone 'Asia/Taipei')::date - interval '1 year')::date as ly_today),
  r as (select today, ly_today,
           date_trunc('year', today)::date as y0, date_trunc('year', ly_today)::date as ly0,
           date_trunc('month', today)::date as m0, date_trunc('month', ly_today)::date as lm0 from p),
  t as (
    select tx.amount, tx.occurred_on, tx.category_id
    from ledger.transactions tx, r
    where tx.ledger_id = p_ledger and tx.occurred_on >= r.ly0 and tx.occurred_on <= r.today),
  months as (
    select g as month,
      coalesce(sum(-t.amount) filter (where t.amount < 0 and t.occurred_on >= r.y0 and extract(month from t.occurred_on) = g), 0)::bigint as expense,
      coalesce(sum(-t.amount) filter (where t.amount < 0 and t.occurred_on < r.y0 and extract(month from t.occurred_on) = g), 0)::bigint as last_expense
    from generate_series(1, 12) g cross join r left join t on true
    group by g),
  bycat as (
    select coalesce(c.name, '未分類') as category, coalesce(c.icon, '❔') as icon,
      coalesce(sum(-t.amount) filter (where t.occurred_on >= r.y0), 0)::bigint as total,
      coalesce(sum(-t.amount) filter (where t.occurred_on <= r.ly_today and t.occurred_on < r.y0), 0)::bigint as last_total
    from t cross join r left join ledger.categories c on c.id = t.category_id
    where t.amount < 0
    group by 1, 2)
  select jsonb_build_object(
    'year', extract(year from r.today)::int,
    'as_of', r.today,
    'ytd_expense', (select coalesce(sum(-amount), 0) from t where amount < 0 and occurred_on >= r.y0),
    'ytd_income', (select coalesce(sum(amount), 0) from t where amount > 0 and occurred_on >= r.y0),
    'ytd_count', (select count(*) from t where amount < 0 and occurred_on >= r.y0),
    'last_ytd_expense', (select coalesce(sum(-amount), 0) from t where amount < 0 and occurred_on < r.y0 and occurred_on <= r.ly_today),
    'last_ytd_income', (select coalesce(sum(amount), 0) from t where amount > 0 and occurred_on < r.y0 and occurred_on <= r.ly_today),
    'last_ytd_count', (select count(*) from t where amount < 0 and occurred_on < r.y0 and occurred_on <= r.ly_today),
    'mtd_expense', (select coalesce(sum(-amount), 0) from t where amount < 0 and occurred_on >= r.m0),
    'last_mtd_expense', (select coalesce(sum(-amount), 0) from t where amount < 0 and occurred_on >= r.lm0 and occurred_on <= r.ly_today),
    'months', (select jsonb_agg(jsonb_build_object('month', month, 'expense', expense, 'last_expense', last_expense) order by month) from months),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'icon', icon, 'total', total, 'last_total', last_total) order by total desc, last_total desc), '[]'::jsonb)
                    from (select * from bycat where total > 0 or last_total > 0 order by total desc, last_total desc limit 8) b),
    'generated_at', now())
  from r
$$;
revoke all on function ledger.dashboard_year(uuid) from public, anon, authenticated;
grant execute on function ledger.dashboard_year(uuid) to service_role;
