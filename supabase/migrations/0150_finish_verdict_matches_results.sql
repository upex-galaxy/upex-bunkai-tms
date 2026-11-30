-- 0150_finish_verdict_matches_results.sql — BK-2793: a Run with a failed or blocked step cannot finish as passed
--
-- bunkai_finish_run accepted the verdict 'passed' whatever the Run's recorded step
-- results were, so a Run with a failed or blocked ATC could read Passed in history,
-- reports and Activity. The automated submission already refuses that combination
-- (0141, submission_verdict_inconsistent). Ruling on BK-2793: finishing as 'passed'
-- is refused when any step of the Run is failed or blocked; 'failed' stays available,
-- and unrun steps still become skipped under either verdict (BK-39).
--
-- Re-created from its live definition (prosrc md5 checked against 0149 before this
-- file was written); only step 4b is new. Same signature, so the existing grants carry
-- over untouched. No row is rewritten.
--
-- ADR-0012: no identity or scope parameter is added or changed; the actor bind and
-- workspace gate run before the new check, so a caller without write access still
-- gets 42501 and learns nothing about the Run's results.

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
