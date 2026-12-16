-- Apply only after duplicate review. Duplicate rows abort this migration, never delete history.
begin;
create unique index if not exists copy_one_source_per_user
on public.user_copied_positions(user_id,trader_trade_id) where trader_trade_id is not null;

create or replace function public.reserve_copy_limit() returns trigger
language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  ceiling_usd numeric;
  used_usd numeric;
  day_start timestamptz;
begin
  if new.trader_trade_id is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('copy:' || new.user_id::text,0));
  new.opened_at := clock_timestamp();
  day_start := date_trunc('day',new.opened_at,'UTC');
  select max_daily_copy_usd into ceiling_usd from public.user_followed_traders
    where user_id=new.user_id and trader_id=new.trader_id and auto_copy_enabled is true for update;
  if not found or new.notional_value is null or new.notional_value <= 0
     or new.notional_value::text in ('NaN','Infinity','-Infinity')
     or ceiling_usd::text in ('NaN','Infinity','-Infinity') then
    raise exception 'Copy reservation invalid or disabled';
  end if;
  select coalesce(sum(notional_value),0) into used_usd from public.user_copied_positions
    where user_id=new.user_id and opened_at>=day_start;
  if ceiling_usd is not null and used_usd+new.notional_value > ceiling_usd then
    raise exception 'Daily copy limit exceeded';
  end if;
  return new;
end $$;
drop trigger if exists reserve_copy_limit on public.user_copied_positions;
create trigger reserve_copy_limit before insert on public.user_copied_positions
for each row execute function public.reserve_copy_limit();
commit;
