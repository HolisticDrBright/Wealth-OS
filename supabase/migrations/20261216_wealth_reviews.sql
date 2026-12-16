begin;
create table public.wealth_reviews (
  user_id uuid not null references auth.users on delete cascade,
  period date not null check(extract(day from period)=1),
  income numeric, expenses numeric, row_count bigint not null,
  checked_at timestamptz not null default now(),
  primary key(user_id,period)
);
create table public.wealth_books (
  user_id uuid not null references auth.users on delete cascade,
  period date not null check(extract(day from period)=1),
  entity text not null check(length(entity) between 1 and 60),
  gross numeric not null check(gross between 0 and 1e12),
  refunds numeric not null check(refunds between 0 and 1e12),
  expenses numeric not null check(expenses between 0 and 1e12),
  draws numeric not null check(draws between 0 and 1e12),
  tax_paid numeric not null check(tax_paid between 0 and 1e12),
  updated_at timestamptz not null default now(),
  primary key(user_id,period,entity)
);
alter table public.wealth_reviews enable row level security;
alter table public.wealth_books enable row level security;
revoke all on public.wealth_books,public.wealth_reviews from public,anon,authenticated;
grant select on public.wealth_reviews to authenticated;
grant select,insert,update,delete on public.wealth_books to authenticated;
grant select,insert,update on public.wealth_reviews to service_role;
create policy read_own_review on public.wealth_reviews for select to authenticated using(user_id=auth.uid());
create policy own_books on public.wealth_books for all to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());

-- Run daily to pick up late transactions. Only the first successful insert creates an alert.
create function public.refresh_wealth_reviews() returns bigint
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  stop_day date := date_trunc('month',now() at time zone 'UTC')::date;
  first_day date := (stop_day - interval '1 month')::date;
  created bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('wealth_reviews',0));
  with added as (
    insert into public.wealth_reviews(user_id,period,income,expenses,row_count)
    select t.user_id,first_day,
      coalesce(sum(t.amount) filter(where t.type='income'),0),
      coalesce(sum(t.amount) filter(where t.type='expense'),0),count(*)
    from public.transactions t where t.date>=first_day and t.date<stop_day
    group by t.user_id having bool_and(t.amount >= 0 and t.amount::text not in ('NaN','Infinity'))
    on conflict do nothing returning user_id
  )
  insert into public.alerts(user_id,type,title,body,severity,action_url)
    select user_id,'system','Monthly review ready',to_char(first_day,'FMMonth YYYY') || ' recorded cash flow is ready to review.','info','/plan' from added;
  get diagnostics created = row_count;
  with totals as (
    select r.user_id,count(t.user_id) as n,
      bool_and(t.amount>=0 and t.amount::text not in ('NaN','Infinity')) as valid,
      coalesce(sum(t.amount) filter(where t.type='income'),0) as inc,
      coalesce(sum(t.amount) filter(where t.type='expense'),0) as exp
    from public.wealth_reviews r left join public.transactions t
      on r.user_id=t.user_id and t.date>=first_day and t.date<stop_day
    where r.period=first_day group by r.user_id
  )
  update public.wealth_reviews r set income=case when valid then inc end,
    expenses=case when valid then exp end,row_count=n,checked_at=now()
    from totals where r.user_id=totals.user_id and r.period=first_day;
  return created;
end $$;
revoke execute on function public.refresh_wealth_reviews() from public,anon,authenticated;
grant execute on function public.refresh_wealth_reviews() to service_role;
commit;
