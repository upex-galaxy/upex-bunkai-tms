-- 0174_test_plan_archive_restore: archive hides a Test Plan and makes it read-only; restore undoes it. Additive and idempotent; SQLSTATE 45607 test_plan_archived, 45608 test_plan_name_archived (DETAIL carries the archived plan's name).

alter table public.test_plans
  add column if not exists archived_at timestamptz;

alter table public.test_plans
  add column if not exists archived_by uuid references auth.users(id) on delete set null;

comment on column public.test_plans.archived_at is
  'When the Test Plan was archived. NULL while active. Written only by bunkai_archive_test_plan and bunkai_restore_test_plan.';
comment on column public.test_plans.archived_by is
  'Who archived the Test Plan. NULL while active.';

create or replace function public.bunkai_archive_test_plan(p_test_plan_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_name         text;
  v_archived_at  timestamptz;
  v_archived_by  uuid;
  v_changed      boolean := false;
begin
  select workspace_id into v_workspace_id
    from public.test_plans
    where id = p_test_plan_id;
  if v_workspace_id is null then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select name, archived_at, archived_by
    into v_name, v_archived_at, v_archived_by
    from public.test_plans
    where id = p_test_plan_id
    for update;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is null then
    v_archived_at := now();
    v_archived_by := auth.uid();
    v_changed := true;

    update public.test_plans
      set archived_at = v_archived_at,
          archived_by = v_archived_by
      where id = p_test_plan_id;

    insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
    values (v_workspace_id, auth.uid(), 'test_plan', p_test_plan_id, 'test_plan.archived',
            jsonb_build_object('name', v_name));
  end if;

  return jsonb_build_object(
    'id', p_test_plan_id,
    'name', v_name,
    'archived_at', v_archived_at,
    'archived_by', v_archived_by,
    'changed', v_changed
  );
end;
$$;

create or replace function public.bunkai_restore_test_plan(p_test_plan_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_name         text;
  v_archived_at  timestamptz;
  v_changed      boolean := false;
begin
  select workspace_id into v_workspace_id
    from public.test_plans
    where id = p_test_plan_id;
  if v_workspace_id is null then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select name, archived_at
    into v_name, v_archived_at
    from public.test_plans
    where id = p_test_plan_id
    for update;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is not null then
    v_changed := true;

    update public.test_plans
      set archived_at = null,
          archived_by = null
      where id = p_test_plan_id;

    insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
    values (v_workspace_id, auth.uid(), 'test_plan', p_test_plan_id, 'test_plan.restored',
            jsonb_build_object('name', v_name));
  end if;

  return jsonb_build_object(
    'id', p_test_plan_id,
    'name', v_name,
    'archived_at', null,
    'archived_by', null,
    'changed', v_changed
  );
end;
$$;

revoke execute on function public.bunkai_archive_test_plan(uuid) from public, anon, service_role;
grant execute on function public.bunkai_archive_test_plan(uuid) to authenticated;
revoke execute on function public.bunkai_restore_test_plan(uuid) from public, anon, service_role;
grant execute on function public.bunkai_restore_test_plan(uuid) to authenticated;

create or replace function public.bunkai_create_test_plan(
  p_project_id  uuid,
  p_name        text,
  p_description text default '',
  p_goal        text default ''
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_name         text;
  v_goal         text;
  v_description  text := coalesce(p_description, '');
  v_archived_name text;
  v_row          public.test_plans%rowtype;
begin
  select workspace_id into v_workspace_id from public.projects where id = p_project_id;
  if v_workspace_id is null then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_name := btrim(regexp_replace(coalesce(p_name, ''), '[\t\n\v\f\r ]+', ' ', 'g'));
  v_goal := btrim(regexp_replace(coalesce(p_goal, ''), '[\t\n\v\f\r ]+', ' ', 'g'));
  if char_length(v_name) < 1 or char_length(v_name) > 100 then
    raise exception 'test_plan_name_length' using errcode = '45600';
  end if;
  if char_length(v_description) > 500 then
    raise exception 'test_plan_description_length' using errcode = '45601';
  end if;
  if char_length(v_goal) > 100 then
    raise exception 'test_plan_goal_length' using errcode = '45602';
  end if;

  select tp.name into v_archived_name
    from public.test_plans tp
    where tp.project_id = p_project_id
      and lower(tp.name) = lower(v_name)
      and tp.archived_at is not null
    limit 1;
  if v_archived_name is not null then
    raise exception 'test_plan_name_archived' using errcode = '45608', detail = v_archived_name;
  end if;

  insert into public.test_plans (workspace_id, project_id, name, description, goal, created_by)
  values (v_workspace_id, p_project_id, v_name, v_description, v_goal, auth.uid())
  returning * into v_row;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (v_workspace_id, auth.uid(), 'test_plan', v_row.id, 'test_plan.created',
          jsonb_build_object('name', v_row.name, 'goal', v_row.goal));

  return jsonb_build_object(
    'id', v_row.id, 'project_id', v_row.project_id, 'name', v_row.name,
    'description', v_row.description, 'goal', v_row.goal, 'status', v_row.status,
    'created_by', v_row.created_by, 'created_at', v_row.created_at
  );
end;
$$;

revoke execute on function public.bunkai_create_test_plan(uuid, text, text, text) from public, anon;
grant execute on function public.bunkai_create_test_plan(uuid, text, text, text) to authenticated;

create or replace function public.bunkai_update_test_plan(
  p_test_plan_id uuid,
  p_name         text,
  p_description  text default '',
  p_goal         text default ''
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace_id        uuid;
  v_project_id          uuid;
  v_status              text;
  v_archived_at         timestamptz;
  v_archived_name       text;
  v_current_name        text;
  v_current_description text;
  v_current_goal        text;
  v_name                text;
  v_goal                text;
  v_description         text := coalesce(p_description, '');
  v_payload             jsonb := '{}'::jsonb;
  v_row                 public.test_plans%rowtype;
begin
  select workspace_id, project_id, status, archived_at, name, description, goal
    into v_workspace_id, v_project_id, v_status, v_archived_at, v_current_name, v_current_description, v_current_goal
    from public.test_plans where id = p_test_plan_id for update;
  if v_workspace_id is null then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is not null then
    raise exception 'test_plan_archived' using errcode = '45607';
  end if;

  if v_status <> 'open' then
    raise exception 'test_plan_not_open' using errcode = '45603';
  end if;

  v_name := btrim(regexp_replace(coalesce(p_name, ''), '[\t\n\v\f\r ]+', ' ', 'g'));
  v_goal := btrim(regexp_replace(coalesce(p_goal, ''), '[\t\n\v\f\r ]+', ' ', 'g'));
  if char_length(v_name) < 1 or char_length(v_name) > 100 then
    raise exception 'test_plan_name_length' using errcode = '45600';
  end if;
  if char_length(v_description) > 500 then
    raise exception 'test_plan_description_length' using errcode = '45601';
  end if;
  if char_length(v_goal) > 100 then
    raise exception 'test_plan_goal_length' using errcode = '45602';
  end if;

  select tp.name into v_archived_name
    from public.test_plans tp
    where tp.project_id = v_project_id
      and tp.id <> p_test_plan_id
      and lower(tp.name) = lower(v_name)
      and tp.archived_at is not null
    limit 1;
  if v_archived_name is not null then
    raise exception 'test_plan_name_archived' using errcode = '45608', detail = v_archived_name;
  end if;

  update public.test_plans
    set name = v_name,
        description = v_description,
        goal = v_goal
    where id = p_test_plan_id
    returning * into v_row;

  if v_name is distinct from v_current_name then
    v_payload := v_payload || jsonb_build_object('name', v_name);
  end if;
  if v_description is distinct from v_current_description then
    v_payload := v_payload || jsonb_build_object('description', v_description);
  end if;
  if v_goal is distinct from v_current_goal then
    v_payload := v_payload || jsonb_build_object('goal', v_goal);
  end if;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (v_workspace_id, auth.uid(), 'test_plan', v_row.id, 'test_plan.updated', v_payload);

  return jsonb_build_object(
    'id', v_row.id, 'project_id', v_row.project_id, 'name', v_row.name,
    'description', v_row.description, 'goal', v_row.goal, 'status', v_row.status,
    'created_by', v_row.created_by, 'created_at', v_row.created_at
  );
end;
$$;

revoke execute on function public.bunkai_update_test_plan(uuid, text, text, text) from public, anon;
grant execute on function public.bunkai_update_test_plan(uuid, text, text, text) to authenticated;

create or replace function public.bunkai_duplicate_test_plan(
  p_test_plan_id uuid,
  p_name         text,
  p_description  text default null,
  p_goal         text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source      public.test_plans%rowtype;
  v_name        text;
  v_goal        text;
  v_description text;
  v_archived_name text;
  v_row         public.test_plans%rowtype;
  v_members     int;
  v_copied      int;
begin
  select * into v_source
    from public.test_plans
    where id = p_test_plan_id
    for share;
  if v_source.id is null or not public.bunkai_is_workspace_member(v_source.workspace_id) then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_source.workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_name := btrim(regexp_replace(coalesce(p_name, ''), '[\t\n\v\f\r ]+', ' ', 'g'));
  v_goal := btrim(regexp_replace(coalesce(p_goal, v_source.goal), '[\t\n\v\f\r ]+', ' ', 'g'));
  v_description := coalesce(p_description, v_source.description);
  if char_length(v_name) < 1 or char_length(v_name) > 100 then
    raise exception 'test_plan_name_length' using errcode = '45600';
  end if;
  if char_length(v_description) > 500 then
    raise exception 'test_plan_description_length' using errcode = '45601';
  end if;
  if char_length(v_goal) > 100 then
    raise exception 'test_plan_goal_length' using errcode = '45602';
  end if;

  perform 1
    from public.tests t
    where t.id in (select m.test_id from public.test_plan_tests m where m.test_plan_id = v_source.id)
    order by t.id
    for share;

  select tp.name into v_archived_name
    from public.test_plans tp
    where tp.project_id = v_source.project_id
      and lower(tp.name) = lower(v_name)
      and tp.archived_at is not null
    limit 1;
  if v_archived_name is not null then
    raise exception 'test_plan_name_archived' using errcode = '45608', detail = v_archived_name;
  end if;

  insert into public.test_plans (workspace_id, project_id, name, description, goal, created_by)
  values (v_source.workspace_id, v_source.project_id, v_name, v_description, v_goal, auth.uid())
  returning * into v_row;

  select count(*) into v_members
    from public.test_plan_tests m
    where m.test_plan_id = v_source.id;

  insert into public.test_plan_tests (test_plan_id, test_id, added_by, created_at)
  select v_row.id, s.test_id, auth.uid(), v_row.created_at + s.position * interval '1 microsecond'
    from (
      select m.test_id, row_number() over (order by m.created_at, m.id) as position
        from public.test_plan_tests m
        join public.tests t on t.id = m.test_id
        where m.test_plan_id = v_source.id
          and t.archived_at is null
    ) s;
  get diagnostics v_copied = row_count;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_row.workspace_id, auth.uid(), 'test_plan', v_row.id, 'test_plan.created',
    jsonb_build_object(
      'name', v_row.name,
      'goal', v_row.goal,
      'source_test_plan_id', v_source.id,
      'copied_count', v_copied,
      'left_out_count', v_members - v_copied
    )
  );

  return jsonb_build_object(
    'test_plan', jsonb_build_object(
      'id', v_row.id, 'project_id', v_row.project_id, 'name', v_row.name,
      'description', v_row.description, 'goal', v_row.goal, 'status', v_row.status,
      'created_by', v_row.created_by, 'created_at', v_row.created_at
    ),
    'copied_count', v_copied,
    'left_out_count', v_members - v_copied
  );
end;
$$;

revoke execute on function public.bunkai_duplicate_test_plan(uuid, text, text, text) from public, anon;
grant execute on function public.bunkai_duplicate_test_plan(uuid, text, text, text) to authenticated;

create or replace function public.bunkai_add_tests_to_plan(
  p_test_plan_id uuid,
  p_test_ids     uuid[]
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_project_id   uuid;
  v_status       text;
  v_archived_at  timestamptz;
  v_distinct     int;
  v_resolved     int;
  v_added_count  int;
begin
  select workspace_id, project_id, status, archived_at
    into v_workspace_id, v_project_id, v_status, v_archived_at
    from public.test_plans
    where id = p_test_plan_id
    for update;
  if v_workspace_id is null then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is not null then
    raise exception 'test_plan_archived' using errcode = '45607';
  end if;

  if v_status <> 'open' then
    raise exception 'test_plan_not_open' using errcode = '45603';
  end if;

  if coalesce(array_length(p_test_ids, 1), 0) < 1 then
    raise exception 'test_selection_empty' using errcode = '45605';
  end if;

  select count(*) into v_resolved
    from public.tests t
    where t.id = any(p_test_ids)
      and t.workspace_id = v_workspace_id
      and exists (
        select 1 from public.test_steps ts
        where ts.test_id = t.id
      )
      and not exists (
        select 1
        from public.test_steps ts
        join public.atcs a on a.id = ts.atc_id
        where ts.test_id = t.id
          and a.project_id <> v_project_id
      );
  select count(*) into v_distinct
    from (select distinct x from unnest(p_test_ids) as t(x)) d;
  if v_resolved <> v_distinct then
    raise exception 'test_outside_plan_project' using errcode = '45604';
  end if;

  perform 1 from public.tests t
    where t.id = any(p_test_ids)
    for share;
  if exists (
    select 1 from public.tests t
     where t.id = any(p_test_ids)
       and t.archived_at is not null
  ) then
    raise exception 'test_archived' using errcode = '45127';
  end if;

  insert into public.test_plan_tests (test_plan_id, test_id, added_by)
  select p_test_plan_id, x, auth.uid()
  from (select distinct x from unnest(p_test_ids) as t(x)) d;

  get diagnostics v_added_count = row_count;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'test_plan', p_test_plan_id, 'test_plan.tests_added',
    jsonb_build_object('test_ids', to_jsonb(p_test_ids), 'count', v_added_count)
  );

  return jsonb_build_object(
    'test_plan_id', p_test_plan_id,
    'added_count', v_added_count,
    'member_count', (select count(*) from public.test_plan_tests where test_plan_id = p_test_plan_id)
  );
end;
$$;

revoke execute on function public.bunkai_add_tests_to_plan(uuid, uuid[]) from public, anon;
grant execute on function public.bunkai_add_tests_to_plan(uuid, uuid[]) to authenticated;

create or replace function public.bunkai_remove_test_from_plan(
  p_test_plan_id uuid,
  p_test_id      uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_status       text;
  v_archived_at  timestamptz;
  v_deleted      int;
begin
  select workspace_id, status, archived_at
    into v_workspace_id, v_status, v_archived_at
    from public.test_plans
    where id = p_test_plan_id
    for update;
  if v_workspace_id is null then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is not null then
    raise exception 'test_plan_archived' using errcode = '45607';
  end if;

  if v_status <> 'open' then
    raise exception 'test_plan_not_open' using errcode = '45603';
  end if;

  delete from public.test_plan_tests
    where test_plan_id = p_test_plan_id and test_id = p_test_id;
  get diagnostics v_deleted = row_count;
  if v_deleted = 0 then
    raise exception 'test_plan_test_not_found' using errcode = '45606';
  end if;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'test_plan', p_test_plan_id, 'test_plan.test_removed',
    jsonb_build_object('test_id', p_test_id)
  );

  return jsonb_build_object(
    'test_plan_id', p_test_plan_id,
    'removed_test_id', p_test_id,
    'member_count', (select count(*) from public.test_plan_tests where test_plan_id = p_test_plan_id)
  );
end;
$$;

revoke execute on function public.bunkai_remove_test_from_plan(uuid, uuid) from public, anon;
grant execute on function public.bunkai_remove_test_from_plan(uuid, uuid) to authenticated;

create or replace function public.bunkai_close_test_plan(
  p_test_plan_id uuid,
  p_verdict      text,
  p_summary      text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_status       text;
  v_archived_at  timestamptz;
  v_created_by   uuid;
  v_verdict      text := regexp_replace(coalesce(p_verdict, ''), '^[\t\n\v\f\r \u00a0]+|[\t\n\v\f\r \u00a0]+$', '', 'g');
  v_summary      text;
  v_snapshot     jsonb;
  v_row          public.test_plans%rowtype;
begin
  select workspace_id, status, created_by, archived_at
    into v_workspace_id, v_status, v_created_by, v_archived_at
    from public.test_plans where id = p_test_plan_id for update;
  if v_workspace_id is null then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not (
    (v_created_by is not null and v_created_by = auth.uid() and public.bunkai_can_write_workspace(v_workspace_id))
    or public.bunkai_is_workspace_admin(v_workspace_id)
  ) then
    raise exception 'close_forbidden' using errcode = '45606';
  end if;

  if v_archived_at is not null then
    raise exception 'test_plan_archived' using errcode = '45607';
  end if;

  if v_status <> 'open' then
    raise exception 'test_plan_not_open' using errcode = '45603';
  end if;

  if v_verdict = '' then
    raise exception 'verdict_required' using errcode = '45604';
  end if;
  if v_verdict not in ('passed', 'failed') then
    raise exception 'verdict_invalid' using errcode = '45605';
  end if;

  v_summary := nullif(
    regexp_replace(coalesce(p_summary, ''), '^[\t\n\v\f\r \u00a0]+|[\t\n\v\f\r \u00a0]+$', '', 'g'),
    ''
  );
  if v_summary is not null and char_length(v_summary) > 4000 then
    raise exception 'test_plan_summary_length' using errcode = '22001';
  end if;

  v_snapshot := public.bunkai_plan_progress(p_test_plan_id);

  update public.test_plans
    set status            = 'closed',
        verdict           = v_verdict,
        summary           = v_summary,
        closed_by         = auth.uid(),
        closed_at         = now(),
        progress_snapshot = v_snapshot
    where id = p_test_plan_id
    returning * into v_row;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (v_workspace_id, auth.uid(), 'test_plan', v_row.id, 'test_plan.closed',
          jsonb_build_object(
            'verdict', v_row.verdict,
            'summary', v_row.summary,
            'member_count', v_snapshot -> 'member_count',
            'passed_pct', v_snapshot -> 'passed_pct'
          ));

  return jsonb_build_object(
    'id', v_row.id, 'project_id', v_row.project_id, 'name', v_row.name,
    'description', v_row.description, 'goal', v_row.goal, 'status', v_row.status,
    'created_by', v_row.created_by, 'created_at', v_row.created_at,
    'verdict', v_row.verdict, 'summary', v_row.summary,
    'closed_by', v_row.closed_by, 'closed_at', v_row.closed_at,
    'progress_snapshot', v_row.progress_snapshot
  );
end;
$$;

revoke execute on function public.bunkai_close_test_plan(uuid, text, text) from public, anon;
grant execute on function public.bunkai_close_test_plan(uuid, text, text) to authenticated;

create or replace function public.bunkai_reopen_test_plan(
  p_test_plan_id uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace_id     uuid;
  v_status           text;
  v_archived_at      timestamptz;
  v_created_by       uuid;
  v_previous_verdict text;
  v_row              public.test_plans%rowtype;
begin
  select workspace_id, status, created_by, verdict, archived_at
    into v_workspace_id, v_status, v_created_by, v_previous_verdict, v_archived_at
    from public.test_plans where id = p_test_plan_id for update;
  if v_workspace_id is null then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'test_plan_not_found' using errcode = 'P0002';
  end if;

  if not (
    (v_created_by is not null and v_created_by = auth.uid() and public.bunkai_can_write_workspace(v_workspace_id))
    or public.bunkai_is_workspace_admin(v_workspace_id)
  ) then
    raise exception 'close_forbidden' using errcode = '45606';
  end if;

  if v_archived_at is not null then
    raise exception 'test_plan_archived' using errcode = '45607';
  end if;

  if v_status <> 'closed' then
    raise exception 'test_plan_not_open' using errcode = '45603';
  end if;

  update public.test_plans
    set status            = 'open',
        verdict           = null,
        summary           = null,
        closed_by         = null,
        closed_at         = null,
        progress_snapshot = null
    where id = p_test_plan_id
    returning * into v_row;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (v_workspace_id, auth.uid(), 'test_plan', v_row.id, 'test_plan.reopened',
          jsonb_build_object('previous_verdict', v_previous_verdict));

  return jsonb_build_object(
    'id', v_row.id, 'project_id', v_row.project_id, 'name', v_row.name,
    'description', v_row.description, 'goal', v_row.goal, 'status', v_row.status,
    'created_by', v_row.created_by, 'created_at', v_row.created_at,
    'verdict', v_row.verdict, 'summary', v_row.summary,
    'closed_by', v_row.closed_by, 'closed_at', v_row.closed_at,
    'progress_snapshot', v_row.progress_snapshot
  );
end;
$$;

revoke execute on function public.bunkai_reopen_test_plan(uuid) from public, anon;
grant execute on function public.bunkai_reopen_test_plan(uuid) to authenticated;

create or replace function public.bunkai_attach_plans_to_milestone(
  p_milestone_id  uuid,
  p_test_plan_ids uuid[]
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_project_id   uuid;
  v_archived_at  timestamptz;
  v_distinct     int;
  v_resolved     int;
  v_existing     int;
  v_added        int;
begin
  select workspace_id, project_id
    into v_workspace_id, v_project_id
    from public.milestones
    where id = p_milestone_id;
  if v_workspace_id is null then
    raise exception 'milestone_not_found' using errcode = 'P0002';
  end if;

  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'milestone_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select archived_at into v_archived_at
    from public.milestones
    where id = p_milestone_id
    for no key update;
  if v_archived_at is not null then
    raise exception 'milestone_archived' using errcode = '45507';
  end if;

  if coalesce(array_length(p_test_plan_ids, 1), 0) < 1 then
    raise exception 'plan_selection_empty' using errcode = '22023';
  end if;

  if array_position(p_test_plan_ids, null) is not null then
    raise exception 'plan_outside_project' using errcode = '45505';
  end if;
  select count(*) into v_distinct
    from (select distinct x from unnest(p_test_plan_ids) as t(x)) d;
  select count(*) into v_resolved
    from public.test_plans tp
    where tp.id = any (p_test_plan_ids)
      and tp.project_id = v_project_id;
  if v_resolved <> v_distinct then
    raise exception 'plan_outside_project' using errcode = '45505';
  end if;

  perform 1
    from public.test_plans tp
    where tp.id = any (p_test_plan_ids)
      and tp.project_id = v_project_id
    order by tp.id
    for share;
  if exists (
    select 1 from public.test_plans tp
    where tp.id = any (p_test_plan_ids)
      and tp.project_id = v_project_id
      and tp.archived_at is not null
  ) then
    raise exception 'test_plan_archived' using errcode = '45607';
  end if;

  if exists (
    select 1 from public.milestone_plans mp
    where mp.milestone_id = p_milestone_id
      and mp.test_plan_id = any (p_test_plan_ids)
  ) then
    raise exception 'milestone_plan_exists' using errcode = '45504';
  end if;

  select count(*) into v_existing
    from public.milestone_plans mp
    where mp.milestone_id = p_milestone_id;
  if v_existing + v_distinct > 50 then
    raise exception 'milestone_plan_limit' using errcode = '45506';
  end if;

  begin
    insert into public.milestone_plans (workspace_id, milestone_id, test_plan_id, added_by)
    select v_workspace_id, p_milestone_id, x, auth.uid()
    from (select distinct x from unnest(p_test_plan_ids) as t(x)) d;
    get diagnostics v_added = row_count;
  exception when unique_violation then
    raise exception 'milestone_plan_exists' using errcode = '45504';
  end;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'milestone', p_milestone_id, 'milestone.plans_attached',
    jsonb_build_object(
      'test_plan_ids', (select to_jsonb(array_agg(distinct x)) from unnest(p_test_plan_ids) as t(x)),
      'count', v_added
    )
  );

  return jsonb_build_object(
    'milestone_id', p_milestone_id,
    'attached_count', v_added,
    'plan_count', v_existing + v_added
  );
end;
$$;

revoke execute on function public.bunkai_attach_plans_to_milestone(uuid, uuid[]) from public, anon;
grant execute on function public.bunkai_attach_plans_to_milestone(uuid, uuid[]) to authenticated;

create or replace function public.bunkai_milestones_readiness(p_milestone_ids uuid[])
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'milestone_not_found' using errcode = 'P0002';
  end if;

  return coalesce((
    with att as (
      select
        mp.milestone_id,
        mp.test_plan_id,
        mp.created_at as attached_at,
        tp.name,
        tp.status,
        tp.archived_at,
        tp.progress_snapshot as snapshot,
        coalesce(
          tp.status = 'closed'
          and jsonb_typeof(tp.progress_snapshot -> 'member_count') = 'number'
          and jsonb_typeof(tp.progress_snapshot -> 'counts') = 'object',
          false
        ) as frozen
      from public.milestone_plans mp
      join public.test_plans tp on tp.id = mp.test_plan_id
      where mp.milestone_id = any (p_milestone_ids)
    ),
    live as (
      select
        rw.plan_id,
        count(*)::int                                          as member_count,
        count(*) filter (where rw.outcome = 'passed')::int      as passed,
        count(*) filter (where rw.outcome = 'failed')::int      as failed,
        count(*) filter (where rw.outcome = 'aborted')::int     as aborted,
        count(*) filter (where rw.outcome = 'in_progress')::int as in_progress,
        count(*) filter (where rw.outcome = 'not_run')::int     as not_run
      from public.bunkai_plan_progress_rows(
        array(select distinct a.test_plan_id from att a where not a.frozen)
      ) rw
      group by rw.plan_id
    ),
    per_plan as (
      select
        a.milestone_id,
        a.test_plan_id,
        a.attached_at,
        a.name,
        a.status,
        a.archived_at,
        a.frozen,
        case when a.frozen then (a.snapshot ->> 'member_count')::int
             else coalesce(l.member_count, 0) end as member_count,
        case when a.frozen then coalesce((a.snapshot -> 'counts' ->> 'passed')::int, 0)
             else coalesce(l.passed, 0) end as passed,
        case when a.frozen then coalesce((a.snapshot -> 'counts' ->> 'failed')::int, 0)
             else coalesce(l.failed, 0) end as failed,
        case when a.frozen then coalesce((a.snapshot -> 'counts' ->> 'aborted')::int, 0)
             else coalesce(l.aborted, 0) end as aborted,
        case when a.frozen then coalesce((a.snapshot -> 'counts' ->> 'in_progress')::int, 0)
             else coalesce(l.in_progress, 0) end as in_progress,
        case when a.frozen then coalesce((a.snapshot -> 'counts' ->> 'not_run')::int, 0)
             else coalesce(l.not_run, 0) end as not_run
      from att a
      left join live l on l.plan_id = a.test_plan_id and not a.frozen
    )
    select jsonb_agg(
      jsonb_build_object(
        'milestone_id', m.id,
        'plan_count', coalesce(agg.plan_count, 0),
        'member_count', coalesce(agg.member_count, 0),
        'passed_pct', case
          when coalesce(agg.member_count, 0) = 0 then null
          else ((agg.passed * 100) / agg.member_count)::int
        end,
        'counts', jsonb_build_object(
          'passed', coalesce(agg.passed, 0),
          'failed', coalesce(agg.failed, 0),
          'aborted', coalesce(agg.aborted, 0),
          'in_progress', coalesce(agg.in_progress, 0),
          'not_run', coalesce(agg.not_run, 0)
        ),
        'plans', coalesce(agg.plans, '[]'::jsonb)
      )
      order by m.id
    )
    from public.milestones m
    left join lateral (
      select
        count(*)::int           as plan_count,
        sum(pp.member_count)::bigint as member_count,
        sum(pp.passed)::bigint       as passed,
        sum(pp.failed)::bigint       as failed,
        sum(pp.aborted)::bigint      as aborted,
        sum(pp.in_progress)::bigint  as in_progress,
        sum(pp.not_run)::bigint      as not_run,
        jsonb_agg(
          jsonb_build_object(
            'plan_id', pp.test_plan_id,
            'name', pp.name,
            'status', pp.status,
            'archived_at', pp.archived_at,
            'frozen', pp.frozen,
            'member_count', pp.member_count,
            'passed_pct', case
              when pp.member_count = 0 then null
              else (pp.passed * 100) / pp.member_count
            end,
            'counts', jsonb_build_object(
              'passed', pp.passed,
              'failed', pp.failed,
              'aborted', pp.aborted,
              'in_progress', pp.in_progress,
              'not_run', pp.not_run
            )
          )
          order by pp.attached_at, pp.test_plan_id
        ) as plans
      from per_plan pp
      where pp.milestone_id = m.id
    ) agg on true
    where m.id = any (p_milestone_ids)
  ), '[]'::jsonb);
end;
$$;

revoke execute on function public.bunkai_milestones_readiness(uuid[]) from public, anon;
grant execute on function public.bunkai_milestones_readiness(uuid[]) to authenticated, service_role;

create or replace function public.bunkai_test_json(p_test_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id,
    'workspace_id', t.workspace_id,
    'title', t.title,
    'version', t.version,
    'tags', coalesce(to_jsonb(t.tags), '[]'::jsonb),
    'created_at', t.created_at,
    'updated_at', t.updated_at,
    'archived_at', t.archived_at,
    'archived_by', t.archived_by,
    'run_count', (select count(*) from public.runs r
                   where r.test_id = t.id
                     and r.status in ('passed', 'failed', 'aborted')),
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object('id', tp.id, 'name', tp.name, 'status', tp.status, 'archived_at', tp.archived_at)
                       order by tp.name, tp.id)
        from public.test_plan_tests tpt
        join public.test_plans tp on tp.id = tpt.test_plan_id
        where tpt.test_id = t.id), '[]'::jsonb),
    'atc_count', (select count(*) from public.test_steps ts where ts.test_id = t.id),
    'atcs', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'position', ts.position,
                 'step_id', ts.id,
                 'id', a.id,
                 'slug', a.slug,
                 'title', a.title,
                 'layer', a.layer,
                 'status', a.status,
                 'archived_at', a.archived_at,
                 'steps', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'id', s.id, 'position', s.position, 'content', s.content,
                            'input_data', s.input_data, 'expected', s.expected) order by s.position)
                     from public.atc_steps s where s.atc_id = a.id), '[]'::jsonb),
                 'assertions', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'id', x.id, 'position', x.position, 'content', x.content) order by x.position)
                     from public.atc_assertions x where x.atc_id = a.id), '[]'::jsonb)
               ) order by ts.position)
        from public.test_steps ts
        join public.atcs a on a.id = ts.atc_id
        where ts.test_id = t.id), '[]'::jsonb)
  )
  from public.tests t
  where t.id = p_test_id;
$$;

create or replace function public.bunkai_list_activity(
  p_workspace_id      uuid,
  p_person            uuid,
  p_limit             int default 30,
  p_cursor_created_at timestamptz default null,
  p_cursor_id         uuid default null,
  p_actions           text[] default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_limit       int;
  v_actions     text[];
  v_billing_actions constant text[] := array[
    'workspace.plan_upgraded', 'workspace.plan_downgraded',
    'workspace.subscription_cancel_scheduled', 'workspace.subscription_resumed',
    'workspace.payment_failed', 'workspace.payment_recovered',
    'workspace.payment_method_updated'
  ];
  v_items       jsonb;
  v_fetched     int;
  v_next_cursor jsonb;
  v_last        jsonb;
begin
  v_limit := least(greatest(coalesce(p_limit, 30), 1), 50);

  v_actions := coalesce(
    p_actions,
    array[
      'module.renamed', 'module.description_updated', 'module.moved', 'module.archived',
      'atc.created', 'test.created', 'run.finished', 'run.aborted',
      'bug.assigned', 'bug.reassigned', 'bug.unassigned', 'bug.status_changed',
      'export.requested', 'export.downloaded',
      'atc.updated',
      'member.removed',
      'atc.archived', 'atc.restored',
      'module.restored',
      'module.duplicated',
      'user_story.restored',
      'user_story.moved',
      'jira_connection.connected', 'jira_connection.changed', 'jira_connection.disconnected',
      'bug.corrected', 'bug.archived', 'bug.restored',
      'milestone.archived', 'milestone.restored',
      'test_plan.archived', 'test_plan.restored',
      'test.renamed', 'test.archived', 'test.restored',
      'member.role_changed',
      'test.automation_status_changed',
      'workspace.plan_upgraded', 'workspace.plan_downgraded',
      'workspace.subscription_cancel_scheduled', 'workspace.subscription_resumed',
      'workspace.payment_failed', 'workspace.payment_recovered',
      'workspace.payment_method_updated'
    ]::text[]
  );

  if (p_cursor_created_at is null) <> (p_cursor_id is null) then
    raise exception 'activity_cursor_invalid' using errcode = '45214';
  end if;

  if p_person is not null then
    if not public.bunkai_is_workspace_member(p_workspace_id) then
      return jsonb_build_object('items', '[]'::jsonb, 'next_cursor', null);
    end if;
    if not exists (
      select 1 from public.bunkai_chat_roster(p_workspace_id) r where r.user_id = p_person
    ) then
      return jsonb_build_object('items', '[]'::jsonb, 'next_cursor', null);
    end if;
  end if;

  with page as (
    select a.id, a.entity_type, a.entity_id, a.action, a.actor_user_id, a.created_at, a.payload
      from public.activity_log a
      where a.workspace_id = p_workspace_id
        and a.action = any(v_actions)
        and (p_person is null or a.actor_user_id = p_person)
        and (
          a.action <> all(v_billing_actions)
          or public.bunkai_is_workspace_owner(p_workspace_id)
        )
        and (
          p_cursor_created_at is null
          or p_cursor_id is null
          or (a.created_at, a.id) < (p_cursor_created_at, p_cursor_id)
        )
      order by a.created_at desc, a.id desc
      limit v_limit + 1
  ),
  kept as (
    select * from page order by created_at desc, id desc limit v_limit
  )
  select
    coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id', k.id,
                 'entity_type', k.entity_type,
                 'entity_id', k.entity_id,
                 'action', k.action,
                 'actor_user_id', k.actor_user_id,
                 'created_at', k.created_at,
                 'payload', case (k.action)
                   when 'module.renamed' then
                     jsonb_build_object('name', k.payload -> 'name', 'new_path', k.payload -> 'new_path')
                   when 'module.description_updated' then
                     '{}'::jsonb
                   when 'module.moved' then
                     jsonb_build_object('new_path', k.payload -> 'new_path')
                   when 'module.archived' then
                     jsonb_build_object(
                       'name', (select m.name from public.modules m where m.id = k.entity_id),
                       'modules', k.payload -> 'modules',
                       'user_stories', k.payload -> 'user_stories',
                       'acceptance_criteria', k.payload -> 'acceptance_criteria',
                       'atcs', k.payload -> 'atcs'
                     )
                   when 'module.restored' then
                     jsonb_build_object(
                       'name', (select m.name from public.modules m where m.id = k.entity_id),
                       'modules', k.payload -> 'modules',
                       'user_stories', k.payload -> 'user_stories',
                       'acceptance_criteria', k.payload -> 'acceptance_criteria',
                       'atcs', k.payload -> 'atcs'
                     )
                   when 'module.duplicated' then
                     jsonb_build_object(
                       'name', k.payload -> 'name',
                       'source_module_id', k.payload -> 'source_module_id',
                       'source_name', k.payload -> 'source_name',
                       'modules', k.payload -> 'modules',
                       'user_stories', k.payload -> 'user_stories',
                       'acceptance_criteria', k.payload -> 'acceptance_criteria',
                       'atcs', k.payload -> 'atcs',
                       'atcs_skipped', k.payload -> 'atcs_skipped'
                     )
                   when 'user_story.restored' then
                     jsonb_build_object(
                       'title', (select us.title from public.user_stories us where us.id = k.entity_id),
                       'acceptance_criteria', k.payload -> 'acceptance_criteria',
                       'atcs', k.payload -> 'atcs'
                     )
                   when 'user_story.moved' then
                     jsonb_build_object(
                       'title', k.payload -> 'title',
                       'old_module_id', k.payload -> 'old_module_id',
                       'old_module', k.payload -> 'old_module',
                       'new_module_id', k.payload -> 'new_module_id',
                       'new_module', k.payload -> 'new_module',
                       'atcs_moved', k.payload -> 'atcs_moved',
                       'atcs_archived', k.payload -> 'atcs_archived'
                     )
                   when 'atc.created' then
                     jsonb_build_object('title', k.payload -> 'title')
                   when 'atc.updated' then
                     jsonb_build_object(
                       'title', k.payload -> 'title',
                       'affected_test_count',
                         case when jsonb_typeof(k.payload -> 'affected_test_ids') = 'array'
                              then jsonb_array_length(k.payload -> 'affected_test_ids') else 0 end,
                       'affected_tests', coalesce((
                         select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title) order by r.title, r.id)
                           from (
                             select t.id, t.title
                               from public.tests t
                              where t.workspace_id = p_workspace_id
                                and jsonb_typeof(k.payload -> 'affected_test_ids') = 'array'
                                and t.id in (
                                  select e.value::uuid
                                    from jsonb_array_elements_text(k.payload -> 'affected_test_ids') e
                                )
                              order by t.title, t.id
                              limit 3
                           ) r
                       ), '[]'::jsonb)
                     )
                   when 'atc.archived' then
                     jsonb_build_object('title', k.payload -> 'title')
                   when 'atc.restored' then
                     jsonb_build_object('title', k.payload -> 'title')
                   when 'test.created' then
                     jsonb_build_object('title', k.payload -> 'title')
                   when 'test.renamed' then
                     jsonb_build_object('old_title', k.payload -> 'old_title', 'new_title', k.payload -> 'new_title')
                   when 'test.archived' then
                     jsonb_build_object('title', k.payload -> 'title')
                   when 'test.restored' then
                     jsonb_build_object('title', k.payload -> 'title')
                   when 'test.automation_status_changed' then
                     jsonb_build_object(
                       'title', k.payload -> 'title',
                       'from_status', k.payload -> 'from_status',
                       'to_status', k.payload -> 'to_status'
                     )
                   when 'run.finished' then
                     jsonb_build_object('verdict', k.payload -> 'verdict', 'skipped_steps', k.payload -> 'skipped_steps')
                   when 'run.aborted' then
                     jsonb_build_object('skipped_steps', k.payload -> 'skipped_steps')
                   when 'bug.assigned' then
                     jsonb_build_object(
                       'previous_assignee_user_id', k.payload -> 'previous_assignee_user_id',
                       'assignee_user_id', k.payload -> 'assignee_user_id'
                     )
                   when 'bug.reassigned' then
                     jsonb_build_object(
                       'previous_assignee_user_id', k.payload -> 'previous_assignee_user_id',
                       'assignee_user_id', k.payload -> 'assignee_user_id'
                     )
                   when 'bug.unassigned' then
                     jsonb_build_object(
                       'previous_assignee_user_id', k.payload -> 'previous_assignee_user_id',
                       'assignee_user_id', k.payload -> 'assignee_user_id'
                     )
                   when 'bug.status_changed' then
                     jsonb_build_object(
                       'previous_status', k.payload -> 'previous_status',
                       'status', k.payload -> 'status',
                       'assignee_user_id', k.payload -> 'assignee_user_id'
                     )
                   when 'bug.corrected' then
                     jsonb_build_object(
                       'title', k.payload -> 'title',
                       'changed_fields', coalesce((
                         select jsonb_agg(f.key order by f.key)
                           from jsonb_object_keys(
                             case when jsonb_typeof(k.payload -> 'changes') = 'object'
                                  then k.payload -> 'changes' else '{}'::jsonb end
                           ) as f(key)
                       ), '[]'::jsonb),
                       'title_change', k.payload -> 'changes' -> 'title',
                       'severity_change', k.payload -> 'changes' -> 'severity'
                     )
                   when 'bug.archived' then
                     jsonb_build_object('title', k.payload -> 'title')
                   when 'bug.restored' then
                     jsonb_build_object('title', k.payload -> 'title')
                   when 'milestone.archived' then
                     jsonb_build_object('name', k.payload -> 'name')
                   when 'milestone.restored' then
                     jsonb_build_object('name', k.payload -> 'name')
                   when 'test_plan.archived' then
                     jsonb_build_object('name', k.payload -> 'name')
                   when 'test_plan.restored' then
                     jsonb_build_object('name', k.payload -> 'name')
                   when 'workspace.plan_upgraded' then
                     jsonb_build_object('plan', k.payload -> 'plan', 'seat_quantity', k.payload -> 'seat_quantity')
                   when 'workspace.plan_downgraded' then
                     jsonb_build_object('plan', k.payload -> 'plan', 'read_only_projects', k.payload -> 'read_only_projects')
                   when 'workspace.subscription_cancel_scheduled' then
                     jsonb_build_object('ends_at', k.payload -> 'ends_at')
                   when 'workspace.payment_failed' then
                     jsonb_build_object('grace_ends_at', k.payload -> 'grace_ends_at')
                   when 'workspace.subscription_resumed' then
                     '{}'::jsonb
                   when 'workspace.payment_recovered' then
                     '{}'::jsonb
                   when 'workspace.payment_method_updated' then
                     '{}'::jsonb
                   when 'export.requested' then
                     '{}'::jsonb
                   when 'export.downloaded' then
                     '{}'::jsonb
                   when 'member.removed' then
                     jsonb_build_object(
                       'removed_user_id', k.payload -> 'removed_user_id',
                       'removed_role', k.payload -> 'removed_role'
                     )
                   when 'member.role_changed' then
                     jsonb_build_object(
                       'user_id', k.payload -> 'user_id',
                       'previous_role', k.payload -> 'previous_role',
                       'role', k.payload -> 'role'
                     )
                   when 'jira_connection.connected' then
                     jsonb_build_object('site_host', k.payload -> 'site_host')
                   when 'jira_connection.changed' then
                     jsonb_build_object('site_host', k.payload -> 'site_host')
                   when 'jira_connection.disconnected' then
                     jsonb_build_object('site_host', k.payload -> 'site_host')
                   else '{}'::jsonb
                 end
               ) order by k.created_at desc, k.id desc)
        from kept k), '[]'::jsonb),
    (select count(*) from page)
    into v_items, v_fetched;

  if v_fetched > v_limit and jsonb_array_length(v_items) > 0 then
    v_last := v_items -> (jsonb_array_length(v_items) - 1);
    v_next_cursor := jsonb_build_object(
      'created_at', v_last -> 'created_at',
      'id', v_last -> 'id'
    );
  else
    v_next_cursor := null;
  end if;

  return jsonb_build_object('items', v_items, 'next_cursor', v_next_cursor);
end;
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_archive_test_plan(uuid) from qa_inspector_ro;
    revoke all on function public.bunkai_restore_test_plan(uuid) from qa_inspector_ro;
    revoke all on function public.bunkai_duplicate_test_plan(uuid, text, text, text) from qa_inspector_ro;
    revoke all on function public.bunkai_close_test_plan(uuid, text, text) from qa_inspector_ro;
    revoke all on function public.bunkai_reopen_test_plan(uuid) from qa_inspector_ro;
    revoke all on function public.bunkai_attach_plans_to_milestone(uuid, uuid[]) from qa_inspector_ro;
  end if;
end;
$$;
