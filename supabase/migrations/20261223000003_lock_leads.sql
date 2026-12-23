-- M1 step 2: run ONLY AFTER the new website (lead form posts to the API) is live.
-- Stops anyone inserting leads straight into the table with the public key; leads then
-- arrive only through the API (Turnstile + per-IP limit + public.brixine_submit_lead).
--
-- UNDO (if the old website has to come back):
--   grant insert on public.leads to anon, authenticated;
--   create policy "Anyone can submit a lead" on public.leads for insert to anon, authenticated with check (true);

drop policy if exists "Anyone can submit a lead" on public.leads;
revoke insert on public.leads from anon, authenticated;
