-- Migration: 0157 — workspace_invites: acceptance columns locked, resend atomic
--
-- Two holes found after BK-2844, both on public.workspace_invites:
--
-- 1. 0118 left `authenticated` a column UPDATE grant on accepted_at and
--    accepted_by_user_id. The admin-wide update policy then let any Owner or
--    Admin of the workspace, through PostgREST, mark a pending invite accepted
--    for any user (no membership is created) or clear accepted_at on a consumed
--    invite, which makes its token redeemable again. Acceptance is written only
--    by bunkai_accept_workspace_invite (SECURITY DEFINER, service_role), so the
--    session loses both columns and keeps expires_at and revoked_at.
--
-- 2. Resend was three statements in three transactions (expiry, secret, inviter
--    stamp). Between the first and the others the old token still redeemed, and an
--    accept that landed there left the later statements rotating the secret and
--    re-stamping the inviter of an accepted invite, answering 200 with a fresh
--    link. bunkai_resend_workspace_invite does it in one transaction under the
--    invite row lock, the same lock the accept function takes.
--
-- Additive and idempotent: REVOKE is a no-op once applied, the function is
-- create-or-replace.

revoke update (accepted_at, accepted_by_user_id) on public.workspace_invites from public, anon, authenticated;

create or replace function public.bunkai_resend_workspace_invite(
  p_workspace_id uuid,
  p_invite_id    uuid,
  p_token_hash   text,
  p_expires_at   timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor    uuid := auth.uid();
  v_accepted timestamptz;
  v_row      jsonb;
begin
  if v_actor is null or not public.bunkai_is_workspace_admin(p_workspace_id) then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;

  select i.accepted_at into v_accepted
    from public.workspace_invites i
   where i.id = p_invite_id
     and i.workspace_id = p_workspace_id
     for update;
  if not found then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;
  if v_accepted is not null then
    raise exception 'invite_already_accepted' using errcode = '45224';
  end if;

  update public.workspace_invites
     set expires_at = p_expires_at,
         revoked_at = null,
         invited_by_user_id = v_actor
   where id = p_invite_id;

  insert into public.workspace_invite_secrets (invite_id, token_hash)
  values (p_invite_id, p_token_hash)
  on conflict (invite_id) do update set token_hash = excluded.token_hash;

  select jsonb_build_object(
           'id', i.id,
           'email', i.email,
           'role', i.role,
           'expires_at', i.expires_at,
           'created_at', i.created_at
         )
    into v_row
    from public.workspace_invites i
   where i.id = p_invite_id;

  return v_row;
end;
$$;

revoke all on function public.bunkai_resend_workspace_invite(uuid, uuid, text, timestamptz) from public, anon;
grant execute on function public.bunkai_resend_workspace_invite(uuid, uuid, text, timestamptz) to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_resend_workspace_invite(uuid, uuid, text, timestamptz) from qa_inspector_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_rw') then
    revoke all on function public.bunkai_resend_workspace_invite(uuid, uuid, text, timestamptz) from qa_inspector_rw;
  end if;
end;
$$;

-- Verification (run after apply):
--   select has_column_privilege('authenticated', 'public.workspace_invites', 'accepted_at', 'UPDATE');            -- false
--   select has_column_privilege('authenticated', 'public.workspace_invites', 'accepted_by_user_id', 'UPDATE');    -- false
--   select has_column_privilege('authenticated', 'public.workspace_invites', 'revoked_at', 'UPDATE');             -- true
--   select has_function_privilege('authenticated', 'public.bunkai_resend_workspace_invite(uuid,uuid,text,timestamptz)', 'EXECUTE'); -- true
