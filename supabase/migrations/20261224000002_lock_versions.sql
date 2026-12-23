-- Step 03 part 2: run ONLY AFTER the new plan API (which saves versions through
-- public.brixine_save_version) is live. Stops clients inserting confirmed versions directly
-- with the public key, which would skip the API's validation.
--
-- UNDO (if the old API has to come back):
--   grant insert on public.plan_versions to authenticated;
--   create policy "Own versions: add" on public.plan_versions for insert to authenticated
--     with check (owner = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.owner = auth.uid()));

drop policy if exists "Own versions: add" on public.plan_versions;
revoke insert, update, delete on public.plan_versions from anon, authenticated;
