-- 0170_runs_realtime_replication.sql — BK-3620: announce a run's own changes, so an open run page sees it close
--
-- 0043 published run_atcs and run_steps only. Finishing or aborting a run whose steps all
-- have a result updates nothing but its runs row, so a person watching the page was never
-- told. This adds runs to the publication, as 0043 anticipated for a live abort or finish.
--
-- Who receives it: Realtime applies the subscriber's own read policy to every event, and
-- runs_select_workspace_member (0031) gates SELECT on active workspace membership, so a
-- subscriber only hears about a run it can already read. No policy, grant or row changes.
-- The page re-reads the run on an event and never merges the payload, so the default
-- REPLICA IDENTITY is enough.
--
-- Additive and idempotent: a re-apply is a no-op (the 0104 and 0133 guard shape).

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'runs'
  ) then
    alter publication supabase_realtime add table public.runs;
  end if;
end;
$$;
