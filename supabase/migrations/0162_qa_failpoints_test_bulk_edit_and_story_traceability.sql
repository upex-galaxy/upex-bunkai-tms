-- Test failpoints. Only the service role can arm or clear them.
--
--   test_bulk_edit.before_event (per workspace, every Test of a bulk tag edit):
--     insert into public.bunkai_test_failpoints (name, workspace_id)
--     values ('test_bulk_edit.before_event', '<workspace-id>');
--     delete from public.bunkai_test_failpoints
--      where name = 'test_bulk_edit.before_event' and workspace_id = '<workspace-id>';
--
--   test_bulk_edit.before_event:<test-id> (per workspace, that Test only):
--     insert into public.bunkai_test_failpoints (name, workspace_id)
--     values ('test_bulk_edit.before_event:<test-id>', '<workspace-id>');
--     delete from public.bunkai_test_failpoints
--      where name = 'test_bulk_edit.before_event:<test-id>' and workspace_id = '<workspace-id>';
--
--   story_traceability.read (per workspace):
--     insert into public.bunkai_test_failpoints (name, workspace_id)
--     values ('story_traceability.read', '<workspace-id>');
--     delete from public.bunkai_test_failpoints
--      where name = 'story_traceability.read' and workspace_id = '<workspace-id>';
--
-- A failing Test of a real bulk edit is reported write_failed and nothing of it
-- is written; the other Tests are saved. A dry run never reads the failpoint.
-- The traceability read raises test_failpoint (P0001), which the route answers
-- as 500 internal_error. The older test_bulk_tags.before_event names still work.

create or replace function public.bunkai_bulk_edit_test_tags(
  p_actor_user_id uuid,
  p_workspace_id  uuid,
  p_test_ids      uuid[],
  p_mode          text,
  p_tags          text[],
  p_dry_run       boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_ceiling   constant int := 200;
  c_max_tags  constant int := 20;
  v_tags      text[];
  v_id        uuid;
  v_test      record;
  v_new_tags  text[];
  v_outcome   text;
  v_reason    text;
  v_out_tags  text[];
  v_version   int;
  v_orig_tags text[];
  v_orig_ver  int;
  v_outcomes  jsonb := '[]'::jsonb;
  v_requested int := 0;
  v_changed   int := 0;
  v_unchanged int := 0;
  v_refused   int := 0;
begin
  if auth.uid() is not null and auth.uid() <> p_actor_user_id then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  p_dry_run := coalesce(p_dry_run, false);

  perform public.bunkai_assert_actor_can_write_workspace(p_actor_user_id, p_workspace_id);

  if p_test_ids is null
     or cardinality(p_test_ids) = 0
     or array_position(p_test_ids, null) is not null
     or (select count(distinct x) from unnest(p_test_ids) as u(x)) > c_ceiling then
    raise exception 'bulk_selection_invalid' using errcode = '45129';
  end if;

  if p_mode is null or p_mode not in ('add', 'remove')
     or p_tags is null
     or cardinality(p_tags) = 0
     or cardinality(p_tags) > c_max_tags
     or exists (select 1 from unnest(p_tags) as u(t) where t is null or btrim(t) = '') then
    raise exception 'bulk_change_invalid' using errcode = '45130';
  end if;

  v_tags := public.bunkai_normalize_test_tags(p_tags);
  if exists (
    select 1 from unnest(v_tags) as u(t)
    where char_length(t) > 50 or position(',' in t) > 0
  ) then
    raise exception 'bulk_change_invalid' using errcode = '45130';
  end if;

  for v_id in
    select distinct x from unnest(p_test_ids) as u(x) order by x
  loop
    v_requested := v_requested + 1;
    v_outcome := null;
    v_reason := null;
    v_out_tags := null;
    v_version := null;
    v_orig_tags := null;
    v_orig_ver := null;

    begin
      if p_dry_run then
        select t.id, t.version, t.tags, t.archived_at
          into v_test
          from public.tests t
          where t.id = v_id and t.workspace_id = p_workspace_id;
      else
        select t.id, t.version, t.tags, t.archived_at
          into v_test
          from public.tests t
          where t.id = v_id and t.workspace_id = p_workspace_id
          for no key update;
      end if;

      if not found then
        v_outcome := 'refused';
        v_reason := 'not_found';
      else
        v_orig_tags := v_test.tags;
        v_orig_ver := v_test.version;
        v_out_tags := v_orig_tags;
        v_version := v_orig_ver;

        if v_test.archived_at is not null then
          v_outcome := 'refused';
          v_reason := 'archived';
        else
          if p_mode = 'add' then
            v_new_tags := v_test.tags || array(
              select u.t
                from unnest(v_tags) with ordinality as u(t, ord)
                where not exists (
                  select 1 from unnest(v_test.tags) as e(t)
                   where (public.bunkai_normalize_test_tags(array[e.t]))[1] = u.t
                )
                order by u.ord
            );
          else
            v_new_tags := array(
              select e.t
                from unnest(v_test.tags) with ordinality as e(t, ord)
                where coalesce((public.bunkai_normalize_test_tags(array[e.t]))[1], e.t) <> all (v_tags)
                order by e.ord
            );
          end if;

          if cardinality(v_new_tags) = cardinality(v_test.tags) then
            v_outcome := 'unchanged';
          elsif cardinality(v_new_tags) > c_max_tags then
            v_outcome := 'refused';
            v_reason := 'tags_limit_exceeded';
          else
            if not p_dry_run then
              update public.tests
                set tags = v_new_tags, version = version + 1
                where id = v_test.id;

              if exists (
                select 1 from public.bunkai_test_failpoints f
                 where f.name in (
                         'test_bulk_tags.before_event', 'test_bulk_tags.before_event:' || v_test.id::text,
                         'test_bulk_edit.before_event', 'test_bulk_edit.before_event:' || v_test.id::text
                       )
                   and f.workspace_id = p_workspace_id
              ) then
                raise exception 'test_failpoint' using errcode = 'P0001';
              end if;

              insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
              values (
                p_workspace_id, p_actor_user_id, 'test', v_test.id, 'test.tags_changed',
                jsonb_build_object(
                  'version', v_test.version + 1,
                  'old_tags', to_jsonb(v_test.tags),
                  'new_tags', to_jsonb(v_new_tags),
                  'bulk', true
                )
              );
            end if;
            v_outcome := 'changed';
            v_out_tags := v_new_tags;
            v_version := v_test.version + 1;
          end if;
        end if;
      end if;
    exception
      when others then
        v_outcome := 'refused';
        v_reason := 'write_failed';
        v_out_tags := v_orig_tags;
        v_version := v_orig_ver;
    end;

    if v_outcome = 'changed' then
      v_changed := v_changed + 1;
    elsif v_outcome = 'unchanged' then
      v_unchanged := v_unchanged + 1;
    else
      v_refused := v_refused + 1;
    end if;

    v_outcomes := v_outcomes || jsonb_build_array(jsonb_build_object(
      'test_id', v_id,
      'outcome', v_outcome,
      'reason', v_reason,
      'tags', to_jsonb(v_out_tags),
      'version', v_version
    ));
  end loop;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'mode', p_mode,
    'requested', v_requested,
    'changed', v_changed,
    'unchanged', v_unchanged,
    'refused', v_refused,
    'outcomes', v_outcomes
  );
end;
$$;

create or replace function public.bunkai_report_story_traceability(
  p_actor_user_id  uuid,
  p_user_story_id  uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id   uuid;
  v_workspace_id uuid;
  v_result       jsonb;
begin
  -- 0. Actor bind, step 0, before any table read. Unchanged from 0068.
  if auth.uid() is not null and auth.uid() <> p_actor_user_id then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;

  -- 1. Resolve scope through module_id, re-check READ membership. Unchanged.
  select m.project_id, p.workspace_id into v_project_id, v_workspace_id
    from public.user_stories us
    join public.modules  m on m.id = us.module_id
    join public.projects p on p.id = m.project_id
   where us.id = p_user_story_id;
  if v_workspace_id is null then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;
  perform public.bunkai_assert_actor_can_read_workspace(p_actor_user_id, v_workspace_id);

  if exists (
    select 1 from public.bunkai_test_failpoints f
     where f.name = 'story_traceability.read'
       and f.workspace_id = v_workspace_id
  ) then
    raise exception 'test_failpoint' using errcode = 'P0001';
  end if;

  -- 2. ONE statement, ONE snapshot (EC12, unchanged from 0068).
  with archived_anc as (
    select path from public.modules
     where project_id = v_project_id and archived_at is not null
  ),
  live_atc as (
    -- Now also selects the module identity (m.id, m.name) — the ONLY change
    -- to this CTE's projection. `modules` was already joined for the
    -- archived-module/archived-ancestor exclusion below; this just keeps two
    -- more of its already-fetched columns.
    -- BK-571: an ATC archived on its own is evidence (AC-07), so the ATC-level
    -- archived filter is gone and archived_at travels for the marker. An ATC under
    -- an archived Module stays excluded below, as before.
    select a.id, a.slug, a.title, a.layer, m.id as module_id, m.name as module_name,
           a.archived_at
      from public.atcs a
      join public.modules m on m.id = a.module_id
     where a.project_id = v_project_id
       and m.archived_at is null
       and not exists (
         select 1 from archived_anc anc
          where m.path like anc.path || '/%'
       )
  ),
  crit as (
    select ac.id, ac.title, ac.position
      from public.acceptance_criteria ac
     where ac.user_story_id = p_user_story_id
       and ac.archived_at is null
  ),
  pair as (
    -- Carries module_id/module_name through alongside the pre-existing
    -- slug/title/layer passthrough. Same load-bearing scope guard as 0068
    -- (joining against `live_atc`, never raw `atcs`).
    select c.id as ac_id, la.id as atc_id, la.slug, la.title, la.layer,
           la.module_id, la.module_name, la.archived_at
      from crit c
      join public.atc_acceptance_criteria j on j.acceptance_criterion_id = c.id
      join live_atc la on la.id = j.atc_id
  ),
  latest_run as (
    select distinct on (ra.atc_id)
           ra.atc_id,
           r.id as run_id,
           r.status as run_status,
           ra.status as atc_status,
           r.started_at,
           r.finished_at,
           r.test_id as run_test_id,
           r.test_title as run_test_title,
           case
             when r.status  = 'running' then 'in_flight'
             when r.status  = 'aborted' then 'aborted'
             when ra.status = 'pending' then 'in_flight'
             else ra.status
           end as state
      from public.run_atcs ra
      join public.runs r on r.id = ra.run_id
     where ra.atc_id in (select atc_id from pair)
       and r.project_id = v_project_id
     order by ra.atc_id, r.started_at desc, r.id desc
  ),
  chain_test as (
    -- BK-596: a report surface, so an archived Test stays evidence. A live
    -- chaining Test is preferred over an archived one; ties keep the old order.
    select distinct on (ts.atc_id) ts.atc_id, ts.test_id, t.title as test_title,
           t.archived_at as test_archived_at
      from public.test_steps ts
      join public.tests t on t.id = ts.test_id
     where ts.atc_id in (select atc_id from pair)
     order by ts.atc_id, (t.archived_at is not null), ts.test_id
  ),
  chain_bug as (
    select b.id, b.title, b.severity, b.status, b.created_at,
           b.run_id, b.run_step_id, b.atc_id
      from public.bugs b
     where b.project_id = v_project_id
       and b.atc_id in (select atc_id from pair)
  )
  select jsonb_build_object(
    'story', (
      select jsonb_build_object(
        'id', us.id, 'title', us.title,
        'status', us.status, 'archived_at', us.archived_at
      )
        from public.user_stories us
       where us.id = p_user_story_id
    ),
    'criteria', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id,
          'title', c.title,
          'atcs', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', pr.atc_id,
                'slug', pr.slug,
                'title', pr.title,
                'layer', pr.layer,
                'archived_at', pr.archived_at,
                'module', jsonb_build_object('id', pr.module_id, 'name', pr.module_name),
                'test', coalesce(
                  -- The Run's own start-time title (a past Run keeps its name);
                  -- archived_at is the Test's current state.
                  (select jsonb_build_object('id', lr.run_test_id, 'title', lr.run_test_title,
                                             'archived_at', rt.archived_at)
                     from latest_run lr
                     join public.tests rt on rt.id = lr.run_test_id
                    where lr.atc_id = pr.atc_id and lr.run_test_id is not null),
                  (select jsonb_build_object('id', ct.test_id, 'title', ct.test_title,
                                             'archived_at', ct.test_archived_at)
                     from chain_test ct
                    where ct.atc_id = pr.atc_id)
                ),
                'latest_run', (
                  select jsonb_build_object(
                    'run_id', lr.run_id,
                    'run_status', lr.run_status,
                    'atc_status', lr.atc_status,
                    'started_at', lr.started_at,
                    'finished_at', lr.finished_at,
                    'state', lr.state
                  )
                    from latest_run lr
                   where lr.atc_id = pr.atc_id
                ),
                'defects', coalesce((
                  select jsonb_agg(
                    jsonb_build_object(
                      'id', cb.id, 'title', cb.title, 'severity', cb.severity,
                      'status', cb.status, 'created_at', cb.created_at,
                      'run_id', cb.run_id, 'run_step_id', cb.run_step_id
                    )
                    order by cb.created_at desc
                  )
                    from chain_bug cb
                   where cb.atc_id = pr.atc_id
                ), '[]'::jsonb)
              )
              order by pr.slug
            )
              from pair pr
             where pr.ac_id = c.id
          ), '[]'::jsonb)
        )
        order by c.position
      )
        from crit c
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;
