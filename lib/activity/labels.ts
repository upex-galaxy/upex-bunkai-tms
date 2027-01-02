import type { ActivityAction } from '@lib/activity/constants';
import { ACTIVITY_ALLOWED_ACTIONS } from '@lib/activity/constants';

// BK-49 — server-rendered action labels for the activity feed (Types & Type
// Safety § implementation-plan.md). Framework-agnostic — no React/Next
// imports (CLAUDE.md §10's shared-utility rule) — so the API route
// (`app/api/v1/activity/response.ts`) can populate `action_label`, and a
// future `'use client'` view (Slice 3) can import the SAME map for any
// client-side fallback rendering without pulling anything React-shaped along.

// BK-264 (Slice 4) — `bug.assigned` / `bug.reassigned` / `bug.status_changed`
// carry a `{assignee}` / `{status}` placeholder: the ONE fragment a static
// string cannot express (WHO the defect went to, WHICH status it moved to).
// `resolveActionLabel` below is what fills it in. `bug.unassigned` needs no
// placeholder — the AC's literal wording never names the previous assignee.
export const ACTION_LABELS: Record<ActivityAction, string> = {
  'module.renamed': 'renamed a module',
  'module.description_updated': 'updated a module description',
  'module.moved': 'moved a module',
  'module.archived': 'archived a module',
  'module.restored': 'restored a module',
  'module.duplicated': 'duplicated a module',
  'user_story.restored': 'restored a user story',
  'user_story.moved': 'moved a user story',
  'atc.created': 'created an ATC',
  'atc.updated': 'edited an ATC',
  'atc.archived': 'archived an ATC',
  'atc.restored': 'restored an ATC',
  'test.created': 'created a Test',
  'run.finished': 'finished a run',
  'run.aborted': 'aborted a run',
  'bug.assigned': 'assigned this defect to {assignee}',
  'bug.reassigned': 'assigned this defect to {assignee}',
  'bug.unassigned': 'unassigned this defect',
  'bug.status_changed': 'moved this defect to {status}',
  'export.requested': 'requested a workspace data export',
  'export.downloaded': 'downloaded the workspace data export',
  'member.removed': 'removed a teammate',
  'jira_connection.connected': 'connected Jira',
  'jira_connection.changed': 'changed the Jira connection',
  'jira_connection.disconnected': 'disconnected Jira',
  'bug.corrected': 'corrected this defect',
  'bug.archived': 'archived this defect',
  'bug.restored': 'restored this defect',
  'milestone.archived': 'archived a milestone',
  'milestone.restored': 'restored a milestone',
  'test_plan.archived': 'archived a test plan',
  'test_plan.restored': 'restored a test plan',
  'test.renamed': 'renamed a Test',
  'test.archived': 'archived a Test',
  'test.restored': 'restored a Test',
  'member.role_changed': 'changed a teammate\'s role',
  'test.automation_status_changed': 'changed a Test\'s automation status',
  'workspace.plan_upgraded': 'upgraded the workspace plan',
  'workspace.plan_downgraded': 'downgraded the workspace plan',
  'workspace.subscription_cancel_scheduled': 'scheduled the subscription cancellation',
  'workspace.subscription_resumed': 'resumed the subscription',
  'workspace.payment_failed': 'could not collect a payment',
  'workspace.payment_recovered': 'recovered the failed payment',
  'workspace.payment_method_updated': 'updated the payment method',
};

// R1 backstop (implementation-plan.md Risk R1 — allowlist/label-map drift):
// every action ACTIVITY_ALLOWED_ACTIONS lists must resolve to a label, and
// vice versa. `labels.test.ts` asserts this holds; this helper is what that
// test (and any future direct-caller backstop) calls.
export function isKnownActivityAction(action: string): action is ActivityAction {
  return (ACTIVITY_ALLOWED_ACTIONS as readonly string[]).includes(action);
}

// Neutral fallback for an assignee this feed could not resolve to an email
// (departed member, or the batch resolver's response was incomplete) —
// mirrors `lib/activity/view.ts`'s `resolveActorLabel` fallback for the SAME
// reason (AC1 1.4's "safe fallback, never a raw uuid or blank string"), kept
// as its own literal here rather than importing view.ts, which is this
// feed's CLIENT-side module — labels.ts stays server/client-neutral.
const UNRESOLVED_ASSIGNEE_LABEL = 'a workspace member';

// Human-readable status text for `bug.status_changed`'s `{status}` slot
// (acceptance-criteria.md: "moved this defect to in progress", not
// "in_progress"). `closed` never reaches this map — resolveActionLabel
// special-cases it before the lookup (see below).
const BUG_STATUS_DISPLAY: Record<string, string> = {
  open: 'open',
  in_progress: 'in progress',
  resolved: 'resolved',
};

export interface ResolveActionLabelParams {
  action: string
  payload: Record<string, unknown>
  // The assignee's email, ALREADY resolved by the caller through the same
  // ADR-0011 `bunkai_resolve_activity_actors` batch `buildActivityItem` uses
  // for the actor column (`app/api/v1/activity/response.ts`) — this function
  // never resolves an id itself, so there is only ever the one resolver.
  assigneeEmail: string | null
}

// BK-264 (Slice 4) — action_label for the activity feed. For every action
// this repo already knew (the original 8), this is exactly
// `ACTION_LABELS[action]`, unchanged. The 4 Bug-triage actions fill their
// `{assignee}` / `{status}` placeholder from `payload` + the caller-resolved
// `assigneeEmail`; `status: 'closed'` is special-cased to the AC's literal
// "closed this defect" (acceptance-criteria.md — the ONE status this feed
// does not phrase as a move, unlike every other transition's "moved this
// defect to <status>"). An action absent from `ACTION_LABELS` (should not
// happen for anything ACTIVITY_ALLOWED_ACTIONS lists — R1 backstop) falls
// back to the raw action string, matching `buildActivityItem`'s previous
// `ACTION_LABELS[action] ?? action` behavior.
export function resolveActionLabel({ action, payload, assigneeEmail }: ResolveActionLabelParams): string {
  const template = ACTION_LABELS[action as ActivityAction] as string | undefined;
  if (template === undefined) {
    return action;
  }

  if (action === 'bug.status_changed') {
    if (payload.status === 'closed') {
      return 'closed this defect';
    }
    const status = typeof payload.status === 'string' ? payload.status : null;
    const displayStatus = status !== null ? (BUG_STATUS_DISPLAY[status] ?? status) : 'an unknown status';
    return template.replace('{status}', displayStatus);
  }

  if (action === 'test.renamed') {
    const from = typeof payload.old_title === 'string' ? payload.old_title : null;
    const to = typeof payload.new_title === 'string' ? payload.new_title : null;
    return from !== null && to !== null ? `${template}: "${from}" → "${to}"` : template;
  }

  if (action === 'bug.corrected') {
    const changes = describeBugCorrection(payload);
    return changes ? `${template}: ${changes}` : template;
  }

  if (action === 'bug.assigned' || action === 'bug.reassigned') {
    return template.replace('{assignee}', assigneeEmail ?? UNRESOLVED_ASSIGNEE_LABEL);
  }

  return template;
}

// BK-1835 (AI Product Owner P6) — the changed fields of a `bug.corrected`
// entry, in a fixed order: title and severity with their previous and new
// value, description and steps by name only (their free text stays out of
// the feed, migration 0129's projection never sends it).
const CORRECTED_FIELD_ORDER = ['title', 'severity', 'description', 'steps_to_reproduce'] as const;

function describeBugCorrection(payload: Record<string, unknown>): string {
  const changed = Array.isArray(payload.changed_fields)
    ? new Set(payload.changed_fields.filter((f): f is string => typeof f === 'string'))
    : new Set<string>();
  const parts: string[] = [];
  for (const field of CORRECTED_FIELD_ORDER) {
    if (!changed.has(field)) {
      continue;
    }
    if (field === 'title') {
      const pair = readPair(payload.title_change);
      parts.push(pair ? `title "${pair.from}" → "${pair.to}"` : 'title');
    }
    else if (field === 'severity') {
      const pair = readPair(payload.severity_change);
      parts.push(pair ? `severity ${pair.from} → ${pair.to}` : 'severity');
    }
    else if (field === 'description') {
      parts.push('description');
    }
    else {
      parts.push('steps to reproduce');
    }
  }
  return parts.join(', ');
}

function readPair(value: unknown): { from: string, to: string } | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { from, to } = value as { from?: unknown, to?: unknown };
  return typeof from === 'string' && typeof to === 'string' ? { from, to } : null;
}
