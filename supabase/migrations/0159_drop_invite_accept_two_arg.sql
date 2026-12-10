-- Migration: 0159 — drop the two-argument bunkai_accept_workspace_invite
--
-- 0158 added bunkai_accept_workspace_invite(uuid, uuid, text), which rechecks the
-- presented token hash under the invite row lock. The two-argument overload skips
-- that check, so it goes once the route that passes the hash is deployed.
--
-- APPLY ONLY AFTER the PR that updates app/api/v1/invites/accept has merged and
-- deployed to staging: until then the live route still calls the two-argument
-- form. Idempotent: drop function if exists.

drop function if exists public.bunkai_accept_workspace_invite(uuid, uuid);

-- Verification (run after apply):
--   select to_regprocedure('public.bunkai_accept_workspace_invite(uuid,uuid)');       -- null
--   select to_regprocedure('public.bunkai_accept_workspace_invite(uuid,uuid,text)');  -- not null
