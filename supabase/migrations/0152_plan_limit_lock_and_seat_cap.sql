-- 0152_plan_limit_lock_and_seat_cap.sql — BK-1734: the plan caps hold under concurrent creates
--
-- ADDITIVE, no row rewritten.
--
-- 1. bunkai_enforce_project_limit is re-created from its live definition (body md5
--    checked equal to 0113 before this file was written). The one new line takes a
--    transaction-scoped advisory lock keyed on the workspace before the count, so two
--    creates at the last slot serialize: under READ COMMITTED each statement of the
--    function takes a fresh snapshot, and the count after the lock sees the row the
--    first transaction committed. Same signature, trigger and grants.
-- 2. bunkai_enforce_seat_limit is new: a BEFORE INSERT OR UPDATE trigger on
--    workspace_invites. A seat is an active member or a pending invite (not accepted,
--    not revoked, not expired), so a link already shared always works and accepting
--    one never needs a check. A row that becomes pending (a new invite, or a resend
--    that revives a revoked, expired or accepted one) at or over the effective cap
--    raises seat_limit_reached (SQLSTATE 45702); rotating a still-pending invite and
--    any update that leaves the row not pending are never checked. The cap mirrors lib/billing/plan-tiers.ts the way the project
--    cap does (0065 convention): Community 5, Cloud the purchased seats or 25 when
--    unset, Enterprise unlimited, an unknown plan the most restrictive. The plan is
--    the effective one (grace aware, ADR-0021), as for projects.
--
-- Both stay SECURITY INVOKER: the insert policies already require a workspace admin
-- for an invite and a member for a project, and every row read here is readable by
-- that caller under RLS. No identity or scope parameter (ADR-0012).

-- ============================================================================
-- 1. bunkai_enforce_project_limit
-- ============================================================================

create or replace function public.bunkai_enforce_project_limit()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_plan text;
  v_grace_ends_at timestamptz;
  v_limit int;
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtextextended('bunkai_project_limit:' || new.workspace_id::text, 0)); -- BK-1734

  select w.plan, g.ends_at into v_plan, v_grace_ends_at -- BK-231
  from public.workspaces w
  left join public.workspace_grace_periods g on g.workspace_id = w.id -- BK-231
  where w.id = new.workspace_id;

  v_plan := public.bunkai_effective_plan(v_plan, v_grace_ends_at); -- BK-231

  v_limit := case v_plan
    when 'community' then 3
    when 'cloud' then 50
    when 'enterprise' then null -- unlimited
    else -1 -- unrecognized plan: treat as the most restrictive tier (raises below)
  end;

  if v_limit is not null then
    select count(*) into v_count
    from public.projects p
    where p.workspace_id = new.workspace_id;

    if v_count >= v_limit then
      raise exception 'project_limit_reached' using errcode = '45700';
    end if;
  end if;

  return new;
end;
$$;

-- ============================================================================
-- 2. bunkai_enforce_seat_limit
-- ============================================================================

create or replace function public.bunkai_enforce_seat_limit()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_plan text;
  v_purchased_seats int;
  v_grace_ends_at timestamptz;
  v_limit int;
  v_members int;
  v_pending int;
begin
  if not (new.accepted_at is null and new.revoked_at is null and new.expires_at > now()) then
    return new;
  end if;

  if tg_op = 'UPDATE' and old.accepted_at is null and old.revoked_at is null and old.expires_at > now() then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bunkai_seat_limit:' || new.workspace_id::text, 0));

  select w.plan, w.purchased_seats, g.ends_at into v_plan, v_purchased_seats, v_grace_ends_at
  from public.workspaces w
  left join public.workspace_grace_periods g on g.workspace_id = w.id
  where w.id = new.workspace_id;

  v_plan := public.bunkai_effective_plan(v_plan, v_grace_ends_at);

  v_limit := case v_plan
    when 'community' then 5
    when 'cloud' then coalesce(v_purchased_seats, 25)
    when 'enterprise' then null
    else -1
  end;

  if v_limit is not null then
    select count(*) into v_members
    from public.workspace_members m
    where m.workspace_id = new.workspace_id
      and m.status = 'active';

    select count(*) into v_pending
    from public.workspace_invites i
    where i.workspace_id = new.workspace_id
      and i.accepted_at is null
      and i.revoked_at is null
      and i.expires_at > now();

    if v_members + v_pending >= v_limit then
      raise exception 'seat_limit_reached' using errcode = '45702';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists bunkai_enforce_seat_limit_trigger on public.workspace_invites;
create trigger bunkai_enforce_seat_limit_trigger
  before insert or update of expires_at, revoked_at, accepted_at on public.workspace_invites
  for each row
  execute function public.bunkai_enforce_seat_limit();
