-- Migration: 0148 — bunkai_atc_latest_results: the latest Run result of each
-- ATC of a Project, derived from Run history (BK-2486)
--
-- WHY: `atcs.status` has no writer (0004 defines it, 0037 states a Run never
-- touches the ATC), so every ATC of the project workbench read Unrun after a
-- Run recorded Pass or Fail on it (BK-789). The AI Product Owner ruled Option A
-- (BK-2486, 2025-11-25): derive the result from Run history when the workbench
-- is read, with the rule the shared ATC card already uses
-- (lib/chat/entity-refs.ts `pickLatestPosition` + `atcExecutionStatus`).
--
-- THE RULE (the SQL twin of the two TS functions, proved equal by a shared
-- fixture, lib/atcs/latest-run-result.fixture.ts):
--   * latest = the Run that started last (`runs.started_at desc`, then
--     `runs.id desc`), then the highest `run_atcs.position` in it (then
--     `run_atcs.id desc`), so an ATC repeated in one Test chain takes the
--     result of its last position;
--   * a `running` Run reads 'running' whatever the position says;
--   * otherwise the position maps passed/failed/blocked/skipped to
--     pass/fail/blocked/skipped and anything else (pending) to 'unrun', so a
--     position without a result never reads pass;
--   * an ATC in no Run is absent from the result (the caller reads it Unrun).
-- Runs count by ATC identity whatever their own `project_id` (a Test chain can
-- span two Projects, PO-1); the Project scopes only WHICH ATCs are read.
-- Deliberately different from bunkai_report_project_coverage (0108), which
-- prefers an executed position: the Coverage report is not changed here.
--
-- SHAPE: one call returns a jsonb array `[{ "atc_id": uuid, "status": text }]`.
-- A single scalar jsonb is not cut by PostgREST's 1000-row cap, so no paging is
-- needed and no ATC is dropped silently. `p_atc_ids` null reads every LIVE ATC
-- of the Project (the explorer); a list reads exactly those ATCs of the
-- Project, live or archived (the ATC page, the archived detail, search hits).
--
-- AUTHORIZATION (ADR-0012-rpc-authorization-invariant): SECURITY DEFINER,
-- search_path = '', step-0 actor bind, Project resolution plus
-- bunkai_assert_actor_can_read_workspace, both failures the identical P0002
-- non-disclosure answer, every ATC read pinned to `a.project_id =
-- p_project_id`, as in 0108. STABLE: it writes nothing.
--
-- Grants: the 0085 default privileges hand every new function to both QA
-- roles; they are revoked here and only `authenticated` (the workbench reads
-- with the signed-in session) and `service_role` (the search route) keep
-- EXECUTE.
--
-- Additive and idempotent (`create or replace`, guarded revokes). The database
-- is shared by staging and production and nothing existing is changed: code on
-- `main` keeps working after this migration.

create or replace function public.bunkai_atc_latest_results(
  p_actor_user_id uuid,
  p_project_id    uuid,
  p_atc_ids       uuid[] default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_result       jsonb;
begin
  -- 0. Actor bind. NULL auth.uid() = service-role / admin client, for which
  --    the parameter IS the identity; a present-but-different uid is a spoof
  --    and collapses into the missing-Project answer (non-disclosure).
  if auth.uid() is not null and auth.uid() <> p_actor_user_id then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;

  -- 1. Resolve the Project, then re-check READ membership. Both failures
  --    raise the identical P0002 (non-disclosure), as in 0108.
  select workspace_id into v_workspace_id
    from public.projects
    where id = p_project_id;
  if v_workspace_id is null then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  perform public.bunkai_assert_actor_can_read_workspace(p_actor_user_id, v_workspace_id);

  with scoped as (
    -- The ATCs asked for, always inside this Project.
    select a.id
      from public.atcs a
      where a.project_id = p_project_id
        and (
          (p_atc_ids is null and a.archived_at is null)
          or (p_atc_ids is not null and a.id = any(p_atc_ids))
        )
  ),
  latest as (
    select distinct on (ra.atc_id)
      ra.atc_id,
      r.status  as run_status,
      ra.status as position_status
      from scoped s
      join public.run_atcs ra on ra.atc_id = s.id
      join public.runs r on r.id = ra.run_id
      order by ra.atc_id,
               r.started_at desc,
               r.id desc,
               ra.position desc,
               ra.id desc
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'atc_id', l.atc_id,
      'status', case
        when l.run_status = 'running' then 'running'
        when l.position_status = 'passed' then 'pass'
        when l.position_status = 'failed' then 'fail'
        when l.position_status = 'blocked' then 'blocked'
        when l.position_status = 'skipped' then 'skipped'
        else 'unrun'
      end
    ) order by l.atc_id
  ), '[]'::jsonb)
  into v_result
  from latest l;

  return v_result;
end;
$$;

revoke execute on function public.bunkai_atc_latest_results(uuid, uuid, uuid[]) from public, anon;
grant execute on function public.bunkai_atc_latest_results(uuid, uuid, uuid[]) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_atc_latest_results(uuid, uuid, uuid[]) from qa_inspector_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_rw') then
    revoke all on function public.bunkai_atc_latest_results(uuid, uuid, uuid[]) from qa_inspector_rw;
  end if;
end
$$;

-- Verification (run by hand after the apply; expected result on each line):
--   select has_function_privilege('anon', 'public.bunkai_atc_latest_results(uuid,uuid,uuid[])', 'EXECUTE');            -- false
--   select has_function_privilege('authenticated', 'public.bunkai_atc_latest_results(uuid,uuid,uuid[])', 'EXECUTE');   -- true
--   select has_function_privilege('service_role', 'public.bunkai_atc_latest_results(uuid,uuid,uuid[])', 'EXECUTE');    -- true
--   select has_function_privilege('qa_inspector_ro', 'public.bunkai_atc_latest_results(uuid,uuid,uuid[])', 'EXECUTE'); -- false
--   select has_function_privilege('qa_inspector_rw', 'public.bunkai_atc_latest_results(uuid,uuid,uuid[])', 'EXECUTE'); -- false
