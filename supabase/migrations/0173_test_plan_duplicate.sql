-- 0173_test_plan_duplicate (BK-3350): copy a Test Plan and its active Tests into a new Open plan, in one transaction. Additive: one new function.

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

  insert into public.test_plans (workspace_id, project_id, name, description, goal, created_by)
  values (v_source.workspace_id, v_source.project_id, v_name, v_description, v_goal, auth.uid())
  returning * into v_row;

  select count(*) into v_members
    from public.test_plan_tests m
    where m.test_plan_id = v_source.id;

  -- The plan table sorts by created_at, so each copied row is one microsecond after the previous one.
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

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_duplicate_test_plan(uuid, text, text, text) from qa_inspector_ro;
  end if;
end;
$$;
