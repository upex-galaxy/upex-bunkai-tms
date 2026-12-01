-- 0153_project_runs_export.sql (BK-2717)
--
-- Export every Run of a Project that matches the report filters, for the CSV
-- download behind GET /api/v1/projects/{id}/runs/export.
--
--   * bunkai_export_project_runs   the whole filtered set as one JSON value,
--                                  newest first, refused above p_max_rows
--
-- Filters, their meaning and the order are those of bunkai_report_project_runs
-- (latest definition: 0138_project_repository_url.sql): UTC calendar days with
-- both bounds inclusive, exact module, exact case-sensitive branch, status and
-- executor as sets, `started_at desc, id desc`. Nothing else changes.
--
-- One snapshot: the function is STABLE, so every statement in it reads the
-- snapshot of the calling query. A Run created or finished while the export
-- runs is not mixed into the file.
--
-- Bounded work: p_max_rows is clamped to 0..5000 and at most p_max_rows + 1
-- rows are read, whoever calls the function. When the probe row is present the
-- answer carries `over_limit = true` and no items, so an oversized set never
-- leaves the database and the caller refuses it whole.
--
-- RPC AUTHORIZATION (ADR-0012, rpc-authorization.md section 4, the six answers):
--   1. SECURITY INVOKER, like bunkai_list_workspace_runs (0127) and
--      bunkai_list_project_branches (0138): the RLS policies of projects, runs,
--      modules and project_environments decide the workspace (any active member
--      of a live workspace, viewers included), the same membership the report
--      checks.
--   2. No identity parameter at all. The route calls it with the caller's own
--      RLS-scoped client (ADR-0001), for a cookie session and a PAT alike.
--   3. No actor bind is needed: there is no actor parameter to spoof.
--   4. Every returned row is a runs row visible through the caller's RLS AND
--      carrying project_id = p_project_id, so neither a sibling Project of the
--      same workspace nor another workspace can appear. Module and environment
--      names are read through RLS as well.
--   5. A Project that does not exist and one the caller cannot see raise the
--      same P0002; the route answers one identical 404.
--   6. lib/runs/runs-export-isolation.test.ts proves it against the real
--      database.

create or replace function public.bunkai_export_project_runs(
  p_project_id    uuid,
  p_date_from     date default null,
  p_date_to       date default null,
  p_module_id     uuid default null,
  p_status        text[] default null,
  p_executor_mode text[] default null,
  p_branch        text default null,
  p_max_rows      int default 5000
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_slug       text;
  v_max_rows   int;
  v_fetched    int;
  v_items      jsonb;
begin
  select p.slug into v_slug
    from public.projects p
   where p.id = p_project_id;
  if v_slug is null then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;

  v_max_rows := least(greatest(coalesce(p_max_rows, 5000), 0), 5000);

  with filtered as (
    select r.id, r.test_title, r.module_id, r.environment_id, r.executor_mode,
           r.status, r.started_at, r.finished_at, r.ci_branch
      from public.runs r
     where r.project_id = p_project_id
       and (p_date_from is null or r.started_at::date >= p_date_from)
       and (p_date_to is null or r.started_at::date <= p_date_to)
       and (p_module_id is null or r.module_id = p_module_id)
       and (p_status is null or r.status = any(p_status))
       and (p_executor_mode is null or r.executor_mode = any(p_executor_mode))
       and (p_branch is null or r.ci_branch = p_branch)
     order by r.started_at desc, r.id desc
     limit v_max_rows + 1
  )
  select count(*),
         coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', f.id,
               'test_title', f.test_title,
               'branch', f.ci_branch,
               'module_name', m.name,
               'environment_name', pe.name,
               'executor_mode', f.executor_mode,
               'status', f.status,
               'started_at', f.started_at,
               'finished_at', f.finished_at
             ) order by f.started_at desc, f.id desc),
           '[]'::jsonb)
    into v_fetched, v_items
    from filtered f
    left join public.modules m on m.id = f.module_id
    left join public.project_environments pe on pe.id = f.environment_id;

  if v_fetched > v_max_rows then
    return jsonb_build_object('project_slug', v_slug, 'over_limit', true, 'items', null);
  end if;

  return jsonb_build_object('project_slug', v_slug, 'over_limit', false, 'items', v_items);
end;
$$;

revoke execute on function public.bunkai_export_project_runs(
  uuid, date, date, uuid, text[], text[], text, int
) from public, anon;
grant execute on function public.bunkai_export_project_runs(
  uuid, date, date, uuid, text[], text[], text, int
) to authenticated, service_role;

-- Verification (run by hand after the apply; expected result on each line):
--   select has_function_privilege('anon', 'public.bunkai_export_project_runs(uuid,date,date,uuid,text[],text[],text,int)', 'EXECUTE');           -- false
--   select has_function_privilege('authenticated', 'public.bunkai_export_project_runs(uuid,date,date,uuid,text[],text[],text,int)', 'EXECUTE');  -- true
--   select prosecdef, provolatile from pg_proc where proname = 'bunkai_export_project_runs';                                                   -- false, s
