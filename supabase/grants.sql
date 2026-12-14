-- Run this if the setup check shows the tables in red.
-- Newer Supabase projects don't give the website (anon / authenticated roles)
-- access to tables created in SQL. These lines grant exactly what the site needs.
grant usage on schema public to anon, authenticated;
grant insert on public.leads to anon, authenticated;
grant select, insert, update, delete on public.projects   to authenticated;
grant select, insert, delete         on public.plan_files to authenticated;
-- Security rules (row level security) still apply on top of these grants:
-- visitors can add leads but never read them, and each guest sees only their own projects.
notify pgrst, 'reload schema';
