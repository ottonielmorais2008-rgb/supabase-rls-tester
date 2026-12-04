-- Demo tables for the Supabase RLS tester.
-- Both tables hold throwaway notes. Each note belongs to one user (owner_id).
-- The tester expects owner-only access: only the owner may read, insert,
-- update or delete their notes. Anonymous visitors and other users get nothing.

-- 1. broken_notes: deliberately misconfigured.
-- RLS is enabled, which looks safe at a glance, but the single policy
-- applies to every role and every row, so it allows everything.
create table public.broken_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  body text not null check (char_length(body) <= 200),
  created_at timestamptz not null default now()
);

alter table public.broken_notes enable row level security;

create policy "Anyone can do anything"
  on public.broken_notes
  for all
  to public
  using (true)
  with check (true);

-- 2. fixed_notes: the corrected version.
-- One policy per operation, only for signed-in users, and every policy
-- compares the row's owner_id with the caller's auth.uid().
create table public.fixed_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  body text not null check (char_length(body) <= 200),
  created_at timestamptz not null default now()
);

create index fixed_notes_owner_id_idx on public.fixed_notes (owner_id);
create index broken_notes_owner_id_idx on public.broken_notes (owner_id);

alter table public.fixed_notes enable row level security;

create policy "Owners can read their notes"
  on public.fixed_notes
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

create policy "Owners can insert their notes"
  on public.fixed_notes
  for insert
  to authenticated
  with check ((select auth.uid()) = owner_id);

create policy "Owners can update their notes"
  on public.fixed_notes
  for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "Owners can delete their notes"
  on public.fixed_notes
  for delete
  to authenticated
  using ((select auth.uid()) = owner_id);
