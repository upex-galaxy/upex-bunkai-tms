-- 0169_run_writes_hide_foreign_runs.sql — BK-3622: marking, finishing or aborting a run of another workspace answers as an unknown run
--
-- The three functions found the run first and checked the caller's role afterwards, so a
-- person outside the workspace got 42501 (403) for a run that exists and P0002 (404) for
-- one that does not. Now a caller with no active membership in the run's workspace gets
-- the same P0002, with the same message, as for an unknown run. The read path already
-- answers that way.
--
-- Unchanged: a viewer still gets 42501, and so does a member of a deleted workspace, which
-- the routes turn into the `workspace_deleted` 404 (BK-1129).
--
-- Each function is re-created from its latest definition (mark 0168, finish 0150, abort
-- 0149); only step 0 is new. Same signatures, so the existing grants carry over untouched.
-- No row is rewritten.
--
-- ADR-0012: no identity or scope parameter is added or changed. p_actor_user_id is still
-- not bound to auth.uid() here; that is the tracked debt of the ADR, not part of this fix.

create or replace function public.bunkai_mark_run_step(
  p_actor_user_id uuid,
  p_run_id        uuid,
  p_run_step_id   uuid,
  p_status        text,
  p_note          text,
  p_evidence_url  text,
  p_via           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run_atc_id      uuid;
  v_workspace_id    uuid;
  v_run_status      text;
  v_previous_status text;
  v_previous_note   text;
  v_previous_evid   text;
  v_note            text := nullif(btrim(coalesce(p_note, '')), '');
  v_evidence_url    text := nullif(btrim(coalesce(p_evidence_url, '')), '');
  v_pending_count   int;
  v_failed_count    int;
  v_blocked_count   int;
  v_new_verdict     text;
begin
  -- 0. Outside the run's workspace, the answer is the one for an unknown step (BK-3622).
  --    Checked before the lock, so an outsider never waits on a run they cannot see.
  if not exists (
    select 1
      from public.run_steps rs
      join public.run_atcs ra on ra.id = rs.run_atc_id
      join public.runs r on r.id = ra.run_id
      join public.workspace_members wm on wm.workspace_id = r.workspace_id
      where rs.id = p_run_step_id
        and ra.run_id = p_run_id
        and wm.user_id = p_actor_user_id
        and wm.status = 'active'
  ) then
    raise exception 'run_step_not_found' using errcode = 'P0002';
  end if;

  -- 1. Resolve step -> run_atc -> run, locking ONLY the `runs` row.
  select rs.run_atc_id, r.workspace_id, r.status
    into v_run_atc_id, v_workspace_id, v_run_status
    from public.run_steps rs
    join public.run_atcs ra on ra.id = rs.run_atc_id
    join public.runs r on r.id = ra.run_id
    where rs.id = p_run_step_id
      and ra.run_id = p_run_id
    for update of r;

  if v_run_atc_id is null then
    raise exception 'run_step_not_found' using errcode = 'P0002';
  end if;

  -- 2. AuthZ: member+ write access. 42501 for a viewer.
  perform public.bunkai_assert_actor_can_write_workspace(p_actor_user_id, v_workspace_id);

  -- 3. Only a running Run accepts new step results.
  if v_run_status <> 'running' then
    raise exception 'run_step_marking_closed' using errcode = '45212';
  end if;

  -- 3b. Read the stored result only now that the lock is held: a statement that waited
  --     for the lock keeps the snapshot it started with (BK-3619).
  select status, note, evidence_url
    into v_previous_status, v_previous_note, v_previous_evid
    from public.run_steps
    where id = p_run_step_id;

  -- 4. Status backstop (Zod is the primary guard at the HTTP edge). 'pending'
  --    is never accepted, so a re-mark-to-pending attempt lands here too.
  if p_status is null or p_status not in ('passed', 'failed', 'blocked') then
    raise exception 'step_status_invalid' using errcode = '45213';
  end if;

  -- 4b. BK-223 — an API client reporting a step that already has a result.
  --     Identical (status, note, evidence): hand back the stored result and write
  --     nothing, so executed_at (the idle clock) does not move and a retry never
  --     extends the run's life. Anything else is a conflict. The row lock taken
  --     in step 1 serializes two simultaneous reports, and step 3b shows the loser
  --     the winner's result. A cookie session never takes this branch.
  if p_via = 'bearer' and v_previous_status <> 'pending' then
    if v_previous_status = p_status
       and v_previous_note is not distinct from v_note
       and v_previous_evid is not distinct from v_evidence_url then
      return public.bunkai_run_json(p_run_id);
    end if;
    raise exception 'run_step_conflict' using errcode = '45239';
  end if;

  -- 5/6. Normalize (declared above) + UPDATE-in-place (Q7).
  update public.run_steps
    set status       = p_status,
        note         = v_note,
        evidence_url = v_evidence_url,
        executed_at  = now()
    where id = p_run_step_id;

  -- 7. Recompute the parent ATC verdict from the full current sibling set.
  select
      count(*) filter (where status = 'pending'),
      count(*) filter (where status = 'failed'),
      count(*) filter (where status = 'blocked')
    into v_pending_count, v_failed_count, v_blocked_count
    from public.run_steps
    where run_atc_id = v_run_atc_id;

  v_new_verdict := case
    when v_pending_count > 0 then 'pending'
    when v_failed_count > 0 then 'failed'
    when v_blocked_count > 0 then 'blocked'
    else 'passed'
  end;

  update public.run_atcs
    set status = v_new_verdict
    where id = v_run_atc_id;

  -- 8. Audit (DEFINER-only writer).
  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, p_actor_user_id, 'run_step', p_run_step_id, 'run_step.marked',
    jsonb_build_object(
      'run_atc_id', v_run_atc_id,
      'status', p_status,
      'previous_status', v_previous_status
    )
  );

  -- 9. Return the composed Run json.
  return public.bunkai_run_json(p_run_id);
end;
$$;

create or replace function public.bunkai_finish_run(
  p_actor_user_id uuid,
  p_run_id        uuid,
  p_verdict       text,
  p_via           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_status       text;
  v_verdict      text := btrim(coalesce(p_verdict, ''));
  v_skipped      int;
begin
  -- 0. Outside the run's workspace, the answer is the one for an unknown run (BK-3622).
  --    Checked before the lock, so an outsider never waits on a run they cannot see.
  if not exists (
    select 1
      from public.runs r
      join public.workspace_members wm on wm.workspace_id = r.workspace_id
      where r.id = p_run_id
        and wm.user_id = p_actor_user_id
        and wm.status = 'active'
  ) then
    raise exception 'run_not_found' using errcode = 'P0002';
  end if;

  -- 1. Resolve + lock the Run header.
  select workspace_id, status
    into v_workspace_id, v_status
    from public.runs
    where id = p_run_id
    for update;
  if v_workspace_id is null then
    raise exception 'run_not_found' using errcode = 'P0002';
  end if;

  -- 2. AuthZ: member+ write access. 42501 for a viewer. Human/agent/ci same gate.
  perform public.bunkai_assert_actor_can_write_workspace(p_actor_user_id, v_workspace_id);

  -- 3. Only a running Run can be finished (first terminal action wins).
  if v_status <> 'running' then
    raise exception 'run_not_finishable' using errcode = '45206';
  end if;

  -- 4. Verdict backstop (Zod is the primary guard at the HTTP edge).
  if v_verdict not in ('passed', 'failed') then
    raise exception 'finish_verdict_invalid' using errcode = '45207';
  end if;

  -- 4b. A passed verdict cannot contradict a recorded failed or blocked step (BK-2793).
  if v_verdict = 'passed' and exists (
    select 1
      from public.run_steps rs
      join public.run_atcs ra on ra.id = rs.run_atc_id
      where ra.run_id = p_run_id
        and rs.status in ('failed', 'blocked')
  ) then
    raise exception 'finish_verdict_contradicts_results' using errcode = '45228';
  end if;

  -- 5a. Close the Run with the final verdict (abort_reason stays NULL).
  update public.runs
    set status      = v_verdict,
        finished_at = now(),
        version     = version + 1
    where id = p_run_id;

  -- 5b. Skip every not-yet-executed step; preserve recorded results.
  update public.run_steps rs
    set status = 'skipped'
    from public.run_atcs ra
    where ra.id = rs.run_atc_id
      and ra.run_id = p_run_id
      and rs.status = 'pending';
  get diagnostics v_skipped = row_count;

  -- 5c. Settle still-pending chain positions from the steps that ran (BK-2789):
  --     failed, else blocked, else skipped.
  update public.run_atcs ra
    set status = case
      when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'failed') then 'failed'
      when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'blocked') then 'blocked'
      else 'skipped'
    end
    where ra.run_id = p_run_id
      and ra.status = 'pending';

  -- 6. Audit (DEFINER-only writer). `via` (BK-211/12198) is the terminal
  --    call's session kind, a channel descriptor for the run-event
  --    notification trigger (0066) — not an identity or scope parameter.
  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, p_actor_user_id, 'run', p_run_id, 'run.finished',
    jsonb_build_object('verdict', v_verdict, 'skipped_steps', v_skipped, 'via', p_via)
  );

  return public.bunkai_run_json(p_run_id);
end;
$$;

create or replace function public.bunkai_abort_run(
  p_actor_user_id uuid,
  p_run_id        uuid,
  p_reason        text,
  p_via           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_status       text;
  v_reason       text := btrim(coalesce(p_reason, ''));
  v_skipped      int;
begin
  -- 0. Outside the run's workspace, the answer is the one for an unknown run (BK-3622).
  --    Checked before the lock, so an outsider never waits on a run they cannot see.
  if not exists (
    select 1
      from public.runs r
      join public.workspace_members wm on wm.workspace_id = r.workspace_id
      where r.id = p_run_id
        and wm.user_id = p_actor_user_id
        and wm.status = 'active'
  ) then
    raise exception 'run_not_found' using errcode = 'P0002';
  end if;

  -- 1. Resolve + lock the Run header.
  select workspace_id, status
    into v_workspace_id, v_status
    from public.runs
    where id = p_run_id
    for update;
  if v_workspace_id is null then
    raise exception 'run_not_found' using errcode = 'P0002';
  end if;

  -- 2. AuthZ: member+ write access. 42501 for a viewer.
  perform public.bunkai_assert_actor_can_write_workspace(p_actor_user_id, v_workspace_id);

  -- 3. Only a running Run can be aborted.
  if v_status <> 'running' then
    raise exception 'run_not_abortable' using errcode = '45204';
  end if;

  -- 4. Reason backstop (Zod is the primary guard at the HTTP edge).
  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'abort_reason_too_short' using errcode = '45205';
  end if;

  -- 5a. Close the Run.
  update public.runs
    set status      = 'aborted',
        abort_reason = v_reason,
        finished_at = now(),
        version     = version + 1
    where id = p_run_id;

  -- 5b. Skip every not-yet-executed step; preserve recorded results.
  update public.run_steps rs
    set status = 'skipped'
    from public.run_atcs ra
    where ra.id = rs.run_atc_id
      and ra.run_id = p_run_id
      and rs.status = 'pending';
  get diagnostics v_skipped = row_count;

  -- 5c. Settle still-pending chain positions from the steps that ran (BK-2789):
  --     failed, else blocked, else skipped.
  update public.run_atcs ra
    set status = case
      when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'failed') then 'failed'
      when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'blocked') then 'blocked'
      else 'skipped'
    end
    where ra.run_id = p_run_id
      and ra.status = 'pending';

  -- 6. Audit (DEFINER-only writer). `via` (BK-211/12198) is the terminal
  --    call's session kind, a channel descriptor for the run-event
  --    notification trigger (0066) — not an identity or scope parameter.
  insert into public.activity_log (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
  values (
    v_workspace_id, p_actor_user_id, 'run', p_run_id, 'run.aborted',
    jsonb_build_object('reason', v_reason, 'skipped_steps', v_skipped, 'via', p_via)
  );

  return public.bunkai_run_json(p_run_id);
end;
$$;
