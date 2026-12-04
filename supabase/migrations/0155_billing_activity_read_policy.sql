-- 0155_billing_activity_read_policy.sql — BK-3103: the table read policy follows the feed's billing visibility
--
-- Migration 0154 returns the seven workspace billing actions from
-- bunkai_list_activity to an active owner of the workspace only. This adds the
-- same condition to the table's read side, so every user-scoped read of
-- activity_log (the feed, the home summary, direct selects through the data API)
-- sees them under one rule.
--
-- The existing permissive policy activity_log_select_workspace_member is left
-- exactly as it is. A restrictive policy is ANDed with it: a row is readable
-- when the caller is a member AND (the action is not a billing action OR the
-- caller is an active owner). Service-role readers (workspace export) and the
-- SECURITY DEFINER functions are unaffected, as they bypass the policy.
--
-- Cost: the action test is a constant-array comparison on the row; the owner
-- helper (a stable SECURITY DEFINER lookup on workspace_members) runs only for
-- billing rows. Idempotent: drop if exists, then create. No row is written.

drop policy if exists activity_log_select_billing_owner_only on public.activity_log;
create policy activity_log_select_billing_owner_only
  on public.activity_log
  as restrictive
  for select
  using (
    action <> all (array[
      'workspace.plan_upgraded', 'workspace.plan_downgraded',
      'workspace.subscription_cancel_scheduled', 'workspace.subscription_resumed',
      'workspace.payment_failed', 'workspace.payment_recovered',
      'workspace.payment_method_updated'
    ])
    or public.bunkai_is_workspace_owner(workspace_id)
  );

-- Verification (run after apply):
--   select policyname, permissive, cmd from pg_policies
--    where schemaname = 'public' and tablename = 'activity_log' order by policyname;
--   -- activity_log_select_billing_owner_only  RESTRICTIVE  SELECT
--   -- activity_log_select_workspace_member    PERMISSIVE   SELECT
