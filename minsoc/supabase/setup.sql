-- Run this script in Supabase SQL Editor.
-- Then create a confirmed Auth user and promote it to admin using the SQL in README.md.

create table if not exists public.profiles (
  id uuid primary key,
  username text not null,
  role text not null default 'visitor',
  created_at timestamptz not null default now()
);

alter table public.profiles
  add column if not exists username text,
  add column if not exists role text not null default 'visitor',
  add column if not exists created_at timestamptz not null default now();

alter table public.profiles alter column username set not null;

create unique index if not exists profiles_username_lower_idx
  on public.profiles (lower(username));

do $$
declare
  existing_fk record;
begin
  for existing_fk in
    select conname
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and confrelid = 'auth.users'::regclass
      and contype = 'f'
  loop
    execute format('alter table public.profiles drop constraint %I', existing_fk.conname);
  end loop;

  alter table public.profiles
    add constraint profiles_auth_user_id_fkey
    foreign key (id) references auth.users (id) on delete cascade;
end;
$$;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  profile_username text;
begin
  profile_username := coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'username'), ''),
    split_part(new.email, '@', 1)
  );

  insert into public.profiles (id, username, role)
  values (new.id, profile_username, 'visitor')
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'admin'
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Shared tournament state: one row per tournament, readable by signed-in users
-- and writable only by admins.
create table if not exists public.tournament_state (
  id text primary key check (id = 'main'),
  state jsonb not null,
  stopwatch jsonb not null default '{"elapsedMs":0,"startedAt":null}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.tournament_state enable row level security;
revoke all on public.tournament_state from anon;
grant select, insert, update on public.tournament_state to authenticated;
drop policy if exists tournament_state_read on public.tournament_state;
drop policy if exists tournament_state_admin_write on public.tournament_state;
drop policy if exists tournament_state_admin_update on public.tournament_state;
create policy tournament_state_read on public.tournament_state
  for select to authenticated using (true);
create policy tournament_state_admin_write on public.tournament_state
  for insert to authenticated with check ((select public.is_admin()));
create policy tournament_state_admin_update on public.tournament_state
  for update to authenticated using ((select public.is_admin()))
  with check ((select public.is_admin()));

alter table public.profiles enable row level security;
revoke all on public.profiles from anon;
revoke insert, update, delete on public.profiles from authenticated;
grant select on public.profiles to authenticated;

do $$
declare
  existing_policy record;
begin
  for existing_policy in
    select policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = 'profiles'
  loop
    execute format('drop policy %I on public.profiles', existing_policy.policyname);
  end loop;
end;
$$;

create policy profiles_select_self_or_admin
  on public.profiles
  for select
  to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));
