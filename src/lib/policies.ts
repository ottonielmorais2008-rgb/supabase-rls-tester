import type { TableName } from "./matrix.js";

/**
 * The RLS setup of each demo table, as written in
 * supabase/migrations/20261204170000_rls_demo_tables.sql.
 * A test checks that these snippets match the migration file.
 */
export const TABLE_POLICY_SQL: Record<TableName, string> = {
  broken_notes: `alter table public.broken_notes enable row level security;

create policy "Anyone can do anything"
  on public.broken_notes
  for all
  to public
  using (true)
  with check (true);`,
  fixed_notes: `alter table public.fixed_notes enable row level security;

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
  using ((select auth.uid()) = owner_id);`,
};

export function ownerOnlyFixSql(table: string): string {
  return `drop policy if exists "Anyone can do anything" on public.${table};

create policy "Owners can read their notes" on public.${table}
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "Owners can insert their notes" on public.${table}
  for insert to authenticated with check ((select auth.uid()) = owner_id);
create policy "Owners can update their notes" on public.${table}
  for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "Owners can delete their notes" on public.${table}
  for delete to authenticated using ((select auth.uid()) = owner_id);`;
}
