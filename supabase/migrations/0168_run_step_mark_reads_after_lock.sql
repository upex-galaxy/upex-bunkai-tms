-- 0168_run_step_mark_reads_after_lock.sql — BK-3619: two simultaneous reports of one step, only one accepted
--
-- bunkai_mark_run_step read the step's stored result in the same statement that waited
-- for the lock on the run. In READ COMMITTED that statement keeps the snapshot it started
-- with, so the report that waited still saw 'pending', skipped the conflict check and
-- overwrote the first result. The step is now read by its own statement, after the lock.
--
-- Re-created from its latest definition (0122, prosrc md5 bfe6d79d941ddf7eaf91dc3285681ff9);
-- nothing else changes. Same signature, so the existing grants carry over untouched and
-- no caller has to change. No row is rewritten.
--
-- ADR-0012: no identity or scope parameter is added or changed, and the workspace gate
-- still runs before the step's result is read.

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

  -- 2. AuthZ: member+ write access. 42501, no disclosure.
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
