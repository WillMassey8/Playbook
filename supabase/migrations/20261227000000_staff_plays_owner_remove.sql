-- PLA-60: only the Head Coach (staff owner) can remove plays from a staff playbook,
-- and the Head Coach can put a removed play back (Undo) with its original "Saved by" credit.
drop policy if exists "staff_plays_delete_saver_or_owner" on public.staff_plays;
drop policy if exists "staff_plays_delete_owner" on public.staff_plays;
create policy "staff_plays_delete_owner" on public.staff_plays
  for delete to authenticated
  using (public._is_staff_owner(staff_id, (select auth.uid())));

drop policy if exists "staff_plays_insert_owner" on public.staff_plays;
create policy "staff_plays_insert_owner" on public.staff_plays
  for insert to authenticated
  with check (public._is_staff_owner(staff_id, (select auth.uid())));
