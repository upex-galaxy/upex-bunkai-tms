-- 0165_user_story_restore (BK-3317): restore a User Story with what its own archive took. Additive; replaced bodies keep their signature, grants and return shape.

-- 1. bunkai_archive_user_story (0111): one batch id per call

create or replace function public.bunkai_archive_user_story(p_story_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id   uuid;
  v_workspace_id uuid;
  v_now          timestamptz := now();
  v_batch_id     uuid := gen_random_uuid();
  v_row          public.user_stories;
begin
  -- The module is the authoritative owner (user_stories.project_id is
  -- nullable), the same lookup bunkai_archive_module_subtree makes.
  select m.project_id into v_project_id
    from public.user_stories us
    join public.modules m on m.id = us.module_id
    where us.id = p_story_id;
  if v_project_id is null then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;

  select workspace_id into v_workspace_id
    from public.projects where id = v_project_id;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  update public.user_stories set archived_at = v_now, archive_batch_id = v_batch_id
    where id = p_story_id and archived_at is null
    returning * into v_row;
  if v_row.id is null then
    raise exception 'already_archived' using errcode = '55000';
  end if;

  update public.acceptance_criteria set archived_at = v_now, archive_batch_id = v_batch_id
    where user_story_id = p_story_id and archived_at is null;

  update public.atcs set archived_at = v_now, archive_batch_id = v_batch_id
    where user_story_id = p_story_id and archived_at is null;

  return jsonb_build_object(
    'id', v_row.id,
    'module_id', v_row.module_id,
    'project_id', v_row.project_id,
    'title', v_row.title,
    'description', v_row.description,
    'external_id', v_row.external_id,
    'external_url', v_row.external_url,
    'status', v_row.status,
    'created_at', v_row.created_at,
    'archived_at', v_row.archived_at
  );
end;
$$;

comment on column public.user_stories.archive_batch_id is
  'Which cascade took this row down: a Module archive (BK-601) or a User Story archive (BK-3317). NULL when live, archived on its own, or archived before batches were stamped.';
comment on column public.acceptance_criteria.archive_batch_id is
  'Which cascade took this row down: a Module archive (BK-601) or a User Story archive (BK-3317). NULL when live, archived on its own, or archived before batches were stamped.';
comment on column public.atcs.archive_batch_id is
  'Which cascade took this row down: a Module archive (BK-601) or a User Story archive (BK-3317). NULL when live, archived on its own, or archived before batches were stamped.';

-- 2. bunkai_restore_user_story: the inverse, with the selection, refusals and lock order of bunkai_restore_module_subtree (0117)

create or replace function public.bunkai_restore_user_story(p_story_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id    uuid;
  v_workspace_id  uuid;
  v_module_id     uuid;
  v_title         text;
  v_archived_at   timestamptz;
  v_batch_id      uuid;
  v_chain         uuid[];
  v_lock_id       uuid;
  v_ancestor_id   uuid;
  v_ancestor_name text;
  v_conflict      text;
  v_atc_ids       uuid[];
  c_acs           int := 0;
  c_atcs          int := 0;
begin
  select us.module_id, m.project_id into v_module_id, v_project_id
    from public.user_stories us
    join public.modules m on m.id = us.module_id
    where us.id = p_story_id;
  if v_project_id is null then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;

  select workspace_id into v_workspace_id
    from public.projects where id = v_project_id;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  with recursive up as (
    select m.id, m.parent_module_id, 1 as lvl
      from public.modules m
      where m.id = v_module_id
    union all
    select m.id, m.parent_module_id, up.lvl + 1
      from public.modules m
      join up on m.id = up.parent_module_id
  )
  select coalesce(array_agg(id order by lvl desc), '{}'::uuid[]) into v_chain from up;

  foreach v_lock_id in array v_chain loop
    perform 1 from public.modules where id = v_lock_id for share;
  end loop;

  select module_id, title, archived_at, archive_batch_id
    into v_module_id, v_title, v_archived_at, v_batch_id
    from public.user_stories
    where id = p_story_id
    for update;

  if v_archived_at is null then
    return jsonb_build_object(
      'id', p_story_id, 'title', v_title, 'changed', false,
      'user_stories', 0, 'acceptance_criteria', 0, 'atcs', 0
    );
  end if;

  with recursive up as (
    select m.id, m.name, m.parent_module_id, m.archived_at, 1 as lvl
      from public.modules m
      where m.id = v_module_id
    union all
    select m.id, m.name, m.parent_module_id, m.archived_at, up.lvl + 1
      from public.modules m
      join up on m.id = up.parent_module_id
  )
  select id, name into v_ancestor_id, v_ancestor_name
    from up
    where archived_at is not null
    order by lvl
    limit 1;
  if v_ancestor_id is not null then
    raise exception 'ancestor_archived' using
      errcode = '45004',
      detail = jsonb_build_object('ancestor_id', v_ancestor_id, 'ancestor_name', v_ancestor_name)::text;
  end if;

  select upper(x.external_id) into v_conflict
    from public.user_stories x
    join public.user_stories a
      on a.project_id = x.project_id
     and upper(a.external_id) = upper(x.external_id)
     and a.archived_at is null
    where x.id = p_story_id
      and x.external_id is not null
    limit 1;
  if v_conflict is not null then
    raise exception 'story_key_collision' using
      errcode = '45006',
      detail = jsonb_build_object('external_id', v_conflict)::text;
  end if;

  update public.user_stories set archived_at = null, archive_batch_id = null
    where id = p_story_id;

  update public.acceptance_criteria x set archived_at = null, archive_batch_id = null
    where x.user_story_id = p_story_id
      and case when v_batch_id is not null
               then x.archive_batch_id = v_batch_id
               else x.archive_batch_id is null and x.archived_at = v_archived_at
          end;
  get diagnostics c_acs = row_count;

  perform 1 from public.modules m
    where m.id in (select x.module_id from public.atcs x where x.user_story_id = p_story_id)
    order by m.id
    for share;

  select coalesce(array_agg(x.id), '{}'::uuid[]) into v_atc_ids
    from public.atcs x
    where x.user_story_id = p_story_id
      and (
        (v_batch_id is not null and x.archive_batch_id = v_batch_id)
        or (x.archive_batch_id is null and x.archived_by is null and x.archived_at = v_archived_at)
      );

  update public.atcs a set archived_at = null, archived_by = null, archive_batch_id = null
    from public.modules m
    where a.id = any(v_atc_ids)
      and m.id = a.module_id
      and m.archived_at is null;
  get diagnostics c_atcs = row_count;

  -- an ATC whose own Module is still archived waits for that Module (ADR-0023)
  update public.atcs a
    set archived_at = m.archived_at, archived_by = null, archive_batch_id = null
    from public.modules m
    where a.id = any(v_atc_ids)
      and m.id = a.module_id
      and m.archived_at is not null;

  if exists (
    select 1 from public.bunkai_test_failpoints f
     where f.name = 'user_story_restore.before_event'
       and f.workspace_id = v_workspace_id
  ) then
    raise exception 'test_failpoint' using errcode = 'P0001';
  end if;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'user_story', p_story_id, 'user_story.restored',
    jsonb_build_object('user_stories', 1, 'acceptance_criteria', c_acs, 'atcs', c_atcs)
  );

  return jsonb_build_object(
    'id', p_story_id, 'title', v_title, 'changed', true,
    'user_stories', 1, 'acceptance_criteria', c_acs, 'atcs', c_atcs
  );
end;
$$;

revoke execute on function public.bunkai_restore_user_story(uuid) from public, anon;
grant execute on function public.bunkai_restore_user_story(uuid) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_restore_user_story(uuid) from qa_inspector_ro;
  end if;
end;
$$;

-- 3. bunkai_list_activity (0163, person overload): user_story.restored joins the feed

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
