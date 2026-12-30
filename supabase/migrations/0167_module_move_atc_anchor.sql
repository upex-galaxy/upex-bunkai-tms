-- 0167_module_move_atc_anchor (BK-3618): a Module move that would leave an ATC outside its User Story's Module branch is refused and names the ATCs. Additive; every replaced body keeps its signature, grants and return shape.

-- 1. bunkai_move_module: the anchor check, under locks that hold the branch still

create or replace function public.bunkai_move_module(
  p_module_id     uuid,
  p_new_parent_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_stranded_listed  constant int := 50;
  v_project_id       uuid;
  v_current_parent   uuid;
  v_workspace_id     uuid;
  v_old_path         text;
  v_source_slug      text;
  v_new_parent_path  text;
  v_new_prefix       text;
  v_old_depth        int;
  v_new_source_depth int;
  v_subtree_max      int;
  v_new_position     int;
  v_level            uuid[];
  v_branch_ids       uuid[];
  v_stranded_count   int;
  v_stranded         jsonb;
  v_row              public.modules;
begin
  select project_id into v_project_id
    from public.modules
    where id = p_module_id and archived_at is null;
  if v_project_id is null then
    raise exception 'module_not_found' using errcode = 'P0002';
  end if;

  select workspace_id into v_workspace_id
    from public.projects where id = v_project_id;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bunkai_module_move:' || v_project_id::text, 0));

  -- destination before source, so a move up the tree locks root-first like duplicate and restore
  perform 1 from public.modules
    where id = p_new_parent_id and project_id = v_project_id
    for share;

  select parent_module_id, path into v_current_parent, v_old_path
    from public.modules
    where id = p_module_id and archived_at is null
    for update;
  if not found then
    raise exception 'module_not_found' using errcode = 'P0002';
  end if;

  if p_new_parent_id is not distinct from v_current_parent then
    select * into v_row from public.modules where id = p_module_id;
    return to_jsonb(v_row);
  end if;

  if p_new_parent_id is not null then
    select path into v_new_parent_path
      from public.modules
      where id = p_new_parent_id
        and project_id = v_project_id
        and archived_at is null;
    if v_new_parent_path is null then
      raise exception 'parent_invalid' using errcode = '45003';
    end if;

    if p_new_parent_id = p_module_id
       or v_new_parent_path = v_old_path
       or v_new_parent_path like v_old_path || '/%' then
      raise exception 'move_cycle' using errcode = '45001';
    end if;
  end if;

  v_old_depth := array_length(string_to_array(v_old_path, '/'), 1);
  v_new_source_depth := case
    when p_new_parent_id is null then 1
    else array_length(string_to_array(v_new_parent_path, '/'), 1) + 1
  end;
  select max(array_length(string_to_array(path, '/'), 1))
    into v_subtree_max
    from public.modules
    where project_id = v_project_id
      and (id = p_module_id or path like v_old_path || '/%')
      and archived_at is null;
  if v_subtree_max + (v_new_source_depth - v_old_depth) > 6 then
    raise exception 'depth_exceeded' using errcode = '45002';
  end if;

  v_source_slug := regexp_replace(v_old_path, '^.*/', '');
  v_new_prefix := case
    when p_new_parent_id is null then v_source_slug
    else v_new_parent_path || '/' || v_source_slug
  end;

  v_branch_ids := array[p_module_id];
  v_level := v_branch_ids;
  loop
    with locked as (
      select m.id from public.modules m
        where m.parent_module_id = any(v_level)
        order by m.id
        for update
    )
    select array_agg(id) into v_level from locked;
    exit when v_level is null;
    v_branch_ids := v_branch_ids || v_level;
  end loop;

  with crossing as (
    select a.id, a.slug, a.title, a.archived_at is not null as archived,
           us.id as user_story_id, us.title as user_story_title,
           case when am.id = any(v_branch_ids)
                then v_new_prefix || substr(am.path, char_length(v_old_path) + 1)
                else am.path end as atc_path,
           case when sm.id = any(v_branch_ids)
                then v_new_prefix || substr(sm.path, char_length(v_old_path) + 1)
                else sm.path end as story_path
      from public.atcs a
      join public.modules am on am.id = a.module_id
      join public.user_stories us on us.id = a.user_story_id
      join public.modules sm on sm.id = us.module_id
      where a.project_id = v_project_id
        and (am.id = any(v_branch_ids)) <> (sm.id = any(v_branch_ids))
  ), stranded as (
    select c.*, row_number() over (order by c.archived, c.title, c.id) as rn
      from crossing c
      where c.atc_path <> c.story_path
        and not starts_with(c.atc_path, c.story_path || '/')
  )
  select count(*),
         jsonb_agg(jsonb_build_object(
           'id', s.id, 'slug', s.slug, 'title', s.title, 'archived', s.archived,
           'user_story_id', s.user_story_id, 'user_story_title', s.user_story_title
         ) order by s.rn) filter (where s.rn <= c_stranded_listed)
    into v_stranded_count, v_stranded
    from stranded s;
  if v_stranded_count > 0 then
    -- 45003 so a deployed route that predates this reason still answers 422
    raise exception 'atc_outside_user_story_branch' using
      errcode = '45003',
      detail = jsonb_build_object('atc_count', v_stranded_count, 'atcs', v_stranded)::text;
  end if;

  select coalesce(max(position), -1) + 1
    into v_new_position
    from public.modules
    where project_id = v_project_id
      and parent_module_id is not distinct from p_new_parent_id
      and id <> p_module_id;

  update public.modules
    set path = v_new_prefix || substring(path from char_length(v_old_path) + 1),
        parent_module_id = case when id = p_module_id then p_new_parent_id else parent_module_id end,
        position = case when id = p_module_id then v_new_position else position end
    where project_id = v_project_id
      and (id = p_module_id or path like v_old_path || '/%');

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'module', p_module_id, 'module.moved',
    jsonb_build_object(
      'old_path', v_old_path,
      'new_path', v_new_prefix,
      'old_parent_id', v_current_parent,
      'new_parent_id', p_new_parent_id
    )
  );

  select * into v_row from public.modules where id = p_module_id;
  return to_jsonb(v_row);
end;
$$;

-- 2. bunkai_create_atc: body of 0087; the ATC's Module is locked before the two paths are compared, so a move cannot cross the insert

create or replace function public.bunkai_create_atc(
  p_actor_user_id uuid,
  p_module_id     uuid,
  p_user_story_id uuid,
  p_title         text,
  p_layer         text,
  p_tags          text[],
  p_steps         jsonb,
  p_assertions    jsonb,
  p_ac_ids        uuid[],
  p_technique     text default null,
  p_priority      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_us_project   uuid;
  v_us_module    uuid;
  v_us_path      text;
  v_cand_project uuid;
  v_cand_path    text;
  v_module_slug  text;
  v_ac_count     int;
  v_distinct_ac  int;
  v_workspace_id uuid;
  v_atc_id       uuid;
  v_slug         text;
  v_step         jsonb;
  v_assertion    jsonb;
  v_position     int;
  v_ac_id        uuid;
begin
  select us.project_id, us.module_id
    into v_us_project, v_us_module
    from public.user_stories us
    where us.id = p_user_story_id and us.archived_at is null;
  if v_us_module is null then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;

  v_workspace_id := public.bunkai_assert_actor_can_write_project(p_actor_user_id, v_us_project);

  if coalesce(array_length(p_tags, 1), 0) > 10 then
    raise exception 'atc_tags_limit_exceeded' using errcode = '45024';
  end if;

  if coalesce(array_length(p_ac_ids, 1), 0) = 0 then
    raise exception 'ac_outside_user_story' using errcode = '45020';
  end if;
  select count(*) into v_ac_count
    from public.acceptance_criteria ac
    where ac.id = any(p_ac_ids)
      and ac.user_story_id = p_user_story_id
      and ac.archived_at is null;
  select count(distinct x) into v_distinct_ac from unnest(p_ac_ids) as x;
  if v_ac_count <> v_distinct_ac then
    raise exception 'ac_outside_user_story' using errcode = '45020';
  end if;

  select m.project_id, m.path
    into v_cand_project, v_cand_path
    from public.modules m
    where m.id = p_module_id and m.archived_at is null
    for share;
  if v_cand_path is null then
    raise exception 'module_not_found' using errcode = 'P0002';
  end if;
  select m.path into v_us_path
    from public.modules m
    where m.id = v_us_module and m.archived_at is null;

  if not (
    v_cand_project = v_us_project
    and (v_cand_path = v_us_path or v_cand_path like v_us_path || '/%')
  ) then
    raise exception 'module_outside_project_subtree' using errcode = '45021';
  end if;

  v_module_slug := lower(regexp_replace(v_cand_path, '^.*/', ''));
  v_slug := v_module_slug || '/atc-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

  insert into public.atcs (project_id, module_id, user_story_id, slug, title, layer, version, tags, technique, priority)
  values (v_us_project, p_module_id, p_user_story_id, v_slug, p_title, p_layer, 1, coalesce(p_tags, '{}'), p_technique, p_priority)
  returning id into v_atc_id;

  v_position := 1;
  for v_step in select * from jsonb_array_elements(coalesce(p_steps, '[]'::jsonb))
  loop
    insert into public.atc_steps (atc_id, position, content, input_data, expected)
    values (
      v_atc_id, coalesce((v_step ->> 'position')::int, v_position),
      coalesce(v_step ->> 'content', ''),
      nullif(v_step ->> 'input_data', ''),
      nullif(v_step ->> 'expected', '')
    );
    v_position := v_position + 1;
  end loop;

  v_position := 1;
  for v_assertion in select * from jsonb_array_elements(coalesce(p_assertions, '[]'::jsonb))
  loop
    insert into public.atc_assertions (atc_id, position, content)
    values (v_atc_id, v_position, coalesce(v_assertion ->> 'content', ''));
    v_position := v_position + 1;
  end loop;

  foreach v_ac_id in array p_ac_ids loop
    insert into public.atc_acceptance_criteria (atc_id, acceptance_criterion_id)
    values (v_atc_id, v_ac_id)
    on conflict do nothing;
  end loop;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, p_actor_user_id, 'atc', v_atc_id, 'atc.created',
    jsonb_build_object('slug', v_slug, 'title', p_title, 'version', 1, 'affected_test_ids', '[]'::jsonb)
  );

  return public.bunkai_atc_json(v_atc_id);
end;
$$;

-- 3. bunkai_duplicate_atc: body of 0116; the source is locked, so it cannot leave its Module while the copy is written

create or replace function public.bunkai_duplicate_atc(
  p_actor_user_id  uuid,
  p_source_atc_id  uuid,
  p_title          text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id    uuid;
  v_module_id     uuid;
  v_user_story_id uuid;
  v_src_title     text;
  v_layer         text;
  v_tags          text[];
  v_technique     text;
  v_priority      text;
  v_module_slug   text;
  v_module_path   text;
  v_new_title     text;
  v_workspace_id  uuid;
  v_new_atc_id    uuid;
  v_slug          text;
  v_archived_at   timestamptz;
begin
  select project_id, module_id, user_story_id, title, layer, tags, technique, priority, archived_at
    into v_project_id, v_module_id, v_user_story_id, v_src_title, v_layer, v_tags, v_technique, v_priority, v_archived_at
    from public.atcs
    where id = p_source_atc_id
    for share;
  if v_project_id is null then
    raise exception 'atc_not_found' using errcode = 'P0002';
  end if;

  v_workspace_id := public.bunkai_assert_actor_can_write_project(p_actor_user_id, v_project_id);

  if v_archived_at is not null then
    raise exception 'atc_archived' using errcode = '45025';
  end if;

  v_new_title := coalesce(p_title, v_src_title || ' (copy)');

  if char_length(v_new_title) > 200 then
    raise exception 'title_too_long' using errcode = '45023';
  end if;

  select m.path into v_module_path
    from public.modules m where m.id = v_module_id;
  v_module_slug := lower(regexp_replace(v_module_path, '^.*/', ''));
  v_slug := v_module_slug || '/atc-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

  insert into public.atcs (project_id, module_id, user_story_id, slug, title, layer, version, tags, technique, priority)
  values (v_project_id, v_module_id, v_user_story_id, v_slug, v_new_title, v_layer, 1, coalesce(v_tags, '{}'), v_technique, v_priority)
  returning id into v_new_atc_id;

  insert into public.atc_steps (atc_id, position, content, input_data, expected)
  select v_new_atc_id, s.position, s.content, s.input_data, s.expected
    from public.atc_steps s
    where s.atc_id = p_source_atc_id;

  insert into public.atc_assertions (atc_id, position, content)
  select v_new_atc_id, x.position, x.content
    from public.atc_assertions x
    where x.atc_id = p_source_atc_id;

  insert into public.atc_acceptance_criteria (atc_id, acceptance_criterion_id)
  select v_new_atc_id, ac.acceptance_criterion_id
    from public.atc_acceptance_criteria ac
    where ac.atc_id = p_source_atc_id
  on conflict do nothing;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, p_actor_user_id, 'atc', v_new_atc_id, 'atc.created',
    jsonb_build_object('slug', v_slug, 'title', v_new_title, 'version', 1, 'affected_test_ids', '[]'::jsonb)
  );

  return public.bunkai_atc_json(v_new_atc_id);
end;
$$;
