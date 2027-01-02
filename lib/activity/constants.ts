// BK-49 — the activity feed's page size + event allowlist, kept in a
// zero-import module so the SERVER schema (`history-validation.ts`) and a
// future CLIENT view (Slice 3) both import the SAME values without pulling
// Zod and its schema graph into the browser bundle. Mirrors
// `lib/runs/history-constants.ts`'s split.

// Stage-1 gap-fill (Technical Decision 1, implementation-plan.md): no
// PO-specified default exists in the ATP/Jira thread. Reuses Run History's
// proven bound (clamp 1..50) with a smaller default than Runs' 50, since
// activity is typically higher-frequency per workspace than one Test's
// history.
export const ACTIVITY_PAGE_SIZE = 30;

// The MVP event allowlist (Technical Decision 2, Database design § "Event
// allowlist"). The API route ALWAYS passes this explicitly to
// bunkai_list_activity — the RPC's own default (migration
// 0045_activity_stream.sql) is a direct-caller backstop only, not the
// enforcement point. Kept in sync BY HAND with that SQL literal (Decision
// 2's flagged trade-off) — changing one without the other silently drifts
// `ACTION_LABELS` coverage from the server's actual filter.
// BK-264 (Slice 4) — the 4 Bug-triage events (assign/reassign/unassign,
// status transition) the DB has been writing since Slice 1
// (0054_bug_assignment_status.sql) join the feed here. `bug.filed` is a
// separate, PRE-EXISTING gap (bunkai_create_bug already emits it, flagged
// during Slice 1/2) — intentionally left out of this list; it is not this
// story's event to add.
export const ACTIVITY_ALLOWED_ACTIONS = [
  'module.renamed',
  'module.description_updated',
  'module.moved',
  'module.archived',
  // BK-601 — one entry per real restore, none for a no-op.
  'module.restored',
  'module.duplicated',
  'user_story.restored',
  'user_story.moved',
  'atc.created',
  // BK-268 — ATC edits (in-app editor + API share bunkai_update_atc).
  'atc.updated',
  // BK-571 — one entry per real archive and per real restore, none for a no-op.
  'atc.archived',
  'atc.restored',
  'test.created',
  'run.finished',
  'run.aborted',
  'bug.assigned',
  'bug.reassigned',
  'bug.unassigned',
  'bug.status_changed',
  // BK-508 — workspace data export request/download audit trail (AC-12).
  'export.requested',
  'export.downloaded',
  // BK-572 — an Owner or Admin removed a teammate (entity_type workspace_member).
  'member.removed',
  // BK-1619 — the workspace's Jira connection (entity_type
  // workspace_jira_connection; migration 0120). Payload: the site host only.
  'jira_connection.connected',
  'jira_connection.changed',
  'jira_connection.disconnected',
  // BK-1835 — one entry per effective content correction of a defect
  // (migration 0129). Payload: title, changed_fields, title/severity pairs.
  'bug.corrected',
  'bug.archived',
  'bug.restored',
  // BK-1899 — one entry per real archive and per real restore of a Milestone,
  // none for a no-op (migration 0130). Payload: the Milestone's name.
  'milestone.archived',
  'milestone.restored',
  'test_plan.archived',
  'test_plan.restored',
  // BK-596 — one entry per real rename, archive and restore of a Test, none for
  // a no-op (migration 0134). Payload: the name before and after for a rename,
  // the Test's name otherwise.
  'test.renamed',
  'test.archived',
  'test.restored',
  // BK-2542 — one entry per real role change, none for a same-role request
  // (migration 0144; entity_type workspace_member). Payload: user_id,
  // previous_role, role.
  'member.role_changed',
  'test.automation_status_changed',
  // BK-3100 — the seven billing events the Stripe webhook and checkout RPCs have
  // always written (migrations 0077, 0113, 0140; entity_type workspace, no
  // actor). The feed shows them to the workspace owner only: the SQL gates
  // them (migration 0154), the client never sees them for anyone else.
  'workspace.plan_upgraded',
  'workspace.plan_downgraded',
  'workspace.subscription_cancel_scheduled',
  'workspace.subscription_resumed',
  'workspace.payment_failed',
  'workspace.payment_recovered',
  'workspace.payment_method_updated',
] as const;

export const BILLING_ACTIVITY_ACTIONS = [
  'workspace.plan_upgraded',
  'workspace.plan_downgraded',
  'workspace.subscription_cancel_scheduled',
  'workspace.subscription_resumed',
  'workspace.payment_failed',
  'workspace.payment_recovered',
  'workspace.payment_method_updated',
] as const satisfies readonly (typeof ACTIVITY_ALLOWED_ACTIONS)[number][];

export function isBillingActivityAction(action: string): boolean {
  return (BILLING_ACTIVITY_ACTIONS as readonly string[]).includes(action);
}

export type ActivityAction = (typeof ACTIVITY_ALLOWED_ACTIONS)[number];

export const LINKABLE_ACTIVITY_ENTITY_TYPES = ['atc', 'test', 'run', 'bug', 'milestone', 'test_plan'] as const;

export type LinkableActivityEntityType = (typeof LINKABLE_ACTIVITY_ENTITY_TYPES)[number];

export const ITEM_UNAVAILABLE_NOTE = '(no longer available)';

export function isLinkableActivityEntity(entityType: string): entityType is LinkableActivityEntityType {
  return (LINKABLE_ACTIVITY_ENTITY_TYPES as readonly string[]).includes(entityType);
}
