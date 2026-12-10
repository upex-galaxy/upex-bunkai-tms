-- Migration: 0158 — bunkai_accept_workspace_invite rechecks the token under the row lock
--
-- The accept route resolves the invite from the token hash WITHOUT a lock, then
-- calls the function with the invite id. The function took the invite row lock
-- but never looked at the hash again, so a resend that rotated
-- workspace_invite_secrets between the lookup and the locked accept left the OLD
-- link redeemable (the invitee email gate limits the harm to the same person).
--
-- The function now takes the hash the caller presented and, right after the
-- invite row's FOR UPDATE, compares it with the secret as committed now. Resend
-- rotates the secret under that same lock (0157), so the comparison is exact: a
-- mismatch answers invite_not_found (P0002), the refusal a token that never
-- existed gets, which the route maps to 404 "Invite token is invalid."
--
-- The two-argument overload is dropped, so no caller can skip the check. The
-- route that passes the hash ships in the same PR: apply this migration when that
-- PR merges, not earlier. Same grants as before: service_role only, never the QA
-- roles. Idempotent: create-or-replace plus drop-if-exists.

create or replace function public.bunkai_accept_workspace_invite(
  p_invite_id  uuid,
  p_user_id    uuid,
  p_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id    uuid;
  v_inviter         uuid;
  v_role            text;
  v_accepted_at     timestamptz;
  v_revoked_at      timestamptz;
  v_expires_at      timestamptz;
  v_deleted_at      timestamptz;
  v_existing_role   text;
  v_existing_status text;
  v_inviter_role    text;
  v_locked_inviter  uuid;
  v_secret_hash     text;
begin
  -- 0. Actor bind.
  if auth.uid() is not null and auth.uid() <> p_user_id then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;

  -- Which rows to lock. Nothing here is trusted past the locks below.
  select i.workspace_id, i.invited_by_user_id
    into v_workspace_id, v_inviter
    from public.workspace_invites i
   where i.id = p_invite_id;
  if v_workspace_id is null then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;

  perform 1
     from public.workspace_members wm
    where wm.workspace_id = v_workspace_id
      and wm.user_id in (v_inviter, p_user_id)
    order by wm.user_id
    for update;

  select w.deleted_at into v_deleted_at
    from public.workspaces w
   where w.id = v_workspace_id
     for share;
  if not found or v_deleted_at is not null then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;

  select i.role, i.accepted_at, i.revoked_at, i.expires_at, i.invited_by_user_id
    into v_role, v_accepted_at, v_revoked_at, v_expires_at, v_locked_inviter
    from public.workspace_invites i
   where i.id = p_invite_id
     for update;
  if not found then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;

  -- 1b. The token presented is still the current one. Resend rotates the secret
  --     under this same row lock, so a link replaced while this call waited fails
  --     here instead of redeeming.
  select s.token_hash into v_secret_hash
    from public.workspace_invite_secrets s
   where s.invite_id = p_invite_id;
  if v_secret_hash is null or p_token_hash is null or v_secret_hash <> p_token_hash then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;

  -- 2. Pending, as committed now.
  if v_revoked_at is not null then
    raise exception 'invite_revoked' using errcode = '45224';
  end if;
  if v_accepted_at is not null then
    raise exception 'invite_already_accepted' using errcode = '45224';
  end if;
  if v_expires_at < now() then
    raise exception 'invite_expired' using errcode = '45224';
  end if;

  -- 3. An accept must never demote (BK-62).
  select wm.role, wm.status into v_existing_role, v_existing_status
    from public.workspace_members wm
   where wm.workspace_id = v_workspace_id
     and wm.user_id = p_user_id;
  if v_existing_status = 'active'
     and public.bunkai_workspace_role_rank(v_role) <= public.bunkai_workspace_role_rank(v_existing_role) then
    raise exception 'already_member_equal_or_higher_role' using errcode = '45223';
  end if;

  -- 4. The inviter still holds the authority the invite was issued under. A null
  --    inviter (account deleted, FK is on delete set null) fails closed. So does
  --    an invite resent during the wait: the row locked is not its inviter's now,
  --    and the invitee's retry goes through the fresh token anyway.
  select wm.role into v_inviter_role
    from public.workspace_members wm
   where wm.workspace_id = v_workspace_id
     and wm.user_id = v_inviter
     and wm.status = 'active';
  if v_locked_inviter is distinct from v_inviter
     or v_inviter_role is null
     or v_inviter_role not in ('admin', 'owner')
     or public.bunkai_workspace_role_rank(v_inviter_role) < public.bunkai_workspace_role_rank(v_role) then
    raise exception 'inviter_not_authorized' using errcode = '45222';
  end if;

  -- 5. Writes. With no row to lock at step 3, two different invites can race to
  --    insert this user; the conflict clause holds the never-demote rule there.
  insert into public.workspace_members as wm (workspace_id, user_id, role, status)
  values (v_workspace_id, p_user_id, v_role, 'active')
  on conflict (workspace_id, user_id) do update
    set role = excluded.role,
        status = 'active'
    where wm.status <> 'active'
       or public.bunkai_workspace_role_rank(excluded.role) > public.bunkai_workspace_role_rank(wm.role);
  if not found then
    raise exception 'already_member_equal_or_higher_role' using errcode = '45223';
  end if;

  update public.workspace_invites
     set accepted_at = now(),
         accepted_by_user_id = p_user_id
   where id = p_invite_id;

  return jsonb_build_object('workspace_id', v_workspace_id, 'role', v_role);
end;
$$;

drop function if exists public.bunkai_accept_workspace_invite(uuid, uuid);

revoke all on function public.bunkai_accept_workspace_invite(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.bunkai_accept_workspace_invite(uuid, uuid, text) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_ro') then
    revoke all on function public.bunkai_accept_workspace_invite(uuid, uuid, text) from qa_inspector_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'qa_inspector_rw') then
    revoke all on function public.bunkai_accept_workspace_invite(uuid, uuid, text) from qa_inspector_rw;
  end if;
end;
$$;

-- Verification (run after apply):
--   select has_function_privilege('service_role', 'public.bunkai_accept_workspace_invite(uuid,uuid,text)', 'EXECUTE');   -- true
--   select has_function_privilege('authenticated', 'public.bunkai_accept_workspace_invite(uuid,uuid,text)', 'EXECUTE');  -- false
--   select to_regprocedure('public.bunkai_accept_workspace_invite(uuid,uuid)');                                          -- null
