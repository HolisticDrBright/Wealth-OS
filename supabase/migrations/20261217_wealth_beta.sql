alter table public.user_settings add column if not exists jurisdiction text
 check (jurisdiction in ('us','eu','uk','sg','au','other'));
create table public.wealth_beta (
 user_id uuid primary key references auth.users(id) on delete cascade,
 expires_at timestamptz not null,
 revoked_at timestamptz,
 created_at timestamptz not null default now()
);
alter table public.wealth_beta enable row level security;
revoke all on public.wealth_beta from public, anon, authenticated;
grant select on public.wealth_beta to authenticated;
grant all on public.wealth_beta to service_role;
create policy own_membership on public.wealth_beta for select to authenticated using(user_id=auth.uid());