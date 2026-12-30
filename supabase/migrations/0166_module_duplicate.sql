-- 0166_module_duplicate (BK-3318): copy a Module with its active sub-modules, User Stories, Acceptance Criteria and ATCs. Additive; the replaced body keeps its signature, grants and return shape.

-- 1. bunkai_duplicate_module: one transaction, actor from auth.uid(), every refusal before the first write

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

revoke execute on function public.bunkai_duplicate_module(uuid, text, text) from public, anon;
grant execute on function public.bunkai_duplicate_module(uuid, text, text) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_duplicate_module(uuid, text, text) from qa_inspector_ro;
  end if;
end;
$$;

-- 2. bunkai_list_activity (0165, person overload): module.duplicated joins the feed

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
