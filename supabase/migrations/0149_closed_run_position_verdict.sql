-- 0149_closed_run_position_verdict.sql — BK-2789: a closed Run keeps an ATC's failed or blocked result
--
-- Closing a Run (finish, abort, and both inactivity sweeps) turned every still-pending
-- chain position into 'skipped', even when a step of that ATC had already failed or been
-- blocked: bunkai_mark_run_step keeps a position 'pending' until its last step resolves
-- (BK-35 Q1), so a partly executed ATC lost its verdict on close. Ruling on BK-2789: on
-- close, a still-pending position is settled from its steps, failed > blocked > skipped.
--
-- Each function is re-created from its live definition (prosrc md5 checked against
-- 0067, 0075 and 0122 before this file was written); only the position statement
-- changes. Same signatures, so the existing grants carry over untouched. Section 5
-- corrects the positions already closed with the old rule.
--
-- ADR-0012: no identity or scope parameter is added or changed; the actor bind and
-- workspace gate of finish/abort are untouched, and the sweeps stay service_role only.

-- ============================================================================
-- 1. bunkai_finish_run
-- ============================================================================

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
  -- 1. Resolve + lock the Run header.
  select workspace_id, status
    into v_workspace_id, v_status
    from public.runs
    where id = p_run_id
    for update;
  if v_workspace_id is null then
    raise exception 'run_not_found' using errcode = 'P0002';
  end if;

  -- 2. AuthZ: member+ write access. 42501, no disclosure. Human/agent/ci same gate.
  perform public.bunkai_assert_actor_can_write_workspace(p_actor_user_id, v_workspace_id);

  -- 3. Only a running Run can be finished (first terminal action wins).
  if v_status <> 'running' then
    raise exception 'run_not_finishable' using errcode = '45206';
  end if;

  -- 4. Verdict backstop (Zod is the primary guard at the HTTP edge).
  if v_verdict not in ('passed', 'failed') then
    raise exception 'finish_verdict_invalid' using errcode = '45207';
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

-- ============================================================================
-- 2. bunkai_abort_run
-- ============================================================================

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
  -- 1. Resolve + lock the Run header.
  select workspace_id, status
    into v_workspace_id, v_status
    from public.runs
    where id = p_run_id
    for update;
  if v_workspace_id is null then
    raise exception 'run_not_found' using errcode = 'P0002';
  end if;

  -- 2. AuthZ: member+ write access. 42501, no disclosure.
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

-- ============================================================================
-- 3. bunkai_sweep_abandoned_runs
-- ============================================================================

create or replace function public.bunkai_sweep_abandoned_runs(
  p_threshold_hours int default 4
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff      timestamptz;
  v_run         record;
  v_last_active timestamptz;
  v_reason      text;
  v_skipped     int;
  v_examined    int := 0;
  v_swept       int := 0;
  v_failed      int := 0;
begin
  -- 1. Threshold floor. A 0 (or negative) threshold would close every running
  --    Run on the next tick, so it is refused rather than clamped.
  if p_threshold_hours is null or p_threshold_hours < 1 then
    raise exception 'sweep_threshold_invalid' using errcode = '45215';
  end if;

  v_cutoff := now() - make_interval(hours => p_threshold_hours);

  -- 2. Candidate pass. Only 'running' Runs are ever considered — the Run-grain
  --    vocabulary is exactly running|passed|failed|aborted (0031:79-80), and a
  --    Run is created directly in 'running', so there is no earlier state to
  --    sweep. Served by runs_workspace_id_started_at_running_idx (0060) plus
  --    run_atcs_run_id_idx (0031:131) and run_steps_run_atc_id_idx (0031:181).
  for v_run in
    select r.id, r.workspace_id
      from public.runs r
      where r.status = 'running'
        and coalesce(
              (select max(rs.executed_at)
                 from public.run_steps rs
                 join public.run_atcs ra on ra.id = rs.run_atc_id
                where ra.run_id = r.id),
              r.started_at
            ) < v_cutoff
      order by r.started_at
      for update of r skip locked
  loop
    v_examined := v_examined + 1;

    -- 2a. Re-evaluate under the lock the cursor already holds. A step marked
    --     since the candidate row was read makes the Run fresh again, and real
    --     activity always beats the sweep (AC-E1.1). A Run closed by another
    --     transaction in the meantime drops out on the status predicate.
    select coalesce(
             (select max(rs.executed_at)
                from public.run_steps rs
                join public.run_atcs ra on ra.id = rs.run_atc_id
               where ra.run_id = r.id),
             r.started_at
           )
      into v_last_active
      from public.runs r
      where r.id = v_run.id
        and r.status = 'running';

    if v_last_active is null or v_last_active >= v_cutoff then
      continue;
    end if;

    begin
      -- 2b. The reason. Distinguishable from a person-typed one by the
      --     'Auto-closed by inactivity sweep:' prefix (AC6.1), and ASCII-only
      --     because this string is stored, transported and asserted by tests.
      --     86 chars at a 4-hour threshold, against runs_abort_reason_chk's
      --     3..500 (0036:38-44). The closure time is carried in the text even
      --     though finished_at duplicates it, because RunnerView.tsx:639-653
      --     renders the reason block for an aborted Run while the closure-time
      --     block at :656 renders only for passed/failed — on the runner this
      --     text is the only place a QA Lead sees WHEN the Run was closed.
      v_reason := 'Auto-closed by inactivity sweep: no step activity for '
               || p_threshold_hours::text || 'h (closed '
               || to_char(now() at time zone 'UTC', 'YYYY-MM-DD HH24:MI')
               || ' UTC)';

      -- 2c. Close the Run. Mirrors 0067 §2 step 5a.
      update public.runs
        set status       = 'aborted',
            abort_reason = v_reason,
            finished_at  = now(),
            version      = version + 1
        where id = v_run.id;

      -- 2d. Skip every not-yet-executed step; preserve recorded results.
      --     Mirrors 0067 §2 step 5b.
      update public.run_steps rs
        set status = 'skipped'
        from public.run_atcs ra
        where ra.id = rs.run_atc_id
          and ra.run_id = v_run.id
          and rs.status = 'pending';
      get diagnostics v_skipped = row_count;

      -- 2e. Settle still-pending chain positions from the steps that ran (BK-2789):
      --     failed, else blocked, else skipped.
      update public.run_atcs ra
        set status = case
          when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'failed') then 'failed'
          when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'blocked') then 'blocked'
          else 'skipped'
        end
        where ra.run_id = v_run.id
          and ra.status = 'pending';

      -- 2f. Audit. actor_user_id is NULL because no person did this, and
      --     via='sweep' is the machine-readable counterpart to the reason
      --     prefix (AC6.2) — a prefix alone is spoofable by anyone who types
      --     it into the manual abort dialog. `via`'s contract explicitly
      --     tolerates new values (0067 header: an unrecognised value "behaves
      --     identically to NULL from the trigger's point of view … never a new
      --     failure mode").
      insert into public.activity_log
        (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
      values (
        v_run.workspace_id, null, 'run', v_run.id, 'run.aborted',
        jsonb_build_object(
          'reason', v_reason,
          'skipped_steps', v_skipped,
          'via', 'sweep'
        )
      );

      v_swept := v_swept + 1;
    exception
      when others then
        -- One bad Run does not strand the pass. The subtransaction rolls back
        -- this Run's writes only; the next iteration proceeds.
        --
        -- Swallowing the FAILURE is what makes the pass resumable. Swallowing
        -- the DIAGNOSTIC would just hide it: pg_cron's job log keeps only this
        -- function's return jsonb, so without the warning below an operator
        -- reads `"failed": 1` on every tick forever with no way to learn which
        -- Run or why. The warning lands in the Postgres log, where that is
        -- recoverable.
        v_failed := v_failed + 1;
        raise warning 'bunkai_sweep_abandoned_runs: run % failed to close: % (%)',
          v_run.id, sqlerrm, sqlstate;
    end;
  end loop;

  return jsonb_build_object(
    'examined', v_examined,
    'swept', v_swept,
    'failed', v_failed,
    'threshold_hours', p_threshold_hours
  );
end;
$$;

-- ============================================================================
-- 4. bunkai_sweep_inactive_agent_runs
-- ============================================================================

create or replace function public.bunkai_sweep_inactive_agent_runs(
  p_threshold_minutes int default 60
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff      timestamptz;
  v_run         record;
  v_last_active timestamptz;
  v_reason      text;
  v_skipped     int;
  v_examined    int := 0;
  v_swept       int := 0;
  v_failed      int := 0;
begin
  -- 1. Threshold floor: a 0 (or negative) threshold would close every running
  --    agent / ci run on the next tick, so it is refused rather than clamped.
  if p_threshold_minutes is null or p_threshold_minutes < 1 then
    raise exception 'sweep_threshold_invalid' using errcode = '45215';
  end if;

  v_cutoff := now() - make_interval(mins => p_threshold_minutes);

  -- 2. Candidate pass: running agent / ci runs only; a human run is never touched.
  for v_run in
    select r.id, r.workspace_id
      from public.runs r
      where r.status = 'running'
        and r.executor_mode in ('agent', 'ci')
        and coalesce(
              (select max(rs.executed_at)
                 from public.run_steps rs
                 join public.run_atcs ra on ra.id = rs.run_atc_id
                where ra.run_id = r.id),
              r.started_at
            ) < v_cutoff
      order by r.started_at
      for update of r skip locked
  loop
    v_examined := v_examined + 1;

    -- 2a. Re-evaluate under the lock the cursor holds: a step reported since the
    --     candidate row was read makes the run fresh again; real activity beats
    --     the sweep.
    select coalesce(
             (select max(rs.executed_at)
                from public.run_steps rs
                join public.run_atcs ra on ra.id = rs.run_atc_id
               where ra.run_id = r.id),
             r.started_at
           )
      into v_last_active
      from public.runs r
      where r.id = v_run.id
        and r.status = 'running';

    if v_last_active is null or v_last_active >= v_cutoff then
      continue;
    end if;

    begin
      v_reason := 'Inactivity timeout: no step activity for '
               || p_threshold_minutes::text || ' minutes';

      -- 2b. Close the run (mirrors 0067 section 2 step 5a).
      update public.runs
        set status       = 'aborted',
            abort_reason = v_reason,
            finished_at  = now(),
            version      = version + 1
        where id = v_run.id;

      -- 2c. Skip every not-yet-executed step; reported results are preserved.
      update public.run_steps rs
        set status = 'skipped'
        from public.run_atcs ra
        where ra.id = rs.run_atc_id
          and ra.run_id = v_run.id
          and rs.status = 'pending';
      get diagnostics v_skipped = row_count;

      -- 2d. Settle still-pending chain positions from the steps that ran (BK-2789):
      --     failed, else blocked, else skipped.
      update public.run_atcs ra
        set status = case
          when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'failed') then 'failed'
          when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'blocked') then 'blocked'
          else 'skipped'
        end
        where ra.run_id = v_run.id
          and ra.status = 'pending';

      -- 2e. Audit: no person did this (actor NULL), via 'sweep'.
      insert into public.activity_log
        (workspace_id, actor_user_id, entity_type, entity_id, action, payload)
      values (
        v_run.workspace_id, null, 'run', v_run.id, 'run.aborted',
        jsonb_build_object(
          'reason', v_reason,
          'skipped_steps', v_skipped,
          'via', 'sweep'
        )
      );

      v_swept := v_swept + 1;
    exception
      when others then
        -- One bad run does not strand the pass; the warning keeps the diagnostic
        -- recoverable from the Postgres log (pg_cron's log keeps only the jsonb).
        v_failed := v_failed + 1;
        raise warning 'bunkai_sweep_inactive_agent_runs: run % failed to close: % (%)',
          v_run.id, sqlerrm, sqlstate;
    end;
  end loop;

  return jsonb_build_object(
    'examined', v_examined,
    'swept', v_swept,
    'failed', v_failed,
    'threshold_minutes', p_threshold_minutes
  );
end;
$$;

-- ============================================================================
-- 5. Backfill: closed positions that read skipped but hold a failed or blocked step
-- ============================================================================

update public.run_atcs ra
  set status = case
    when exists (select 1 from public.run_steps rs where rs.run_atc_id = ra.id and rs.status = 'failed') then 'failed'
    else 'blocked'
  end
  from public.runs r
  where r.id = ra.run_id
    and r.status <> 'running'
    and ra.status = 'skipped'
    and exists (
      select 1 from public.run_steps rs
      where rs.run_atc_id = ra.id
        and rs.status in ('failed', 'blocked')
    );
