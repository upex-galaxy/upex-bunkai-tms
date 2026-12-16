-- Test failpoints. Only the service role can arm or clear them.
--
--   sign_out.revoke_pats (per user):
--     insert into public.bunkai_test_user_failpoints (name, user_id)
--     values ('sign_out.revoke_pats', '<user-id>');
--     delete from public.bunkai_test_user_failpoints
--      where name = 'sign_out.revoke_pats' and user_id = '<user-id>';
--
--   sign_out.end_sessions (per user):
--     insert into public.bunkai_test_user_failpoints (name, user_id)
--     values ('sign_out.end_sessions', '<user-id>');
--     delete from public.bunkai_test_user_failpoints
--      where name = 'sign_out.end_sessions' and user_id = '<user-id>';
--
--   atc_latest_results.read (per workspace):
--     insert into public.bunkai_test_failpoints (name, workspace_id)
--     values ('atc_latest_results.read', '<workspace-id>');
--     delete from public.bunkai_test_failpoints
--      where name = 'atc_latest_results.read' and workspace_id = '<workspace-id>';

create table if not exists public.bunkai_test_user_failpoints (
  name       text not null,
  user_id    uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (name, user_id)
);

alter table public.bunkai_test_user_failpoints enable row level security;

revoke all on public.bunkai_test_user_failpoints from public, anon, authenticated;
grant select, insert, delete on public.bunkai_test_user_failpoints to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on public.bunkai_test_user_failpoints from qa_inspector_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_rw') then
    revoke all on public.bunkai_test_user_failpoints from qa_inspector_rw;
  end if;
end;
$$;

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

  if exists (
    select 1 from public.bunkai_test_failpoints f
     where f.name = 'atc_latest_results.read'
       and f.workspace_id = v_workspace_id
  ) then
    raise exception 'test_failpoint' using errcode = 'P0001';
  end if;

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
