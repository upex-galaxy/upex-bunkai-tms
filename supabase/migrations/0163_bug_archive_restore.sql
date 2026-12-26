-- 0163_bug_archive_restore (BK-3309): archive a defect and restore it. Every redefined body is its latest definition plus the archive change.

-- 1. Archive state

alter table public.bugs
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by uuid references auth.users(id) on delete set null;

comment on column public.bugs.archived_at is
  'BK-3309: when this defect was archived, NULL = active. Archived defects are read-only, leave every active list and count, and must be skipped by any tracker sync sender.';
comment on column public.bugs.archived_by is
  'BK-3309: who archived this defect. NULL when active or when that account was deleted.';

create index if not exists bugs_workspace_archived_idx
  on public.bugs (workspace_id, severity, created_at desc, id desc)
  where archived_at is not null;

-- 2. Archive and restore

create or replace function public.bunkai_archive_bug(p_bug_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor        uuid := auth.uid();
  v_workspace_id uuid;
  v_project_id   uuid;
  v_title        text;
  v_archived_at  timestamptz;
  v_changed      boolean := false;
begin
  select workspace_id, project_id into v_workspace_id, v_project_id
    from public.bugs
    where id = p_bug_id;
  if v_workspace_id is null or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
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

  select title, archived_at into v_title, v_archived_at
    from public.bugs
    where id = p_bug_id
    for no key update;
  if not found or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is null then
    update public.bugs
      set archived_at = now(),
          archived_by = v_actor
      where id = p_bug_id;

    insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
    values (v_workspace_id, v_actor, 'bug', p_bug_id, 'bug.archived', jsonb_build_object('title', v_title));

    v_changed := true;
  end if;

  return jsonb_build_object('bug', public.bunkai_bug_json(p_bug_id), 'changed', v_changed);
end;
$$;

revoke execute on function public.bunkai_archive_bug(uuid) from public, anon, service_role;
grant execute on function public.bunkai_archive_bug(uuid) to authenticated;

create or replace function public.bunkai_restore_bug(p_bug_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor        uuid := auth.uid();
  v_workspace_id uuid;
  v_project_id   uuid;
  v_title        text;
  v_archived_at  timestamptz;
  v_changed      boolean := false;
begin
  select workspace_id, project_id into v_workspace_id, v_project_id
    from public.bugs
    where id = p_bug_id;
  if v_workspace_id is null or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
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

  select title, archived_at into v_title, v_archived_at
    from public.bugs
    where id = p_bug_id
    for no key update;
  if not found or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is not null then
    update public.bugs
      set archived_at = null,
          archived_by = null
      where id = p_bug_id;

    insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
    values (v_workspace_id, v_actor, 'bug', p_bug_id, 'bug.restored', jsonb_build_object('title', v_title));

    v_changed := true;
  end if;

  return jsonb_build_object('bug', public.bunkai_bug_json(p_bug_id), 'changed', v_changed);
end;
$$;

revoke execute on function public.bunkai_restore_bug(uuid) from public, anon, service_role;
grant execute on function public.bunkai_restore_bug(uuid) to authenticated;

-- 3. Unassign on member removal or demotion: the one write an archived defect accepts. Internal, no role may call it.

create or replace function public.bunkai_unassign_archived_bug(p_bug_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id      uuid;
  v_previous_assignee uuid;
begin
  select workspace_id, assignee_user_id into v_workspace_id, v_previous_assignee
    from public.bugs
    where id = p_bug_id
      and archived_at is not null
      and assignee_user_id is not null
    for update;
  if not found then
    return;
  end if;

  update public.bugs
    set assignee_user_id = null
    where id = p_bug_id;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'bug', p_bug_id, 'bug.unassigned',
    jsonb_build_object('previous_assignee_user_id', v_previous_assignee, 'assignee_user_id', null)
  );
end;
$$;

revoke execute on function public.bunkai_unassign_archived_bug(uuid) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_archive_bug(uuid) from qa_inspector_ro;
    revoke all on function public.bunkai_restore_bug(uuid) from qa_inspector_ro;
    revoke all on function public.bunkai_unassign_archived_bug(uuid) from qa_inspector_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_rw') then
    revoke all on function public.bunkai_unassign_archived_bug(uuid) from qa_inspector_rw;
  end if;
end;
$$;

-- 4. Member removal (0114) and role change (0144)

create or replace function public.bunkai_remove_workspace_member(
  p_workspace_id uuid,
  p_user_id      uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller          uuid := auth.uid();
  v_caller_role     text;
  v_target_role     text;
  v_target_email    text;
  v_other_owners    int;
  v_bug_id          uuid;
  v_bug_archived    boolean;
  v_unassigned      int := 0;
  v_revoked_tokens  int := 0;
  v_revoked_invites int := 0;
begin
  -- 0. Actor bind.
  if v_caller is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  -- 1-2. Visibility, then caller role.
  select wm.role into v_caller_role
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
   where wm.workspace_id = p_workspace_id
     and wm.user_id = v_caller
     and wm.status = 'active'
     and w.deleted_at is null;
  if v_caller_role is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_caller_role not in ('admin', 'owner') then
    raise exception 'not_a_member' using errcode = '42501';
  end if;

  -- 3. Self-removal is Leave's job (0044), with Leave's own guards.
  if p_user_id = v_caller then
    raise exception 'cannot_remove_self' using errcode = '45220';
  end if;

  -- 4. Lock, then re-validate the caller against committed state.
  perform 1
     from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and (wm.user_id in (v_caller, p_user_id) or (wm.role = 'owner' and wm.status = 'active'))
    order by wm.user_id
    for update;

  v_caller_role := null;
  select wm.role into v_caller_role
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
   where wm.workspace_id = p_workspace_id
     and wm.user_id = v_caller
     and wm.status = 'active'
     and w.deleted_at is null;
  if v_caller_role is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_caller_role not in ('admin', 'owner') then
    raise exception 'not_a_member' using errcode = '42501';
  end if;

  -- 5. Target.
  select wm.role into v_target_role
    from public.workspace_members wm
   where wm.workspace_id = p_workspace_id
     and wm.user_id = p_user_id
     and wm.status = 'active';
  if v_target_role is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  -- 6. Ladder.
  if public.bunkai_workspace_role_rank(v_target_role) > public.bunkai_workspace_role_rank(v_caller_role) then
    raise exception 'cannot_remove_owner' using errcode = '45221';
  end if;

  -- 7. A workspace never reaches zero active owners (backstop).
  if v_target_role = 'owner' then
    select count(*) into v_other_owners
      from public.workspace_members wm
     where wm.workspace_id = p_workspace_id
       and wm.user_id <> p_user_id
       and wm.role = 'owner'
       and wm.status = 'active';
    if v_other_owners = 0 then
      raise exception 'sole_owner' using errcode = '45213';
    end if;
  end if;

  -- 8. Writes, one transaction. The Bugs are locked FOR UPDATE: a concurrent
  --    reassignment that commits first is re-checked against the WHERE
  --    (READ COMMITTED re-evaluation) and drops out, so a Bug that just moved
  --    to someone else is never unassigned by this removal.
  for v_bug_id, v_bug_archived in
    select b.id, b.archived_at is not null
      from public.bugs b
     where b.workspace_id = p_workspace_id
       and b.assignee_user_id = p_user_id
     order by b.id
     for update
  loop
    if v_bug_archived then
      perform public.bunkai_unassign_archived_bug(v_bug_id);
    else
      perform public.bunkai_assign_bug(v_bug_id, null);
    end if;
    v_unassigned := v_unassigned + 1;
  end loop;

  update public.access_tokens
     set revoked_at = now()
   where user_id = p_user_id
     and workspace_id = p_workspace_id
     and revoked_at is null;
  get diagnostics v_revoked_tokens = row_count;

  select u.email::text into v_target_email
    from auth.users u
   where u.id = p_user_id;
  if v_target_email is not null then
    update public.workspace_invites
       set revoked_at = now()
     where workspace_id = p_workspace_id
       and lower(email) = lower(v_target_email)
       and accepted_at is null
       and revoked_at is null;
    get diagnostics v_revoked_invites = row_count;
  end if;

  delete from public.workspace_members
   where workspace_id = p_workspace_id
     and user_id = p_user_id;

  if exists (
    select 1 from public.bunkai_test_failpoints f
     where f.name = 'member_remove.before_event'
       and f.workspace_id = p_workspace_id
  ) then
    raise exception 'test_failpoint' using errcode = 'P0001';
  end if;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    p_workspace_id, v_caller, 'workspace_member', p_user_id, 'member.removed',
    jsonb_build_object('removed_user_id', p_user_id, 'removed_role', v_target_role)
  );

  return jsonb_build_object(
    'removed_user_id', p_user_id,
    'removed_role', v_target_role,
    'revoked_token_count', v_revoked_tokens,
    'unassigned_bug_count', v_unassigned,
    'revoked_invite_count', v_revoked_invites
  );
end;
$$;

create or replace function public.bunkai_change_workspace_member_role(
  p_workspace_id uuid,
  p_user_id      uuid,
  p_role         text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller      uuid := auth.uid();
  v_caller_role text;
  v_target_role text;
  v_bug_id      uuid;
  v_bug_archived boolean;
  v_unassigned  int := 0;
begin
  if v_caller is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if p_role is null or p_role not in ('viewer', 'member', 'admin') then
    raise exception 'invalid_member_role' using errcode = '45227';
  end if;

  select wm.role into v_caller_role
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
   where wm.workspace_id = p_workspace_id
     and wm.user_id = v_caller
     and wm.status = 'active'
     and w.deleted_at is null;
  if v_caller_role is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_caller_role not in ('admin', 'owner') then
    raise exception 'not_an_admin' using errcode = '42501';
  end if;

  if p_user_id = v_caller then
    raise exception 'cannot_change_own_role' using errcode = '45225';
  end if;

  perform 1
     from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and (wm.user_id in (v_caller, p_user_id) or (wm.role = 'owner' and wm.status = 'active'))
    order by wm.user_id
    for update;

  v_caller_role := null;
  select wm.role into v_caller_role
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
   where wm.workspace_id = p_workspace_id
     and wm.user_id = v_caller
     and wm.status = 'active'
     and w.deleted_at is null;
  if v_caller_role is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_caller_role not in ('admin', 'owner') then
    raise exception 'not_an_admin' using errcode = '42501';
  end if;

  select wm.role into v_target_role
    from public.workspace_members wm
   where wm.workspace_id = p_workspace_id
     and wm.user_id = p_user_id
     and wm.status = 'active';
  if v_target_role is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  if v_target_role = 'owner'
     or public.bunkai_workspace_role_rank(v_target_role) > public.bunkai_workspace_role_rank(v_caller_role) then
    raise exception 'cannot_change_owner_role' using errcode = '45226';
  end if;

  if v_target_role = p_role then
    return jsonb_build_object(
      'user_id', p_user_id,
      'previous_role', v_target_role,
      'role', p_role,
      'changed', false,
      'unassigned_bug_count', 0
    );
  end if;

  update public.workspace_members
     set role = p_role
   where workspace_id = p_workspace_id
     and user_id = p_user_id;

  if p_role = 'viewer' then
    for v_bug_id, v_bug_archived in
      select b.id, b.archived_at is not null
        from public.bugs b
       where b.workspace_id = p_workspace_id
         and b.assignee_user_id = p_user_id
       order by b.id
       for update
    loop
      if v_bug_archived then
        perform public.bunkai_unassign_archived_bug(v_bug_id);
      else
        perform public.bunkai_assign_bug(v_bug_id, null);
      end if;
      v_unassigned := v_unassigned + 1;
    end loop;
  end if;

  if exists (
    select 1 from public.bunkai_test_failpoints f
     where f.name = 'member_role_change.before_event'
       and f.workspace_id = p_workspace_id
  ) then
    raise exception 'test_failpoint' using errcode = 'P0001';
  end if;

  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    p_workspace_id, v_caller, 'workspace_member', p_user_id, 'member.role_changed',
    jsonb_build_object('user_id', p_user_id, 'previous_role', v_target_role, 'role', p_role)
  );

  return jsonb_build_object(
    'user_id', p_user_id,
    'previous_role', v_target_role,
    'role', p_role,
    'changed', true,
    'unassigned_bug_count', v_unassigned
  );
end;
$$;

-- 5. bunkai_assign_bug (0118): refuses an archived defect

create or replace function public.bunkai_assign_bug(
  p_bug_id           uuid,
  p_assignee_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id      uuid;
  v_previous_assignee uuid;
  v_assignee_status   text;
  v_assignee_role     text;
  v_action            text;
  v_archived_at       timestamptz;
begin
  -- 1. Resolve the bug. A nonexistent bug OR one in a workspace the caller
  --    isn't even a member of both raise the SAME not-found (non-disclosure).
  select workspace_id, assignee_user_id, archived_at
    into v_workspace_id, v_previous_assignee, v_archived_at
    from public.bugs
    where id = p_bug_id;
  if v_workspace_id is null or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
  end if;

  -- 2. Write-role gate. Disclosed as a DISTINCT error from not-found — safe,
  --    since the caller (a genuine member) can already SELECT this bug.
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is not null then
    raise exception 'bug_archived' using errcode = '45321';
  end if;

  -- 3. No-op: identical assign/unassign — silent, no audit row (mirrors
  --    0023's no-op convention for a same-parent module move).
  if p_assignee_user_id is not distinct from v_previous_assignee then
    return public.bunkai_bug_json(p_bug_id);
  end if;

  -- 4. Assignee eligibility (only when assigning/reassigning to someone, not
  --    on unassign) — the ONE cross-user read this function needs: a
  --    workspace_members row for a user OTHER than the caller, scoped to the
  --    bug's OWN already-authorized workspace_id. Locked, so a removal cannot
  --    pass between this check and the write. Judged at step 5, once the caller
  --    is known to still be here.
  if p_assignee_user_id is not null then
    select status, role into v_assignee_status, v_assignee_role
      from public.workspace_members
      where workspace_id = v_workspace_id
        and user_id = p_assignee_user_id
      for update;
  end if;

  -- 5. Lock the Bug (members first, then Bugs) and re-read it, then re-validate
  --    the caller against what committed during either wait. Same answers as
  --    steps 1 and 2. A removal's own unassign passes: its caller is active.
  select assignee_user_id, archived_at into v_previous_assignee, v_archived_at
    from public.bugs
    where id = p_bug_id
    for update;
  if not found or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_archived_at is not null then
    raise exception 'bug_archived' using errcode = '45321';
  end if;
  if p_assignee_user_id is not null then
    if v_assignee_status is distinct from 'active' then
      raise exception 'bug_assignee_not_workspace_member' using errcode = '45312';
    end if;
    if v_assignee_role = 'viewer' then
      raise exception 'bug_assignee_view_only' using errcode = '45313';
    end if;
  end if;
  if p_assignee_user_id is not distinct from v_previous_assignee then
    return public.bunkai_bug_json(p_bug_id);
  end if;

  -- 6. Mutation, re-scoped to THIS bug only (never a broader WHERE).
  update public.bugs
    set assignee_user_id = p_assignee_user_id
    where id = p_bug_id;

  -- 7. Audit — action depends on the old/new assignment state.
  v_action := case
    when v_previous_assignee is null then 'bug.assigned'
    when p_assignee_user_id is null then 'bug.unassigned'
    else 'bug.reassigned'
  end;
  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'bug', p_bug_id, v_action,
    jsonb_build_object(
      'previous_assignee_user_id', v_previous_assignee,
      'assignee_user_id', p_assignee_user_id
    )
  );

  -- 8. Return the composed bug json.
  return public.bunkai_bug_json(p_bug_id);
end;
$$;

-- 6. bunkai_transition_bug_status (0147): refuses an archived defect

create or replace function public.bunkai_transition_bug_status(
  p_bug_id     uuid,
  p_new_status text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id     uuid;
  v_assignee_user_id uuid;
  v_old_status       text;
  v_old_rank         int;
  v_new_rank         int;
  v_archived_at      timestamptz;
begin
  -- 1. Resolve the bug. A nonexistent bug OR one in a workspace the caller
  --    isn't even a member of both raise the SAME not-found (non-disclosure).
  select workspace_id, status, assignee_user_id, archived_at
    into v_workspace_id, v_old_status, v_assignee_user_id, v_archived_at
    from public.bugs
    where id = p_bug_id
    for no key update;
  if v_workspace_id is null or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
  end if;

  -- 2. Write-role gate. Disclosed as a DISTINCT error from not-found — safe,
  --    since the caller (a genuine member) can already SELECT this bug.
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is not null then
    raise exception 'bug_archived' using errcode = '45321';
  end if;

  -- 3. Adjacency check (Primary, friendly AC-specific messages) — holds OLD
  --    status in the same call. An unrecognized p_new_status ranks 0, which
  --    always falls into the "backward" bucket below (never the "skip" one).
  v_old_rank := case v_old_status
    when 'open' then 1 when 'in_progress' then 2
    when 'resolved' then 3 when 'closed' then 4 else 0 end;
  v_new_rank := case p_new_status
    when 'open' then 1 when 'in_progress' then 2
    when 'resolved' then 3 when 'closed' then 4 else 0 end;

  if v_new_rank > v_old_rank + 1 then
    raise exception 'bug_status_transition_skipped' using errcode = '45310';
  end if;
  if v_new_rank <= v_old_rank then
    raise exception 'bug_status_transition_backward' using errcode = '45311';
  end if;

  -- 4. Mutation, re-scoped to THIS bug only (never a broader WHERE).
  update public.bugs
    set status = p_new_status
    where id = p_bug_id;

  -- 5. Audit. assignee_user_id is snapshotted at write time so BK-212's
  --    future consumer knows WHO to notify without a live join (mirrors
  --    0053's own reason for snapshotting payload at write time).
  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'bug', p_bug_id, 'bug.status_changed',
    jsonb_build_object(
      'previous_status', v_old_status,
      'status', p_new_status,
      'assignee_user_id', v_assignee_user_id
    )
  );

  -- 6. Return the composed bug json.
  return public.bunkai_bug_json(p_bug_id);
end;
$$;

-- 7. bunkai_correct_bug (0129): refuses an archived defect

create or replace function public.bunkai_correct_bug(
  p_bug_id             uuid,
  p_expected_version   integer,
  p_title              text default null,
  p_severity           text default null,
  p_description        text default null,
  p_steps_to_reproduce text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id   uuid;
  v_old_title      text;
  v_old_severity   text;
  v_old_desc       text;
  v_old_steps      text;
  v_version        integer;
  v_archived_at    timestamptz;
  v_new_title      text;
  v_new_severity   text;
  v_new_desc       text;
  v_new_steps      text;
  v_changes        jsonb := '{}'::jsonb;
begin
  -- 1. Resolve the defect. Missing and foreign collapse into one not-found.
  select workspace_id into v_workspace_id
    from public.bugs
    where id = p_bug_id;
  if v_workspace_id is null or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
  end if;

  -- 2. Write-role gate (a Viewer stops here).
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- 3. Input backstops, the filing rules (Zod is the primary guard). Length
  --    is counted in code points, the unit of the table CHECK, so this raises
  --    the friendly 45301 before the CHECK could.
  if p_title is not null then
    v_new_title := btrim(p_title);
    if char_length(v_new_title) < 5 or char_length(v_new_title) > 200 then
      raise exception 'bug_title_invalid' using errcode = '45301';
    end if;
  end if;
  if p_severity is not null and p_severity not in ('P1', 'P2', 'P3', 'P4') then
    raise exception 'bug_severity_invalid' using errcode = '45302';
  end if;

  -- 4. Lock the defect, read its current content, and re-validate the caller
  --    against whatever committed during the wait.
  select title, severity, description, steps_to_reproduce, content_version, archived_at
    into v_old_title, v_old_severity, v_old_desc, v_old_steps, v_version, v_archived_at
    from public.bugs
    where id = p_bug_id
    for update;
  if not found or not public.bunkai_is_workspace_member(v_workspace_id) then
    raise exception 'bug_not_found' using errcode = 'P0002';
  end if;
  if not public.bunkai_can_write_workspace(v_workspace_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_archived_at is not null then
    raise exception 'bug_archived' using errcode = '45321';
  end if;

  -- 5. Staleness: the caller must have loaded the current content.
  if p_expected_version is null or p_expected_version <> v_version then
    raise exception 'bug_content_stale' using errcode = '45314';
  end if;

  -- 6. Normalize, then collect only the fields that really change.
  v_new_title := coalesce(v_new_title, v_old_title);
  v_new_severity := coalesce(p_severity, v_old_severity);
  v_new_desc := case
    when p_description is null then v_old_desc
    else nullif(btrim(p_description), '')
  end;
  v_new_steps := coalesce(p_steps_to_reproduce, v_old_steps);

  if v_new_title is distinct from v_old_title then
    v_changes := v_changes || jsonb_build_object('title', jsonb_build_object('from', v_old_title, 'to', v_new_title));
  end if;
  if v_new_severity is distinct from v_old_severity then
    v_changes := v_changes || jsonb_build_object('severity', jsonb_build_object('from', v_old_severity, 'to', v_new_severity));
  end if;
  if v_new_desc is distinct from v_old_desc then
    v_changes := v_changes || jsonb_build_object('description', jsonb_build_object('from', v_old_desc, 'to', v_new_desc));
  end if;
  if v_new_steps is distinct from v_old_steps then
    v_changes := v_changes || jsonb_build_object('steps_to_reproduce', jsonb_build_object('from', v_old_steps, 'to', v_new_steps));
  end if;

  -- 7. No-op: nothing written, no activity row.
  if v_changes = '{}'::jsonb then
    return jsonb_build_object('bug', public.bunkai_bug_json(p_bug_id), 'changed', false);
  end if;

  -- 8. The write: the four content columns and the version, this row only.
  update public.bugs
    set title = v_new_title,
        severity = v_new_severity,
        description = v_new_desc,
        steps_to_reproduce = v_new_steps,
        content_version = v_version + 1
    where id = p_bug_id;

  -- 9. One audit row per effective correction, however many fields changed.
  --    The full previous and new values live here; the feed projects only
  --    the title and severity pairs (bunkai_list_activity below, P6).
  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, auth.uid(), 'bug', p_bug_id, 'bug.corrected',
    jsonb_build_object('title', v_new_title, 'changes', v_changes)
  );

  return jsonb_build_object('bug', public.bunkai_bug_json(p_bug_id), 'changed', true);
end;
$$;

-- 8. bunkai_bulk_edit_bugs (0146): refuses an archived defect per row

create or replace function public.bunkai_bulk_edit_bugs(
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
  v_role         text;
  v_target       text;
  v_target_rank  int;
  v_row          record;
  v_bug          record;
  v_old_rank     int;
  v_outcome      text;
  v_reason       text;
  v_title        text;
  v_status       text;
  v_severity     text;
  v_version      int;
  v_orig_status   text;
  v_orig_severity text;
  v_orig_version  int;
  v_outcomes     jsonb := '[]'::jsonb;
  v_requested    int := 0;
  v_changed      int := 0;
  v_unchanged    int := 0;
  v_refused      int := 0;
begin
  if auth.uid() is not null and auth.uid() <> p_actor_user_id then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;

  p_dry_run := coalesce(p_dry_run, false);

  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0
     or jsonb_array_length(p_items) > c_ceiling then
    raise exception 'bug_bulk_selection_invalid' using errcode = '45319';
  end if;
  begin
    if exists (
      select 1
        from jsonb_array_elements(p_items) as e(item)
        left join lateral jsonb_to_record(
          case when jsonb_typeof(e.item) = 'object' then e.item else null end
        ) as x(id uuid, version int) on true
        where jsonb_typeof(e.item) <> 'object'
           or x.id is null
           or (x.version is not null and x.version < 1)
    ) then
      raise exception 'bug_bulk_selection_invalid' using errcode = '45319';
    end if;
  exception
    when sqlstate '45319' then raise;
    when others then
      raise exception 'bug_bulk_selection_invalid' using errcode = '45319';
  end;

  if p_change is null or jsonb_typeof(p_change) <> 'object'
     or p_field is null or p_field not in ('status', 'severity')
     or (select count(*) from jsonb_object_keys(p_change)) <> 1
     or not (p_change ? p_field)
     or jsonb_typeof(p_change -> p_field) <> 'string' then
    raise exception 'bug_bulk_change_invalid' using errcode = '45320';
  end if;
  v_target := p_change ->> p_field;
  if p_field = 'status' then
    v_target_rank := case v_target
      when 'open' then 1 when 'in_progress' then 2
      when 'resolved' then 3 when 'closed' then 4 else 0 end;
    if v_target_rank = 0 then
      raise exception 'bug_bulk_change_invalid' using errcode = '45320';
    end if;
  elsif v_target not in ('P1', 'P2', 'P3', 'P4') then
    raise exception 'bug_bulk_change_invalid' using errcode = '45320';
  end if;

  select p.workspace_id, wm.role
    into v_workspace_id, v_role
    from public.projects p
    join public.workspaces w on w.id = p.workspace_id and w.deleted_at is null
    join public.workspace_members wm
      on wm.workspace_id = p.workspace_id
     and wm.user_id = p_actor_user_id
     and wm.status = 'active'
    where p.id = p_project_id;
  if v_workspace_id is null then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  if v_role not in ('member', 'admin', 'owner') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.bunkai_read_only_project_ids(v_workspace_id) as r(id)
     where r.id = p_project_id
  ) then
    raise exception 'project_read_only' using errcode = '45701';
  end if;

  for v_row in
    select distinct on (x.id) x.id, x.version
      from jsonb_to_recordset(p_items) as x(id uuid, version int)
      order by x.id, x.version asc nulls last
  loop
    v_requested := v_requested + 1;
    v_outcome := null;
    v_reason := null;
    v_title := null;
    v_status := null;
    v_severity := null;
    v_version := null;
    v_orig_status := null;
    v_orig_severity := null;
    v_orig_version := null;

    begin
      if p_dry_run then
        select b.id, b.title, b.status, b.severity, b.content_version, b.assignee_user_id, b.archived_at
          into v_bug
          from public.bugs b
          where b.id = v_row.id and b.project_id = p_project_id;
      else
        select b.id, b.title, b.status, b.severity, b.content_version, b.assignee_user_id, b.archived_at
          into v_bug
          from public.bugs b
          where b.id = v_row.id and b.project_id = p_project_id
          for no key update;
      end if;

      if not found then
        v_outcome := 'refused';
        v_reason := 'not_found';
      else
        v_title := v_bug.title;
        v_status := v_bug.status;
        v_severity := v_bug.severity;
        v_version := v_bug.content_version;
        v_orig_status := v_bug.status;
        v_orig_severity := v_bug.severity;
        v_orig_version := v_bug.content_version;

        if not p_dry_run and not exists (
          select 1
            from public.workspace_members wm
            join public.workspaces w on w.id = wm.workspace_id and w.deleted_at is null
            where wm.workspace_id = v_workspace_id
              and wm.user_id = p_actor_user_id
              and wm.status = 'active'
              and wm.role in ('member', 'admin', 'owner')
        ) then
          raise exception 'forbidden' using errcode = '42501';
        end if;

        if v_bug.archived_at is not null then
          v_outcome := 'refused';
          v_reason := 'bug_archived';
        elsif p_field = 'status' then
          v_old_rank := case v_bug.status
            when 'open' then 1 when 'in_progress' then 2
            when 'resolved' then 3 when 'closed' then 4 else 0 end;
          if v_target_rank = v_old_rank then
            v_outcome := 'unchanged';
          elsif v_target_rank > v_old_rank + 1 then
            v_outcome := 'refused';
            v_reason := 'status_transition_skipped';
          elsif v_target_rank < v_old_rank then
            v_outcome := 'refused';
            v_reason := 'status_transition_backward';
          else
            if not p_dry_run then
              update public.bugs
                set status = v_target
                where id = v_bug.id;

              if exists (
                select 1 from public.bunkai_test_failpoints f
                 where f.name in ('bug_bulk_edit.before_event', 'bug_bulk_edit.before_event:' || v_bug.id::text)
                   and f.workspace_id = v_workspace_id
              ) then
                raise exception 'bug_failpoint' using errcode = 'P0001';
              end if;

              insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
              values (
                v_workspace_id, p_actor_user_id, 'bug', v_bug.id, 'bug.status_changed',
                jsonb_build_object(
                  'previous_status', v_bug.status,
                  'status', v_target,
                  'assignee_user_id', v_bug.assignee_user_id,
                  'bulk', true
                )
              );
            end if;
            v_outcome := 'changed';
            v_status := v_target;
          end if;
        else
          if v_bug.severity = v_target then
            v_outcome := 'unchanged';
          elsif v_row.version is not null and v_row.version <> v_bug.content_version then
            v_outcome := 'refused';
            v_reason := 'stale_version';
          else
            if not p_dry_run then
              update public.bugs
                set severity = v_target,
                    content_version = v_bug.content_version + 1
                where id = v_bug.id;

              if exists (
                select 1 from public.bunkai_test_failpoints f
                 where f.name in ('bug_bulk_edit.before_event', 'bug_bulk_edit.before_event:' || v_bug.id::text)
                   and f.workspace_id = v_workspace_id
              ) then
                raise exception 'bug_failpoint' using errcode = 'P0001';
              end if;

              insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
              values (
                v_workspace_id, p_actor_user_id, 'bug', v_bug.id, 'bug.corrected',
                jsonb_build_object(
                  'title', v_bug.title,
                  'changes', jsonb_build_object(
                    'severity', jsonb_build_object('from', v_bug.severity, 'to', v_target)
                  ),
                  'bulk', true
                )
              );
            end if;
            v_outcome := 'changed';
            v_severity := v_target;
            v_version := v_bug.content_version + 1;
          end if;
        end if;

        if not p_dry_run and v_outcome = 'changed' and exists (
          select 1 from public.bunkai_test_failpoints f
           where f.name = 'bug_bulk_edit.forbidden:' || v_bug.id::text
             and f.workspace_id = v_workspace_id
        ) then
          raise exception 'forbidden' using errcode = '42501';
        end if;
      end if;
    exception
      when sqlstate '42501' or sqlstate '45701' then
        raise;
      when others then
        v_outcome := 'refused';
        v_reason := 'write_failed';
        v_status := v_orig_status;
        v_severity := v_orig_severity;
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
      'bug_id', v_row.id,
      'title', v_title,
      'outcome', v_outcome,
      'reason', v_reason,
      'status', v_status,
      'severity', v_severity,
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

-- 9. bunkai_bug_json (0131): carries the archive state

create or replace function public.bunkai_bug_json(p_bug_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id,
    'workspace_id', b.workspace_id,
    'project_id', b.project_id,
    'module_id', b.module_id,
    'module', (
      select jsonb_build_object(
        'id', m.id,
        'name', m.name,
        'path', m.path,
        'archived_at', m.archived_at
      )
        from public.modules m
        where m.id = b.module_id
    ),
    'run_id', b.run_id,
    'run_step_id', b.run_step_id,
    'atc_id', b.atc_id,
    'title', b.title,
    'severity', b.severity,
    'status', b.status,
    'description', b.description,
    'steps_to_reproduce', b.steps_to_reproduce,
    'evidence_urls', to_jsonb(b.evidence_urls),
    'evidence_attachments', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id', a.id,
                 'position', a.position,
                 'filename', a.original_filename,
                 'content_type', a.content_type,
                 'byte_size', a.byte_size
               ) order by a.position)
        from public.bug_evidence_attachments a
        where a.bug_id = b.id
          and a.status = 'committed'
    ), '[]'::jsonb),
    'assignee_user_id', b.assignee_user_id,
    'content_version', b.content_version,
    'created_by', b.created_by,
    'created_at', b.created_at,
    'updated_at', b.updated_at,
    'archived_at', b.archived_at,
    'archived_by', b.archived_by,
    'origin', case
      when b.run_id is null and b.atc_id is null then null
      else jsonb_build_object(
        'run_id', b.run_id,
        'run_step_position', (
          select rs.position
            from public.run_steps rs
            where rs.id = b.run_step_id
        ),
        'atc_id', b.atc_id,
        'atc_title', (
          select a.title
            from public.atcs a
            where a.id = b.atc_id
        ),
        'atc_layer', (
          select a.layer
            from public.atcs a
            where a.id = b.atc_id
        )
      )
    end
  )
  from public.bugs b
  where b.id = p_bug_id;
$$;

-- 10. bunkai_list_bugs (0146): the new parameter has a default, so callers that omit it keep working

drop function if exists public.bunkai_list_bugs(uuid, uuid, text[], text[], int, text, timestamptz, uuid);

create or replace function public.bunkai_list_bugs(
  p_project_id        uuid,
  p_module_id         uuid default null,
  p_statuses          text[] default null,
  p_severities        text[] default null,
  p_limit             int default 30,
  p_cursor_severity   text default null,
  p_cursor_created_at timestamptz default null,
  p_cursor_id         uuid default null,
  p_include_archived  boolean default false
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_limit        int;
  v_module_path  text;
  v_cursor_parts int;
  v_items        jsonb;
  v_fetched      int;
  v_aggregates   jsonb;
  v_next_cursor  jsonb;
  v_last         jsonb;
begin
  -- 1. Page size: clamp into 1..50, never unbounded (mirrors bunkai_list_activity;
  --    Decision 4's wire contract, honored here at the decoded-params layer).
  v_limit := least(greatest(coalesce(p_limit, 30), 1), 50);

  -- 2. Cursor backstop: the keyset position is a TRIPLE. Zero supplied = first
  --    page; anything other than exactly zero or exactly three is not a
  --    position — raise rather than silently degrade to the first page
  --    (mirrors 0045's activity_cursor_invalid, 45214).
  v_cursor_parts := (case when p_cursor_severity is not null then 1 else 0 end)
    + (case when p_cursor_created_at is not null then 1 else 0 end)
    + (case when p_cursor_id is not null then 1 else 0 end);
  if v_cursor_parts not in (0, 3) then
    raise exception 'bugs_list_cursor_invalid' using errcode = '45308';
  end if;

  -- 3. Resolve the module subtree filter (when provided) to a path prefix,
  --    scoped to THIS project — a p_module_id belonging to another project
  --    (or that does not exist) leaves v_module_path null, which the
  --    predicate below turns into zero rows rather than a disclosed error.
  --    Not filtered on archived_at here on purpose — an archived ANCESTOR
  --    must not prune its still-active descendants out of the subtree; the
  --    per-row archived exclusion below (Decision 12) is scoped to each
  --    bug's OWN module only.
  if p_module_id is not null then
    select m.path into v_module_path
      from public.modules m
      where m.id = p_module_id and m.project_id = p_project_id;
  end if;

  -- 4-6. Full filtered set (no limit, no cursor) -> one keyset page (limit+1
  --      probe) -> aggregates computed over the FULL filtered set, all in one
  --      query so the aggregates and the page can never drift apart.
  with filtered as (
    select b.id, b.workspace_id, b.project_id, b.module_id, b.run_id,
           b.run_step_id, b.atc_id, b.title, b.severity, b.status,
           b.description, b.steps_to_reproduce, b.evidence_urls,
           b.assignee_user_id, b.content_version, b.created_by, b.created_at, b.updated_at,
           b.archived_at, b.archived_by,
           m.id as module_row_id, m.name as module_name, m.path as module_path
      from public.bugs b
      join public.modules m on m.id = b.module_id
      where b.project_id = p_project_id
        and m.archived_at is null
        and (coalesce(p_include_archived, false) or b.archived_at is null)
        and (
          p_module_id is null
          or (
            v_module_path is not null
            and (m.path = v_module_path or m.path like v_module_path || '/%')
          )
        )
        and (p_statuses is null or b.status = any(p_statuses))
        and (p_severities is null or b.severity = any(p_severities))
  ),
  page as (
    select *
      from filtered
      where (
        v_cursor_parts = 0
        or severity > p_cursor_severity
        or (severity = p_cursor_severity and created_at < p_cursor_created_at)
        or (severity = p_cursor_severity and created_at = p_cursor_created_at and id < p_cursor_id)
      )
      order by severity asc, created_at desc, id desc
      limit v_limit + 1
  ),
  kept as (
    select * from page order by severity asc, created_at desc, id desc limit v_limit
  )
  select
    coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id', k.id,
                 'workspace_id', k.workspace_id,
                 'project_id', k.project_id,
                 'module_id', k.module_id,
                 'module', jsonb_build_object('id', k.module_row_id, 'name', k.module_name, 'path', k.module_path),
                 'run_id', k.run_id,
                 'run_step_id', k.run_step_id,
                 'atc_id', k.atc_id,
                 'title', k.title,
                 'severity', k.severity,
                 'status', k.status,
                 'description', k.description,
                 'steps_to_reproduce', k.steps_to_reproduce,
                 'evidence_urls', to_jsonb(k.evidence_urls),
                 'assignee_user_id', k.assignee_user_id,
                 'content_version', k.content_version,
                 'created_by', k.created_by,
                 'created_at', k.created_at,
                 'updated_at', k.updated_at,
                 'archived_at', k.archived_at,
                 'archived_by', k.archived_by
               ) order by k.severity asc, k.created_at desc, k.id desc)
        from kept k), '[]'::jsonb),
    (select count(*) from page),
    (select jsonb_build_object(
       'by_severity', jsonb_build_object(
         'P1', count(*) filter (where severity = 'P1'),
         'P2', count(*) filter (where severity = 'P2'),
         'P3', count(*) filter (where severity = 'P3'),
         'P4', count(*) filter (where severity = 'P4')
       ),
       'by_status', jsonb_build_object(
         'open', count(*) filter (where status = 'open'),
         'in_progress', count(*) filter (where status = 'in_progress'),
         'resolved', count(*) filter (where status = 'resolved'),
         'closed', count(*) filter (where status = 'closed')
       )
     ) from filtered)
    into v_items, v_fetched, v_aggregates;

  -- 7. next_cursor: NULL when the probe row was absent (no further page).
  --    Otherwise the (severity, created_at, id) of the LAST row actually
  --    returned (mirrors 0045's own probe-based next_cursor shape).
  if v_fetched > v_limit and jsonb_array_length(v_items) > 0 then
    v_last := v_items -> (jsonb_array_length(v_items) - 1);
    v_next_cursor := jsonb_build_object(
      'severity', v_last -> 'severity',
      'created_at', v_last -> 'created_at',
      'id', v_last -> 'id'
    );
  else
    v_next_cursor := null;
  end if;

  return jsonb_build_object('data', v_items, 'aggregates', v_aggregates, 'next_cursor', v_next_cursor);
end;
$$;

revoke execute on function public.bunkai_list_bugs(uuid, uuid, text[], text[], int, text, timestamptz, uuid, boolean) from public, anon;
grant execute on function public.bunkai_list_bugs(uuid, uuid, text[], text[], int, text, timestamptz, uuid, boolean) to authenticated, service_role;

-- 11. bunkai_list_project_bugs (0054): same rule

drop function if exists public.bunkai_list_project_bugs(uuid, uuid);

create or replace function public.bunkai_list_project_bugs(
  p_actor_user_id    uuid,
  p_project_id       uuid,
  p_include_archived boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid;
begin
  -- 0. Actor bind. NULL auth.uid() = service-role / admin client, for which
  --    the parameter IS the identity; a present-but-different uid is a spoof
  --    and collapses into the missing-Project answer (non-disclosure).
  if auth.uid() is not null and auth.uid() <> p_actor_user_id then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;

  -- 1. Resolve the Project, then re-check READ membership (any active role).
  select workspace_id into v_workspace_id
    from public.projects
    where id = p_project_id;
  if v_workspace_id is null then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  perform public.bunkai_assert_actor_can_read_workspace(p_actor_user_id, v_workspace_id);

  return jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id', b.id,
                 'workspace_id', b.workspace_id,
                 'project_id', b.project_id,
                 'module_id', b.module_id,
                 'module', jsonb_build_object('id', m.id, 'name', m.name, 'path', m.path),
                 'run_id', b.run_id,
                 'run_step_id', b.run_step_id,
                 'atc_id', b.atc_id,
                 'title', b.title,
                 'severity', b.severity,
                 'status', b.status,
                 'description', b.description,
                 'steps_to_reproduce', b.steps_to_reproduce,
                 'evidence_urls', to_jsonb(b.evidence_urls),
                 'assignee_user_id', b.assignee_user_id,
                 'created_by', b.created_by,
                 'created_at', b.created_at,
                 'updated_at', b.updated_at,
                 'archived_at', b.archived_at,
                 'archived_by', b.archived_by
               ) order by b.created_at desc, b.id desc)
        from (
          select *
            from public.bugs
            where project_id = p_project_id
              and (coalesce(p_include_archived, false) or archived_at is null)
            order by created_at desc, id desc
            limit 200
        ) b
        join public.modules m on m.id = b.module_id
      ), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.bunkai_list_project_bugs(uuid, uuid, boolean) from public, anon;
grant execute on function public.bunkai_list_project_bugs(uuid, uuid, boolean) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_list_project_bugs(uuid, uuid, boolean) from qa_inspector_ro;
  end if;
end;
$$;

-- 12. bunkai_list_workspace_bugs (0132): the Archived view lists defects of archived modules too, so each one can be found and restored

drop function if exists public.bunkai_list_workspace_bugs(uuid, uuid, text[], text[], int, text, timestamptz, uuid);

create or replace function public.bunkai_list_workspace_bugs(
  p_workspace_id      uuid,
  p_project_id        uuid default null,
  p_statuses          text[] default null,
  p_severities        text[] default null,
  p_limit             int default 50,
  p_cursor_severity   text default null,
  p_cursor_created_at timestamptz default null,
  p_cursor_id         uuid default null,
  p_archived_only     boolean default false
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_limit        int;
  v_cursor_parts int;
  v_items        jsonb;
  v_fetched      int;
  v_aggregates   jsonb;
  v_next_cursor  jsonb;
  v_last         jsonb;
begin
  -- Page size: clamp into 1..50, never unbounded. The API refuses an
  -- out-of-range limit before it gets here; the clamp is for direct callers.
  v_limit := least(greatest(coalesce(p_limit, 50), 1), 50);

  -- The keyset position is a TRIPLE: zero parts = first page, anything other
  -- than zero or three is not a position (same guard and code as 0051).
  v_cursor_parts := (case when p_cursor_severity is not null then 1 else 0 end)
    + (case when p_cursor_created_at is not null then 1 else 0 end)
    + (case when p_cursor_id is not null then 1 else 0 end);
  if v_cursor_parts not in (0, 3) then
    raise exception 'bugs_list_cursor_invalid' using errcode = '45308';
  end if;

  -- Full filtered set -> one keyset page (limit + 1 probe) -> aggregates over
  -- the FULL filtered set, in one statement so the two cannot drift apart.
  with filtered as (
    select b.id, b.workspace_id, b.project_id, b.module_id, b.run_id,
           b.title, b.severity, b.status, b.assignee_user_id, b.created_at,
           b.archived_at, b.archived_by,
           m.name as module_name, m.path as module_path
      from public.bugs b
      join public.modules m on m.id = b.module_id
      where b.workspace_id = p_workspace_id
        and (
          (coalesce(p_archived_only, false) and b.archived_at is not null)
          or (not coalesce(p_archived_only, false) and b.archived_at is null and m.archived_at is null)
        )
        and (p_project_id is null or b.project_id = p_project_id)
        and (p_statuses is null or b.status = any(p_statuses))
        and (p_severities is null or b.severity = any(p_severities))
  ),
  page as (
    select *
      from filtered
      where (
        v_cursor_parts = 0
        or severity > p_cursor_severity
        or (severity = p_cursor_severity and created_at < p_cursor_created_at)
        or (severity = p_cursor_severity and created_at = p_cursor_created_at and id < p_cursor_id)
      )
      order by severity asc, created_at desc, id desc
      limit v_limit + 1
  ),
  kept as (
    select * from page order by severity asc, created_at desc, id desc limit v_limit
  )
  select
    coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id', k.id,
                 'workspace_id', k.workspace_id,
                 'project_id', k.project_id,
                 'project_slug', p.slug,
                 'project_name', p.name,
                 'module', jsonb_build_object('id', k.module_id, 'name', k.module_name, 'path', k.module_path),
                 'run_id', k.run_id,
                 'title', k.title,
                 'severity', k.severity,
                 'status', k.status,
                 'assignee_user_id', k.assignee_user_id,
                 'created_at', k.created_at,
                 'archived_at', k.archived_at,
                 'archived_by', k.archived_by
               ) order by k.severity asc, k.created_at desc, k.id desc)
        from kept k
        left join public.projects p on p.id = k.project_id
    ), '[]'::jsonb),
    (select count(*) from page),
    (select jsonb_build_object(
       'by_severity', jsonb_build_object(
         'P1', count(*) filter (where severity = 'P1'),
         'P2', count(*) filter (where severity = 'P2'),
         'P3', count(*) filter (where severity = 'P3'),
         'P4', count(*) filter (where severity = 'P4')
       ),
       'by_status', jsonb_build_object(
         'open', count(*) filter (where status = 'open'),
         'in_progress', count(*) filter (where status = 'in_progress'),
         'resolved', count(*) filter (where status = 'resolved'),
         'closed', count(*) filter (where status = 'closed')
       )
     ) from filtered)
    into v_items, v_fetched, v_aggregates;

  -- next_cursor: NULL when the probe row was absent (no further page).
  -- Otherwise the (severity, created_at, id) of the LAST row actually returned.
  if v_fetched > v_limit and jsonb_array_length(v_items) > 0 then
    v_last := v_items -> (jsonb_array_length(v_items) - 1);
    v_next_cursor := jsonb_build_object(
      'severity', v_last -> 'severity',
      'created_at', v_last -> 'created_at',
      'id', v_last -> 'id'
    );
  else
    v_next_cursor := null;
  end if;

  return jsonb_build_object('data', v_items, 'aggregates', v_aggregates, 'next_cursor', v_next_cursor);
end;
$$;

revoke execute on function public.bunkai_list_workspace_bugs(uuid, uuid, text[], text[], int, text, timestamptz, uuid, boolean) from public, anon;
grant execute on function public.bunkai_list_workspace_bugs(uuid, uuid, text[], text[], int, text, timestamptz, uuid, boolean) to authenticated, service_role;

-- 13. bunkai_report_project_defect_heatmap (0052): counts active defects only

create or replace function public.bunkai_report_project_defect_heatmap(
  p_actor_user_id uuid,
  p_project_id    uuid,
  p_window        text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id        uuid;
  v_window_days         int;
  v_window_start        timestamptz;
  v_current_week_start  timestamptz;
  v_previous_week_start timestamptz;
  v_result              jsonb;
begin
  -- 0. Actor bind (ADR-0012). NULL auth.uid() = service-role / admin client,
  --    for which the parameter IS the identity; a present-but-different uid
  --    is a spoof and collapses into the missing-Project answer
  --    (non-disclosure) — mirrors 0049's step 0 verbatim.
  if auth.uid() is not null and auth.uid() <> p_actor_user_id then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;

  -- 1. Resolve the Project, then re-check READ membership. Both failures
  --    raise the identical P0002 (non-disclosure) — mirrors
  --    bunkai_report_project_coverage/_recovery_cycles exactly. AC-11's
  --    literal "403" is deliberately not implemented (see header).
  select workspace_id into v_workspace_id
    from public.projects
    where id = p_project_id;
  if v_workspace_id is null then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  perform public.bunkai_assert_actor_can_read_workspace(p_actor_user_id, v_workspace_id);

  -- 2. Validate the window (RPC backstop; the API route's own validation is
  --    the primary guard, same "RPC backstop" convention as
  --    bug_severity_invalid/0046).
  v_window_days := case p_window
    when '7d' then 7
    when '30d' then 30
    when '90d' then 90
    else null
  end;
  if v_window_days is null then
    raise exception 'defect_heatmap_invalid_window' using errcode = '45308';
  end if;

  v_window_start := now() - (v_window_days || ' days')::interval;
  v_current_week_start := now() - interval '7 days';
  v_previous_week_start := now() - interval '14 days';

  with active_modules as (
    -- One cell per ACTIVE module (archived modules excluded from the
    -- heatmap by default — same active-module default as bunkai_list_bugs's
    -- module filter, 0051_bugs_list.sql).
    select m.id, m.name, m.path
      from public.modules m
      where m.project_id = p_project_id
        and m.archived_at is null
  ),
  subtree_bugs as (
    -- Every bug whose OWN module is `am` or a descendant of `am` (path-prefix
    -- match — same LIKE-prefix technique as bunkai_list_bugs's module filter,
    -- 0051_bugs_list.sql). `bm.project_id = p_project_id` re-asserted
    -- explicitly even though a bug's module is same-project by construction
    -- (bunkai_create_bug's own cross-project guard, 0046_bugs.sql) — never
    -- trust a denormalized column alone for a scope boundary (mirrors 0049's
    -- run_story_verdict CTE reasoning verbatim). Descendant bugs count even
    -- when the descendant module is itself archived (see header) — no
    -- archived_at filter on `bm`.
    select am.id as module_id, b.id as bug_id, b.created_at
      from active_modules am
      join public.modules bm
        on bm.project_id = p_project_id
        and (bm.path = am.path or bm.path like am.path || '/%')
      join public.bugs b
        on b.module_id = bm.id
        and b.project_id = p_project_id
        and b.archived_at is null
  ),
  counts as (
    select
      module_id,
      count(*) filter (where created_at >= v_window_start) as defect_count,
      count(*) filter (where created_at >= v_current_week_start) as current_week_count,
      count(*) filter (
        where created_at >= v_previous_week_start and created_at < v_current_week_start
      ) as previous_week_count
      from subtree_bugs
      group by module_id
  )
  select jsonb_build_object(
    'window', p_window,
    'generated_at', now(),
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'module_id', am.id,
          'module_name', am.name,
          'module_path', am.path,
          'defect_count', coalesce(c.defect_count, 0),
          'current_week_count', coalesce(c.current_week_count, 0),
          'previous_week_count', coalesce(c.previous_week_count, 0)
        )
        order by am.path, am.id
      )
      from active_modules am
      left join counts c on c.module_id = am.id
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

-- 14. bunkai_search_workspace (0134): hides archived defects

create or replace function public.bunkai_search_workspace(
  p_query         text,
  p_workspace_id  uuid,
  p_limit         int default 5
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_query  tsquery;
  v_limit  int;
begin
  -- Defensive clamp — the route validates 2..20 via zod, but the RPC is a
  -- public contract: stay self-consistent if called directly. The PER-GROUP
  -- ceiling is 5 regardless of what the caller asks for (comment 12407
  -- correction (c) — no independent total cap, but the per-group cap is not
  -- caller-adjustable upward).
  v_limit := least(greatest(coalesce(p_limit, 5), 1), 5);

  if p_query is null or btrim(p_query) = '' then
    return '[]'::jsonb;
  end if;

  if array_length(regexp_split_to_array(btrim(p_query), '\s+'), 1) = 1 then
    v_query := to_tsquery('english', regexp_replace(btrim(p_query), '[:&|!()<>*]', '', 'g') || ':*');
  else
    v_query := plainto_tsquery('english', p_query);
  end if;

  if v_query is null then
    return '[]'::jsonb;
  end if;

  -- group_order pins the canonical, fixed rendering order (ATCs, Tests,
  -- Projects, Modules, Bugs, Runs — comment 12407 correction (c)). UNION ALL
  -- does not itself guarantee the outer aggregate preserves branch order, so
  -- jsonb_agg below orders explicitly by this column rather than relying on
  -- incidental ordering.
  return coalesce(
    (
      select jsonb_agg(row_json order by group_order)
      from (
        -- ---------------------------------------------------------------
        -- ATCs
        -- ---------------------------------------------------------------
        (
          select 1 as group_order, jsonb_build_object(
            'entity_type', 'atc',
            'id', a.id,
            'name', a.title,
            'project_id', a.project_id,
            'project_slug', p.slug,
            'project_name', p.name
          ) as row_json
          from public.atcs a
          join public.projects p on p.id = a.project_id
          where a.archived_at is null
            and a.tsv @@ v_query
            and p.workspace_id = p_workspace_id
          order by
            ts_rank(a.tsv, v_query) * exp(-greatest(0, extract(epoch from (now() - a.updated_at))) / 604800.0) desc,
            a.updated_at desc,
            a.title asc,
            a.id asc
          limit v_limit
        )
        union all
        -- ---------------------------------------------------------------
        -- Tests (workspace-scoped; representative project = first chained ATC)
        -- ---------------------------------------------------------------
        (
          select 2 as group_order, jsonb_build_object(
            'entity_type', 'test',
            'id', t.id,
            'name', t.title,
            'project_id', p.id,
            'project_slug', p.slug,
            'project_name', p.name
          ) as row_json
          from public.tests t
          join public.test_steps ts on ts.test_id = t.id and ts.position = 1
          join public.atcs a on a.id = ts.atc_id
          join public.projects p on p.id = a.project_id
          where to_tsvector('english', t.title) @@ v_query
            and t.workspace_id = p_workspace_id
            -- BK-596: search and the palette offer a Test; an archived one is hidden.
            and t.archived_at is null
          order by
            ts_rank(to_tsvector('english', t.title), v_query) * exp(-greatest(0, extract(epoch from (now() - t.updated_at))) / 604800.0) desc,
            t.updated_at desc,
            t.title asc,
            t.id asc
          limit v_limit
        )
        union all
        -- ---------------------------------------------------------------
        -- Projects
        -- ---------------------------------------------------------------
        (
          select 3 as group_order, jsonb_build_object(
            'entity_type', 'project',
            'id', p.id,
            'name', p.name,
            'project_id', p.id,
            'project_slug', p.slug,
            'project_name', p.name
          ) as row_json
          from public.projects p
          where to_tsvector('english', p.name) @@ v_query
            and p.workspace_id = p_workspace_id
          order by
            ts_rank(to_tsvector('english', p.name), v_query) desc,
            p.created_at desc,
            p.name asc,
            p.id asc
          limit v_limit
        )
        union all
        -- ---------------------------------------------------------------
        -- Modules
        -- ---------------------------------------------------------------
        (
          select 4 as group_order, jsonb_build_object(
            'entity_type', 'module',
            'id', m.id,
            'name', m.name,
            'project_id', p.id,
            'project_slug', p.slug,
            'project_name', p.name
          ) as row_json
          from public.modules m
          join public.projects p on p.id = m.project_id
          where m.archived_at is null
            and to_tsvector('english', m.name) @@ v_query
            and p.workspace_id = p_workspace_id
          order by
            ts_rank(to_tsvector('english', m.name), v_query) desc,
            m.created_at desc,
            m.name asc,
            m.id asc
          limit v_limit
        )
        union all
        -- ---------------------------------------------------------------
        -- Bugs
        -- ---------------------------------------------------------------
        (
          select 5 as group_order, jsonb_build_object(
            'entity_type', 'bug',
            'id', b.id,
            'name', b.title,
            'project_id', p.id,
            'project_slug', p.slug,
            'project_name', p.name
          ) as row_json
          from public.bugs b
          join public.projects p on p.id = b.project_id
          where to_tsvector('english', b.title) @@ v_query
            and b.workspace_id = p_workspace_id
            and b.archived_at is null
          order by
            ts_rank(to_tsvector('english', b.title), v_query) * exp(-greatest(0, extract(epoch from (now() - b.updated_at))) / 604800.0) desc,
            b.updated_at desc,
            b.title asc,
            b.id asc
          limit v_limit
        )
        union all
        -- ---------------------------------------------------------------
        -- Runs
        -- ---------------------------------------------------------------
        (
          select 6 as group_order, jsonb_build_object(
            'entity_type', 'run',
            'id', r.id,
            'name', r.test_title,
            'project_id', p.id,
            'project_slug', p.slug,
            'project_name', p.name
          ) as row_json
          from public.runs r
          join public.projects p on p.id = r.project_id
          where to_tsvector('english', r.test_title) @@ v_query
            and r.workspace_id = p_workspace_id
          order by
            ts_rank(to_tsvector('english', r.test_title), v_query) * exp(-greatest(0, extract(epoch from (now() - r.updated_at))) / 604800.0) desc,
            r.updated_at desc,
            r.test_title asc,
            r.id asc
          limit v_limit
        )
      ) grouped
    ),
    '[]'::jsonb
  );
end;
$$;

-- 15. bunkai_report_story_traceability (0162): an archived defect is not evidence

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
       and b.archived_at is null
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

-- 16. bunkai_upsert_project_tracker_settings (0091): never counts or queues an archived defect

create or replace function public.bunkai_upsert_project_tracker_settings(
  p_actor_user_id           uuid,
  p_project_id              uuid,
  p_destination_project_key text,
  p_issue_type_name         text,
  p_enabled                 boolean,
  p_confirm_queue_count     int default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id  uuid;
  v_role          text;
  v_key           text;
  v_type          text;
  v_old           public.project_tracker_settings%rowtype;
  v_had_row       boolean;
  v_changed       boolean;
  v_trigger       boolean;
  v_queue_count   int := 0;
  v_requeued      int := 0;
  v_row           public.project_tracker_settings%rowtype;
begin
  -- 0. Actor bind. A NULL auth.uid() is the service-role / admin client (the
  --    only legitimate caller), for which the parameter IS the identity. A
  --    present but different uid is a spoof attempt: same error as "not found".
  if auth.uid() is not null and auth.uid() <> p_actor_user_id then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;

  -- 1. Resolve the workspace of the Project (live workspaces only) and the
  --    actor's ACTIVE role in it. Missing Project, foreign Project, deleted
  --    workspace and non-member are indistinguishable.
  select p.workspace_id, wm.role
    into v_workspace_id, v_role
    from public.projects p
    join public.workspaces w
      on w.id = p.workspace_id
     and w.deleted_at is null
    join public.workspace_members wm
      on wm.workspace_id = p.workspace_id
     and wm.user_id = p_actor_user_id
     and wm.status = 'active'
   where p.id = p_project_id;

  if v_workspace_id is null then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  if v_role not in ('owner', 'admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- 1b. Serialise every save of this Project (see the header). Taken only after
  --     authorization so an unauthorised caller can never hold or probe the lock.
  --     Released automatically at commit or rollback.
  perform pg_advisory_xact_lock(hashtextextended('bunkai_project_tracker_settings:' || p_project_id::text, 0));

  -- 2. Normalise and validate. translate() upper-cases ASCII letters only, so a
  --    German sharp s never becomes SS (T4). The table CHECK repeats the rule.
  v_key := translate(
    btrim(coalesce(p_destination_project_key, ''), E' \t\r\n'),
    'abcdefghijklmnopqrstuvwxyz',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  );
  if v_key = '' then
    raise exception 'destination_required' using errcode = '45411';
  end if;
  if v_key !~ '^[A-Z][A-Z0-9_]{1,9}$' then
    raise exception 'invalid_destination_key' using errcode = '45410';
  end if;

  v_type := btrim(coalesce(p_issue_type_name, ''), E' \t\r\n');
  if char_length(v_type) < 1 or char_length(v_type) > 60 then
    raise exception 'invalid_issue_type' using errcode = '45412';
  end if;

  if p_enabled is null then
    raise exception 'invalid_enabled' using errcode = '22023';
  end if;

  -- 3. Existing row (locked) and change detection.
  select * into v_old
    from public.project_tracker_settings s
   where s.project_id = p_project_id
     for update;
  v_had_row := found;

  v_changed := not v_had_row
            or v_old.destination_project_key is distinct from v_key
            or v_old.issue_type_name is distinct from v_type
            or v_old.enabled is distinct from p_enabled;

  -- Re-queue only when the sync is ON after the save AND it just came on, or
  -- the key / issue type changed (PO Q5). Switching off and a no-change save
  -- never queue.
  v_trigger := p_enabled
           and (not v_had_row
                or not v_old.enabled
                or v_old.destination_project_key is distinct from v_key
                or v_old.issue_type_name is distinct from v_type);

  -- 4. Count what would be queued and demand the caller's confirmation of N.
  if v_trigger then
    select count(*)::int
      into v_queue_count
      from public.bugs b
     where b.project_id = p_project_id
       and b.workspace_id = v_workspace_id
       and b.external_issue_key is null
       and b.archived_at is null
       and (b.sync_state = 'failed'
            or (b.sync_state = 'not_applicable' and b.status in ('open', 'in_progress')));

    if v_queue_count > 0 and p_confirm_queue_count is distinct from v_queue_count then
      raise exception 'queue_confirmation_required: % defect(s) would be queued', v_queue_count
        using errcode = '45413';
    end if;
  end if;

  -- 5. Upsert. Last write wins; two first saves never error (T6). A save that
  --    changes nothing writes nothing (AC-5.5).
  if v_changed then
    insert into public.project_tracker_settings
      (project_id, destination_project_key, issue_type_name, enabled)
    values
      (p_project_id, v_key, v_type, p_enabled)
    on conflict (project_id) do update
      set destination_project_key = excluded.destination_project_key,
          issue_type_name         = excluded.issue_type_name,
          enabled                 = excluded.enabled,
          updated_at              = now()
    returning * into v_row;
  else
    v_row := v_old;
  end if;

  -- 6. Queue. Every updated row is scoped by project AND workspace; the row
  --    count must equal the confirmed N or the whole call rolls back.
  if v_trigger and v_queue_count > 0 then
    update public.bugs b
       set sync_state           = 'pending',
           sync_next_attempt_at = now(),
           sync_last_error      = null,
           sync_attempts        = 0
     where b.project_id = p_project_id
       and b.workspace_id = v_workspace_id
       and b.external_issue_key is null
       and b.archived_at is null
       and (b.sync_state = 'failed'
            or (b.sync_state = 'not_applicable' and b.status in ('open', 'in_progress')));
    get diagnostics v_requeued = row_count;

    if v_requeued <> v_queue_count then
      raise exception 'queue_count_mismatch: expected %, queued %', v_queue_count, v_requeued
        using errcode = '45414';
    end if;
  end if;

  -- 7. Audit (T8): every save that changes something.
  if v_changed then
    insert into public.activity_log
      (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
    values
      (v_workspace_id, p_actor_user_id, 'project_tracker_settings', p_project_id,
       'tracker_settings.updated',
       jsonb_build_object(
         'old', case
                  when v_had_row then jsonb_build_object(
                    'destination_project_key', v_old.destination_project_key,
                    'issue_type_name', v_old.issue_type_name,
                    'enabled', v_old.enabled)
                  else null
                end,
         'new', jsonb_build_object(
                  'destination_project_key', v_row.destination_project_key,
                  'issue_type_name', v_row.issue_type_name,
                  'enabled', v_row.enabled),
         'requeued', v_requeued));
  end if;

  -- 8. Return the stored row plus how many Bugs this save queued.
  return jsonb_build_object(
    'project_id', v_row.project_id,
    'destination_project_key', v_row.destination_project_key,
    'issue_type_name', v_row.issue_type_name,
    'enabled', v_row.enabled,
    'updated_at', v_row.updated_at,
    'requeued', v_requeued
  );
end;
$$;

-- 17. bunkai_notification_digest_candidates (0107): the email digest skips archived defects

create or replace function public.bunkai_notification_digest_candidates()
returns table (
  recipient_user_id uuid,
  recipient_email    text,
  workspace_id       uuid,
  project_id         uuid,
  project_name       text,
  project_slug       text,
  notification_id    uuid,
  event_type         text,
  entity_type        text,
  entity_id          uuid,
  payload            jsonb,
  created_at         timestamptz
)
language sql
security definer
stable
set search_path = ''
as $$
  select
    n.recipient_user_id,
    u.email,
    n.workspace_id,
    p.id,
    p.name,
    p.slug,
    n.id,
    n.event_type,
    n.entity_type,
    n.entity_id,
    n.payload,
    n.created_at
  from public.notifications n
  join public.workspace_members wm
    on wm.workspace_id = n.workspace_id
   and wm.user_id = n.recipient_user_id
   and wm.status = 'active'
  -- BK-991: no digest for a soft-deleted workspace (AC-07: notifications
  -- stop at the same instant as read access).
  join public.workspaces w
    on w.id = n.workspace_id
   and w.deleted_at is null
  join auth.users u
    on u.id = n.recipient_user_id
   and u.email is not null
  left join public.runs r
    on n.entity_type = 'run' and r.id = n.entity_id
  left join public.bugs b
    on n.entity_type = 'bug' and b.id = n.entity_id
  join public.projects p
    on p.id = coalesce(r.project_id, b.project_id)
  where n.read_at is null
    and b.archived_at is null
    and n.created_at >= now() - interval '90 days'
    -- BK-1217: an email-only row is digested once.
    and (not n.in_app_suppressed or n.emailed_at is null)
    and n.event_type in (
      'run.finished', 'run.aborted',
      'bug.assigned', 'bug.reassigned', 'bug.status_changed'
    )
    and not exists (
      select 1
        from public.notification_preferences np
        where np.user_id = n.recipient_user_id
          and np.channel = 'email'
          and np.enabled = false
          and np.event_type = case
                when n.event_type like 'run.%' then 'run_lifecycle'
                when n.event_type like 'bug.%' then 'bug_lifecycle'
              end
    )
  order by n.recipient_user_id, p.name, n.created_at desc;
$$;

-- 18. bunkai_list_activity (0161, person overload): bug.archived and bug.restored join the feed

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
