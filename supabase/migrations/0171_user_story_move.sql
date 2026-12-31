-- 0171_user_story_move (BK-3349): move a User Story to another Module of its Project with all of its ATCs. Additive; every replaced body keeps its signature, grants and return shape.

-- 1. user_stories.module_id changes only inside a definer function or the service role

create or replace function public.bunkai_guard_user_story_module()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'user_story_module_read_only' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke execute on function public.bunkai_guard_user_story_module() from public, anon, authenticated;

create or replace trigger user_stories_guard_module
  before update of module_id on public.user_stories
  for each row
  when (old.module_id is distinct from new.module_id)
  execute function public.bunkai_guard_user_story_module();

-- 2. bunkai_move_user_story: actor from auth.uid(), every refusal before the first write, the same checks for a dry run

create or replace function public.bunkai_move_user_story(
  p_story_id  uuid,
  p_module_id uuid,
  p_dry_run   boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id   uuid;
  v_workspace_id uuid;
  v_chain        uuid[];
  v_lock_id      uuid;
  v_story        public.user_stories;
  v_old_id       uuid;
  v_old_name     text;
  v_new_name     text;
  v_dest_path    text;
  v_dest_slug    text;
  v_archived_at  timestamptz;
  v_changed      boolean;
  v_atc_ids      uuid[] := '{}'::uuid[];
  v_archived     int := 0;
  v_clash        record;
begin
  select m.project_id into v_project_id
    from public.user_stories us
    join public.modules m on m.id = us.module_id
    where us.id = p_story_id;
  if v_project_id is null then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;

  select workspace_id into v_workspace_id
    from public.projects where id = v_project_id;
  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.bunkai_read_only_project_ids(v_workspace_id) as r(id)
     where r.id = v_project_id
  ) then
    raise exception 'project_read_only' using errcode = '45701';
  end if;

  if not p_dry_run then
    perform pg_advisory_xact_lock(hashtextextended('bunkai_module_move:' || v_project_id::text, 0));

    -- both ancestor chains, root first: an archive cascade locks the Module it starts from before it collects stories
    with recursive up as (
      select m.id, m.parent_module_id, m.path
        from public.modules m
        where m.project_id = v_project_id
          and (m.id = p_module_id
               or m.id = (select us.module_id from public.user_stories us where us.id = p_story_id))
      union
      select m.id, m.parent_module_id, m.path
        from public.modules m
        join up on m.id = up.parent_module_id
    )
    select coalesce(array_agg(id order by array_length(string_to_array(path, '/'), 1), id), '{}'::uuid[])
      into v_chain from up;
    foreach v_lock_id in array v_chain loop
      perform 1 from public.modules where id = v_lock_id for share;
    end loop;

    perform 1 from public.user_stories where id = p_story_id for update;
    perform 1 from public.atcs where user_story_id = p_story_id order by id for update;
  end if;

  select * into v_story
    from public.user_stories
    where id = p_story_id and archived_at is null;
  if not found then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;
  v_old_id := v_story.module_id;
  v_changed := v_old_id is distinct from p_module_id;

  if v_changed then
    select m.path, m.archived_at into v_dest_path, v_archived_at
      from public.modules m
      where m.id = p_module_id and m.project_id = v_project_id;
    if not found then
      raise exception 'destination_invalid' using errcode = '45821';
    end if;
    if v_archived_at is not null then
      raise exception 'destination_archived' using errcode = '45820';
    end if;
    v_dest_slug := lower(regexp_replace(v_dest_path, '^.*/', ''));

    select coalesce(array_agg(a.id), '{}'::uuid[]), count(*) filter (where a.archived_at is not null)
      into v_atc_ids, v_archived
      from public.atcs a
      join public.modules am on am.id = a.module_id
      where a.user_story_id = p_story_id
        and am.path <> v_dest_path
        and not starts_with(am.path, v_dest_path || '/');

    with taking as (
      select a.id, a.slug, a.title, v_dest_slug || '/' || regexp_replace(a.slug, '^.*/', '') as identifier
        from public.atcs a
        where a.id = any(v_atc_ids)
    ), held as (
      select a.id, a.title, a.slug as identifier
        from public.atcs a
        where a.project_id = v_project_id
      union all
      select t.id, t.title, t.identifier from taking t
    )
    select t.id, t.slug, t.title, t.identifier, h.id as holder_id, h.title as holder_title
      into v_clash
      from taking t
      join held h on h.identifier = t.identifier and h.id <> t.id
      order by t.title, t.id, h.id
      limit 1;
    if found then
      raise exception 'atc_identifier_taken' using
        errcode = '45822',
        detail = jsonb_build_object(
          'atc_id', v_clash.id, 'atc_slug', v_clash.slug, 'atc_title', v_clash.title,
          'identifier', v_clash.identifier,
          'holder_atc_id', v_clash.holder_id, 'holder_atc_title', v_clash.holder_title
        )::text;
    end if;
  end if;

  if v_changed and not p_dry_run then
    update public.user_stories set module_id = p_module_id
      where id = p_story_id
      returning * into v_story;

    update public.atcs
      set module_id = p_module_id,
          slug = v_dest_slug || '/' || regexp_replace(slug, '^.*/', ''),
          version = case when archived_at is null then version + 1 else version end,
          archive_batch_id = null
      where id = any(v_atc_ids);

    if exists (
      select 1 from public.bunkai_test_failpoints f
       where f.name = 'user_story_move.before_event'
         and f.workspace_id = v_workspace_id
    ) then
      raise exception 'test_failpoint' using errcode = 'P0001';
    end if;

    with recursive up as (
      select m.id as leaf, m.name, m.parent_module_id, 1 as lvl
        from public.modules m
        where m.id in (v_old_id, p_module_id)
      union all
      select up.leaf, m.name, m.parent_module_id, up.lvl + 1
        from public.modules m
        join up on m.id = up.parent_module_id
    )
    select string_agg(name, ' / ' order by lvl desc) filter (where leaf = v_old_id),
           string_agg(name, ' / ' order by lvl desc) filter (where leaf = p_module_id)
      into v_old_name, v_new_name from up;

    insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
    values (
      v_workspace_id, auth.uid(), 'user_story', p_story_id, 'user_story.moved',
      jsonb_build_object(
        'title', v_story.title,
        'old_module_id', v_old_id, 'old_module', v_old_name,
        'new_module_id', p_module_id, 'new_module', v_new_name,
        'atcs_moved', cardinality(v_atc_ids), 'atcs_archived', v_archived
      )
    );

    insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
    select v_workspace_id, auth.uid(), 'atc', a.id, 'atc.updated',
           jsonb_build_object(
             'title', a.title,
             'version', a.version,
             'affected_test_ids', coalesce((
               select jsonb_agg(distinct ts.test_id) from public.test_steps ts where ts.atc_id = a.id
             ), '[]'::jsonb),
             'changed_fields', jsonb_build_array('module'),
             'bulk', true
           )
      from public.atcs a
      where a.id = any(v_atc_ids) and a.archived_at is null;
  end if;

  return jsonb_build_object(
    'user_story', jsonb_build_object(
      'id', v_story.id,
      'module_id', v_story.module_id,
      'project_id', v_story.project_id,
      'title', v_story.title,
      'description', v_story.description,
      'external_id', v_story.external_id,
      'external_url', v_story.external_url,
      'status', v_story.status,
      'created_at', v_story.created_at,
      'archived_at', v_story.archived_at
    ),
    'dry_run', p_dry_run,
    'changed', v_changed,
    'atcs_moved', cardinality(v_atc_ids),
    'atcs_archived', v_archived
  );
end;
$$;

revoke execute on function public.bunkai_move_user_story(uuid, uuid, boolean) from public, anon;
grant execute on function public.bunkai_move_user_story(uuid, uuid, boolean) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_move_user_story(uuid, uuid, boolean) from qa_inspector_ro;
  end if;
end;
$$;

-- 3. bunkai_create_atc (0167): the Project's move lock, shared, before the story's Module is read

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

  perform pg_advisory_xact_lock_shared(hashtextextended('bunkai_module_move:' || v_us_project::text, 0));

  select us.module_id into v_us_module
    from public.user_stories us
    where us.id = p_user_story_id and us.archived_at is null;
  if v_us_module is null then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;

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

-- 4. bunkai_duplicate_atc (0167): the same lock before the source row lock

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
  select project_id into v_project_id
    from public.atcs
    where id = p_source_atc_id;
  if v_project_id is null then
    raise exception 'atc_not_found' using errcode = 'P0002';
  end if;

  v_workspace_id := public.bunkai_assert_actor_can_write_project(p_actor_user_id, v_project_id);

  perform pg_advisory_xact_lock_shared(hashtextextended('bunkai_module_move:' || v_project_id::text, 0));

  select project_id, module_id, user_story_id, title, layer, tags, technique, priority, archived_at
    into v_project_id, v_module_id, v_user_story_id, v_src_title, v_layer, v_tags, v_technique, v_priority, v_archived_at
    from public.atcs
    where id = p_source_atc_id
    for share;
  if v_project_id is null then
    raise exception 'atc_not_found' using errcode = 'P0002';
  end if;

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

-- 5. bunkai_bulk_edit_atcs (0156): the same lock before the Module and ATC row locks

create or replace function public.bunkai_bulk_edit_atcs(
  p_actor_user_id uuid,
  p_project_id    uuid,
  p_items         jsonb,
  p_field         text,
  p_change        jsonb,
  p_dry_run       boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_ceiling      constant int := 200;
  v_workspace_id uuid;
  v_op           text;
  v_tags         text[];
  v_layer        text;
  v_priority     text;
  v_technique    text;
  v_dest_id      uuid;
  v_dest_path    text;
  v_dest_slug    text;
  v_item_count   int;
  v_row          record;
  v_atc          record;
  v_expected     int;
  v_us_path      text;
  v_new_tags     text[];
  v_new_slug     text;
  v_noop         boolean;
  v_outcome      text;
  v_reason       text;
  v_slug         text;
  v_title        text;
  v_version      int;
  v_orig_slug    text;
  v_orig_version int;
  v_affected_ids uuid[];
  v_outcomes     jsonb := '[]'::jsonb;
  v_requested    int := 0;
  v_changed      int := 0;
  v_unchanged    int := 0;
  v_refused      int := 0;
begin
  if auth.uid() is not null and auth.uid() <> p_actor_user_id then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;

  v_workspace_id := public.bunkai_assert_actor_can_write_project(p_actor_user_id, p_project_id);

  if not p_dry_run then
    perform pg_advisory_xact_lock_shared(hashtextextended('bunkai_module_move:' || p_project_id::text, 0));
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0
     or jsonb_array_length(p_items) > c_ceiling then
    raise exception 'bulk_selection_invalid' using errcode = '45026';
  end if;
  begin
    perform 1 from jsonb_to_recordset(p_items) as x(id uuid, version int);
  exception when others then
    raise exception 'bulk_selection_invalid' using errcode = '45026';
  end;

  if p_change is null or jsonb_typeof(p_change) <> 'object' then
    raise exception 'bulk_change_invalid' using errcode = '45027';
  end if;

  if p_field = 'tags' then
    v_op := p_change ->> 'op';
    if v_op is null or v_op not in ('add', 'remove')
       or jsonb_typeof(p_change -> 'tags') <> 'array' then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end if;
    select coalesce(array_agg(distinct n order by n), '{}')
      into v_tags
      from (
        select lower(btrim(regexp_replace(t, '\s+', ' ', 'g'))) as n
          from jsonb_array_elements_text(p_change -> 'tags') as t
      ) s
      where n <> '';
    if cardinality(v_tags) = 0 or cardinality(v_tags) > 10
       or exists (select 1 from unnest(v_tags) as u(t) where char_length(t) > 50) then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end if;

  elsif p_field = 'layer' then
    v_layer := p_change ->> 'layer';
    if v_layer is null or v_layer not in ('UI', 'API', 'Unit') then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end if;

  elsif p_field = 'priority' then
    if not (p_change ? 'priority') then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end if;
    v_priority := p_change ->> 'priority';
    if v_priority is not null and v_priority not in ('Critical', 'High', 'Medium', 'Low') then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end if;

  elsif p_field = 'technique' then
    if not (p_change ? 'technique') then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end if;
    v_technique := p_change ->> 'technique';
    if v_technique is not null and v_technique not in (
      'Equivalence Partitioning', 'Boundary Value Analysis', 'State Transition',
      'Decision Table', 'Pairwise'
    ) then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end if;

  elsif p_field = 'module' then
    begin
      v_dest_id := (p_change ->> 'module_id')::uuid;
    exception when others then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end;
    if v_dest_id is null then
      raise exception 'bulk_change_invalid' using errcode = '45027';
    end if;
    if p_dry_run then
      select m.path into v_dest_path
        from public.modules m
        where m.id = v_dest_id and m.project_id = p_project_id and m.archived_at is null;
    else
      select m.path into v_dest_path
        from public.modules m
        where m.id = v_dest_id and m.project_id = p_project_id and m.archived_at is null
        for share;
    end if;
    if v_dest_path is null then
      raise exception 'module_not_found' using errcode = 'P0002';
    end if;
    v_dest_slug := lower(regexp_replace(v_dest_path, '^.*/', ''));

  else
    raise exception 'bulk_change_invalid' using errcode = '45027';
  end if;

  for v_row in
    select distinct on (x.id) x.id, x.version
      from jsonb_to_recordset(p_items) as x(id uuid, version int)
      order by x.id, x.version nulls last
  loop
    v_requested := v_requested + 1;
    v_expected := v_row.version;
    v_outcome := null;
    v_reason := null;
    v_slug := null;
    v_title := null;
    v_version := null;
    v_orig_slug := null;
    v_orig_version := null;

    begin
      if p_dry_run then
        select a.id, a.slug, a.title, a.layer, a.version, a.tags, a.priority, a.technique,
               a.archived_at, a.module_id, a.user_story_id
          into v_atc
          from public.atcs a
          where a.id = v_row.id and a.project_id = p_project_id;
      else
        select a.id, a.slug, a.title, a.layer, a.version, a.tags, a.priority, a.technique,
               a.archived_at, a.module_id, a.user_story_id
          into v_atc
          from public.atcs a
          where a.id = v_row.id and a.project_id = p_project_id
          for update;
      end if;

      if not found then
        v_outcome := 'refused';
        v_reason := 'not_found';
      else
        v_slug := v_atc.slug;
        v_title := v_atc.title;
        v_version := v_atc.version;
        v_orig_slug := v_atc.slug;
        v_orig_version := v_atc.version;

        if v_atc.archived_at is not null then
          v_outcome := 'refused';
          v_reason := 'archived';
        else
          v_noop := false;
          v_new_tags := null;

          if p_field = 'layer' then
            v_noop := v_atc.layer = v_layer;
          elsif p_field = 'priority' then
            v_noop := v_atc.priority is not distinct from v_priority;
          elsif p_field = 'technique' then
            v_noop := v_atc.technique is not distinct from v_technique;
          elsif p_field = 'module' then
            v_noop := v_atc.module_id = v_dest_id;
          elsif v_op = 'add' then
            v_new_tags := v_atc.tags || coalesce((
              select array_agg(u.t order by u.t)
                from unnest(v_tags) as u(t)
                where not exists (
                  select 1 from unnest(v_atc.tags) as e(t)
                   where lower(btrim(regexp_replace(e.t, '\s+', ' ', 'g'))) = u.t
                )
            ), '{}');
            v_noop := cardinality(v_new_tags) = cardinality(v_atc.tags);
          else
            v_new_tags := coalesce((
              select array_agg(e.t order by e.ord)
                from unnest(v_atc.tags) with ordinality as e(t, ord)
                where lower(btrim(regexp_replace(e.t, '\s+', ' ', 'g'))) <> all (v_tags)
            ), '{}');
            v_noop := cardinality(v_new_tags) = cardinality(v_atc.tags);
          end if;

          if v_noop then
            v_outcome := 'unchanged';
          elsif v_expected is not null and v_expected <> v_atc.version then
            v_outcome := 'refused';
            v_reason := 'stale_version';
          elsif p_field = 'tags' and cardinality(v_new_tags) > 10 then
            v_outcome := 'refused';
            v_reason := 'tags_limit_exceeded';
          else
            if p_field = 'module' then
              select m.path into v_us_path
                from public.user_stories us
                join public.modules m on m.id = us.module_id
                where us.id = v_atc.user_story_id;
              if v_us_path is null
                 or not (v_dest_path = v_us_path or starts_with(v_dest_path, v_us_path || '/')) then
                v_outcome := 'refused';
                v_reason := 'module_outside_story_subtree';
              end if;
            end if;

            if v_outcome is null then
              if not p_dry_run then
                if p_field = 'tags' then
                  update public.atcs
                    set tags = v_new_tags, version = version + 1, updated_at = now()
                    where id = v_atc.id;
                elsif p_field = 'layer' then
                  update public.atcs
                    set layer = v_layer, version = version + 1, updated_at = now()
                    where id = v_atc.id;
                elsif p_field = 'priority' then
                  update public.atcs
                    set priority = v_priority, version = version + 1, updated_at = now()
                    where id = v_atc.id;
                elsif p_field = 'technique' then
                  update public.atcs
                    set technique = v_technique, version = version + 1, updated_at = now()
                    where id = v_atc.id;
                else
                  v_new_slug := v_dest_slug || '/' || regexp_replace(v_atc.slug, '^.*/', '');
                  update public.atcs
                    set module_id = v_dest_id, slug = v_new_slug,
                        version = version + 1, updated_at = now()
                    where id = v_atc.id;
                  v_slug := v_new_slug;
                end if;

                if exists (
                  select 1 from public.bunkai_test_failpoints f
                   where f.name = 'atc_bulk_edit.before_event'
                     and f.workspace_id = v_workspace_id
                ) then
                  raise exception 'test_failpoint' using errcode = 'P0001';
                end if;

                select coalesce(array_agg(distinct ts.test_id), '{}')
                  into v_affected_ids
                  from public.test_steps ts
                  where ts.atc_id = v_atc.id;

                insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
                values (
                  v_workspace_id, p_actor_user_id, 'atc', v_atc.id, 'atc.updated',
                  jsonb_build_object(
                    'title', v_atc.title,
                    'version', v_atc.version + 1,
                    'affected_test_ids', to_jsonb(v_affected_ids),
                    'changed_fields', jsonb_build_array(p_field),
                    'bulk', true
                  )
                );
                v_version := v_atc.version + 1;
              end if;
              v_outcome := 'changed';
            end if;
          end if;
        end if;
      end if;
    exception
      when unique_violation then
        v_outcome := 'refused';
        v_reason := 'slug_conflict';
        v_slug := v_orig_slug;
        v_version := v_orig_version;
      when others then
        v_outcome := 'refused';
        v_reason := 'write_failed';
        v_slug := v_orig_slug;
        v_version := v_orig_version;
    end;

    if v_outcome = 'changed' then
      v_changed := v_changed + 1;
    elsif v_outcome = 'unchanged' then
      v_unchanged := v_unchanged + 1;
    else
      v_refused := v_refused + 1;
    end if;

    v_outcomes := v_outcomes || jsonb_build_array(jsonb_build_object(
      'atc_id', v_row.id,
      'slug', v_slug,
      'title', v_title,
      'outcome', v_outcome,
      'reason', v_reason,
      'version', v_version
    ));
  end loop;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'field', p_field,
    'requested', v_requested,
    'changed', v_changed,
    'unchanged', v_unchanged,
    'refused', v_refused,
    'outcomes', v_outcomes
  );
end;
$$;

-- 6. bunkai_duplicate_module (0166): the same lock, because a copied ATC can keep a story above the source

create or replace function public.bunkai_duplicate_module(
  p_module_id uuid,
  p_name      text,
  p_segment   text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_limit             constant int := 200;
  v_name              text := btrim(p_name);
  v_project_id        uuid;
  v_workspace_id      uuid;
  v_parent_id         uuid;
  v_path              text;
  v_source_name       text;
  v_chain             uuid[];
  v_chain_now         uuid[];
  v_lock_id           uuid;
  v_level             uuid[];
  v_module_ids        uuid[];
  v_story_ids         uuid[];
  v_criterion_ids     uuid[];
  v_atc_ids           uuid[];
  v_new_module_ids    uuid[];
  v_new_story_ids     uuid[];
  v_new_criterion_ids uuid[];
  v_new_atc_ids       uuid[];
  v_new_path          text;
  v_position          int;
  v_items             int;
  v_skipped           int;
  v_clash             record;
  v_short             record;
  v_counts            jsonb;
  v_module            jsonb;
begin
  select project_id into v_project_id
    from public.modules where id = p_module_id;
  if v_project_id is null then
    raise exception 'module_not_found' using errcode = 'P0002';
  end if;

  select workspace_id into v_workspace_id
    from public.projects where id = v_project_id;
  if not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'module_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.bunkai_read_only_project_ids(v_workspace_id) as r(id)
     where r.id = v_project_id
  ) then
    raise exception 'project_read_only' using errcode = '45701';
  end if;

  if v_name is null or v_name = '' or char_length(v_name) > 80
     or p_segment is null or char_length(p_segment) > 40
     or p_segment !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'module_name_invalid' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock_shared(hashtextextended('bunkai_module_move:' || v_project_id::text, 0));

  with recursive up as (
    select m.parent_module_id as id, 1 as lvl
      from public.modules m
      where m.id = p_module_id and m.parent_module_id is not null
    union all
    select m.parent_module_id, up.lvl + 1
      from public.modules m
      join up on m.id = up.id
      where m.parent_module_id is not null
  )
  select coalesce(array_agg(id order by lvl desc), '{}'::uuid[]) into v_chain from up;

  foreach v_lock_id in array v_chain loop
    perform 1 from public.modules where id = v_lock_id for share;
  end loop;

  select parent_module_id, path, name into v_parent_id, v_path, v_source_name
    from public.modules
    where id = p_module_id and archived_at is null
    for share;
  if not found then
    raise exception 'module_not_found' using errcode = 'P0002';
  end if;

  with recursive up as (
    select v_parent_id as id, 1 as lvl where v_parent_id is not null
    union all
    select m.parent_module_id, up.lvl + 1
      from public.modules m
      join up on m.id = up.id
      where m.parent_module_id is not null
  )
  select coalesce(array_agg(id order by lvl desc), '{}'::uuid[]) into v_chain_now from up;
  if v_chain_now is distinct from v_chain then
    raise exception 'concurrent_change' using errcode = '40001';
  end if;

  v_new_path := regexp_replace(v_path, '[^/]*$', '') || p_segment;

  select m.id, m.name, m.archived_at is not null as archived into v_clash
    from public.modules m
    where m.project_id = v_project_id
      and (
        m.path = v_new_path
        or (m.parent_module_id is not distinct from v_parent_id and lower(btrim(m.name)) = lower(v_name))
      )
    order by m.archived_at nulls first, m.id
    limit 1;
  if found then
    raise exception 'module_name_taken' using
      errcode = '23505',
      detail = jsonb_build_object('module_id', v_clash.id, 'module_name', v_clash.name, 'archived', v_clash.archived)::text;
  end if;

  v_module_ids := array[p_module_id];
  v_level := v_module_ids;
  loop
    with locked as (
      select m.id from public.modules m
        where m.parent_module_id = any(v_level) and m.archived_at is null
        order by m.id
        for share
    )
    select array_agg(id) into v_level from locked;
    exit when v_level is null;
    v_module_ids := v_module_ids || v_level;
  end loop;

  with locked as (
    select us.id from public.user_stories us
      where us.module_id = any(v_module_ids) and us.archived_at is null
      order by us.id
      for share
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_story_ids from locked;

  with locked as (
    select ac.id from public.acceptance_criteria ac
      where ac.user_story_id = any(v_story_ids) and ac.archived_at is null
      order by ac.id
      for share
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_criterion_ids from locked;

  -- an ATC keeps a valid anchor when its story is copied from its own branch, or is active above the source
  select coalesce(array_agg(x.id) filter (where x.anchored), '{}'::uuid[]),
         count(*) filter (where not x.anchored)
    into v_atc_ids, v_skipped
    from (
      select a.id,
             us.archived_at is null
             and case when us.id = any(v_story_ids)
                      then am.path = sm.path or starts_with(am.path, sm.path || '/')
                      else us.module_id = any(v_chain)
                 end as anchored
        from public.atcs a
        join public.modules am on am.id = a.module_id
        join public.user_stories us on us.id = a.user_story_id
        join public.modules sm on sm.id = us.module_id
        where a.module_id = any(v_module_ids) and a.archived_at is null
    ) x;

  v_items := cardinality(v_module_ids) + cardinality(v_story_ids)
           + cardinality(v_criterion_ids) + cardinality(v_atc_ids);
  if v_items > c_limit then
    raise exception 'duplicate_limit_exceeded' using
      errcode = '45810',
      detail = jsonb_build_object('limit', c_limit, 'items', v_items)::text;
  end if;

  perform 1 from public.user_stories us
    where us.id in (select a.user_story_id from public.atcs a where a.id = any(v_atc_ids))
    order by us.id
    for share;
  perform 1 from public.atcs a where a.id = any(v_atc_ids) order by a.id for share;
  if exists (
    select 1 from public.atcs a
      join public.user_stories us on us.id = a.user_story_id
      where a.id = any(v_atc_ids)
        and (a.archived_at is not null or us.archived_at is not null or a.module_id <> all(v_module_ids))
  ) then
    raise exception 'concurrent_change' using errcode = '40001';
  end if;

  select a.id, a.slug, a.title into v_short
    from public.atcs a
    where a.id = any(v_atc_ids) and length(a.title) < 3
    order by a.created_at, a.id
    limit 1;
  if found then
    raise exception 'source_atc_title_too_short' using
      errcode = '45811',
      detail = jsonb_build_object('atc_id', v_short.id, 'atc_slug', v_short.slug, 'atc_title', v_short.title)::text;
  end if;

  v_new_module_ids := array(select gen_random_uuid() from unnest(v_module_ids));
  v_new_story_ids := array(select gen_random_uuid() from unnest(v_story_ids));
  v_new_criterion_ids := array(select gen_random_uuid() from unnest(v_criterion_ids));
  v_new_atc_ids := array(select gen_random_uuid() from unnest(v_atc_ids));

  select coalesce(max(m.position), -1) + 1 into v_position
    from public.modules m
    where m.project_id = v_project_id and m.parent_module_id is not distinct from v_parent_id;

  insert into public.modules (id, project_id, parent_module_id, path, name, description, position)
  select mm.new_id,
         v_project_id,
         case when m.id = p_module_id then v_parent_id else pm.new_id end,
         v_new_path || substr(m.path, char_length(v_path) + 1),
         case when m.id = p_module_id then v_name else m.name end,
         m.description,
         case when m.id = p_module_id then v_position else m.position end
    from unnest(v_module_ids, v_new_module_ids) as mm(old_id, new_id)
    join public.modules m on m.id = mm.old_id
    left join unnest(v_module_ids, v_new_module_ids) as pm(old_id, new_id) on pm.old_id = m.parent_module_id;

  -- the explorer lists stories and ATCs by created_at, so one shared instant would shuffle the copy
  insert into public.user_stories (id, module_id, project_id, title, description, status, created_at)
  select sm.new_id, mm.new_id, v_project_id, us.title, us.description, 'draft',
         now() + row_number() over (order by us.created_at, us.id) * interval '1 microsecond'
    from unnest(v_story_ids, v_new_story_ids) as sm(old_id, new_id)
    join public.user_stories us on us.id = sm.old_id
    join unnest(v_module_ids, v_new_module_ids) as mm(old_id, new_id) on mm.old_id = us.module_id;

  insert into public.acceptance_criteria (id, user_story_id, title, description, position)
  select cm.new_id, sm.new_id, ac.title, ac.description, ac.position
    from unnest(v_criterion_ids, v_new_criterion_ids) as cm(old_id, new_id)
    join public.acceptance_criteria ac on ac.id = cm.old_id
    join unnest(v_story_ids, v_new_story_ids) as sm(old_id, new_id) on sm.old_id = ac.user_story_id;

  insert into public.atcs (
    id, project_id, module_id, user_story_id, slug, title, layer, version, status, tags, technique, priority, created_at
  )
  select am.new_id, v_project_id, mm.new_id, coalesce(sm.new_id, a.user_story_id),
         regexp_replace(nm.path, '^.*/', '') || '/atc-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
         a.title, a.layer, 1, 'unrun', a.tags, a.technique, a.priority,
         now() + row_number() over (order by a.created_at, a.id) * interval '1 microsecond'
    from unnest(v_atc_ids, v_new_atc_ids) as am(old_id, new_id)
    join public.atcs a on a.id = am.old_id
    join unnest(v_module_ids, v_new_module_ids) as mm(old_id, new_id) on mm.old_id = a.module_id
    join public.modules nm on nm.id = mm.new_id
    left join unnest(v_story_ids, v_new_story_ids) as sm(old_id, new_id) on sm.old_id = a.user_story_id;

  insert into public.atc_steps (atc_id, position, content, input_data, expected)
  select am.new_id, s.position, s.content, s.input_data, s.expected
    from unnest(v_atc_ids, v_new_atc_ids) as am(old_id, new_id)
    join public.atc_steps s on s.atc_id = am.old_id;

  insert into public.atc_assertions (atc_id, position, content)
  select am.new_id, x.position, x.content
    from unnest(v_atc_ids, v_new_atc_ids) as am(old_id, new_id)
    join public.atc_assertions x on x.atc_id = am.old_id;

  insert into public.atc_acceptance_criteria (atc_id, acceptance_criterion_id)
  select am.new_id, coalesce(cm.new_id, ac.id)
    from unnest(v_atc_ids, v_new_atc_ids) as am(old_id, new_id)
    join public.atcs a on a.id = am.old_id
    join public.atc_acceptance_criteria b on b.atc_id = am.old_id
    join public.acceptance_criteria ac
      on ac.id = b.acceptance_criterion_id
     and ac.user_story_id = a.user_story_id
     and ac.archived_at is null
    left join unnest(v_criterion_ids, v_new_criterion_ids) as cm(old_id, new_id) on cm.old_id = ac.id
    where cm.new_id is not null or a.user_story_id <> all(v_story_ids);

  v_counts := jsonb_build_object(
    'modules', cardinality(v_module_ids),
    'user_stories', cardinality(v_story_ids),
    'acceptance_criteria', cardinality(v_criterion_ids),
    'atcs', cardinality(v_atc_ids),
    'atcs_skipped', v_skipped
  );

  if exists (
    select 1 from public.bunkai_test_failpoints f
     where f.name = 'module_duplicate.before_event'
       and f.workspace_id = v_workspace_id
  ) then
    raise exception 'test_failpoint' using errcode = 'P0001';
  end if;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'module', v_new_module_ids[1], 'module.duplicated',
    jsonb_build_object('name', v_name, 'source_module_id', p_module_id, 'source_name', v_source_name) || v_counts
  );

  select jsonb_build_object(
           'id', m.id, 'project_id', m.project_id, 'parent_module_id', m.parent_module_id,
           'path', m.path, 'name', m.name, 'position', m.position,
           'description', m.description, 'created_at', m.created_at
         ) into v_module
    from public.modules m
    where m.id = v_new_module_ids[1];

  return jsonb_build_object('module', v_module, 'counts', v_counts);
end;
$$;

-- 7. bunkai_list_activity (0166, person overload): user_story.moved joins the feed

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

  -- the roster raises for a non-member caller, so the checks are nested ifs: `or` has no evaluation order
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
