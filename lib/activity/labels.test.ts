import { ACTIVITY_ALLOWED_ACTIONS } from '@lib/activity/constants';
import { ACTION_LABELS, isKnownActivityAction, resolveActionLabel } from '@lib/activity/labels';
import { describe, expect, test } from 'bun:test';

// BK-49 — R1 backstop (implementation-plan.md Risk R1: allowlist/label-map
// drift). `ACTION_LABELS` and `ACTIVITY_ALLOWED_ACTIONS` are two
// hand-maintained lists (Decision 2's flagged trade-off); this suite is the
// cross-reference that catches the day they drift apart.

describe('aCTION_LABELS coverage (Risk R1)', () => {
  test('every allowlisted action has a label', () => {
    for (const action of ACTIVITY_ALLOWED_ACTIONS) {
      expect(ACTION_LABELS[action]).toBeDefined();
      expect(typeof ACTION_LABELS[action]).toBe('string');
      expect(ACTION_LABELS[action].length).toBeGreaterThan(0);
    }
  });

  test('the label map carries exactly the allowlisted actions — no orphan, no gap', () => {
    expect(Object.keys(ACTION_LABELS).sort()).toEqual([...ACTIVITY_ALLOWED_ACTIONS].sort());
  });

  test('the exact 25-row table matches implementation-plan.md / BK-264 + BK-508\'s AC verbatim', () => {
    expect(ACTION_LABELS).toEqual({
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
    });
  });
});

describe('isKnownActivityAction', () => {
  test('accepts every allowlisted action', () => {
    for (const action of ACTIVITY_ALLOWED_ACTIONS) {
      expect(isKnownActivityAction(action)).toBe(true);
    }
  });

  test('rejects an excluded write-site action (e.g. test.reordered, out of scope)', () => {
    expect(isKnownActivityAction('test.reordered')).toBe(false);
  });

  test('rejects an unrelated string — bug.filed included: a PRE-EXISTING gap (bunkai_create_bug already emits it), deliberately left out of THIS story\'s allowlist addition', () => {
    expect(isKnownActivityAction('bug.reported')).toBe(false);
    expect(isKnownActivityAction('bug.filed')).toBe(false);
  });
});

// BK-264 (Slice 4) — resolveActionLabel, the dynamic-label generator for the
// 4 new Bug-triage actions. Covers all 5 acceptance-criteria.md scenarios:
// assigned, reassigned, unassigned, status_changed (non-closed), and
// status_changed's closed special-case.
describe('resolveActionLabel — BK-264 Bug-triage actions (acceptance-criteria.md)', () => {
  test('bug.assigned renders the resolved assignee email (AC: "assigned this defect to Sara Iglesias")', () => {
    const label = resolveActionLabel({
      action: 'bug.assigned',
      payload: { previous_assignee_user_id: null, assignee_user_id: 'user-b' },
      assigneeEmail: 'sara.iglesias@example.com',
    });
    expect(label).toBe('assigned this defect to sara.iglesias@example.com');
  });

  test('bug.reassigned renders the SAME "assigned this defect to <assignee>" phrasing as a fresh assignment — acceptance-criteria.md\'s reassignment scenario states no distinct "activity shows" line, so this mirrors the one wording the AC DOES give for "assigned to someone"', () => {
    const label = resolveActionLabel({
      action: 'bug.reassigned',
      payload: { previous_assignee_user_id: 'user-b', assignee_user_id: 'user-c' },
      assigneeEmail: 'elena.vargas@example.com',
    });
    expect(label).toBe('assigned this defect to elena.vargas@example.com');
  });

  test('bug.assigned/reassigned falls back to a neutral phrase when the assignee could not be resolved to an email (never a raw uuid or blank string)', () => {
    const label = resolveActionLabel({
      action: 'bug.assigned',
      payload: { previous_assignee_user_id: null, assignee_user_id: 'user-b' },
      assigneeEmail: null,
    });
    expect(label).toBe('assigned this defect to a workspace member');
  });

  test('bug.unassigned renders "unassigned this defect" verbatim (AC: "Mateo Silva unassigned this defect") — ignores assigneeEmail, since none is shown', () => {
    const label = resolveActionLabel({
      action: 'bug.unassigned',
      payload: { previous_assignee_user_id: 'user-c', assignee_user_id: null },
      assigneeEmail: 'should-not-appear@example.com',
    });
    expect(label).toBe('unassigned this defect');
  });

  test('bug.status_changed renders "moved this defect to <status>" for a non-closed transition (AC: "moved this defect to in progress")', () => {
    const label = resolveActionLabel({
      action: 'bug.status_changed',
      payload: { previous_status: 'open', status: 'in_progress', assignee_user_id: 'user-b' },
      assigneeEmail: null,
    });
    expect(label).toBe('moved this defect to in progress');
  });

  test('bug.status_changed renders "moved this defect to resolved" for the in_progress -> resolved transition', () => {
    const label = resolveActionLabel({
      action: 'bug.status_changed',
      payload: { previous_status: 'in_progress', status: 'resolved', assignee_user_id: 'user-b' },
      assigneeEmail: null,
    });
    expect(label).toBe('moved this defect to resolved');
  });

  test('bug.status_changed to "closed" is special-cased to "closed this defect" — NEVER "moved this defect to closed" (AC: "Elena Vargas closed this defect")', () => {
    const label = resolveActionLabel({
      action: 'bug.status_changed',
      payload: { previous_status: 'resolved', status: 'closed', assignee_user_id: 'user-b' },
      assigneeEmail: null,
    });
    expect(label).toBe('closed this defect');
    expect(label).not.toContain('moved this defect to closed');
  });

  test('an action outside ACTION_LABELS falls back to the raw action string (matches buildActivityItem\'s previous ACTION_LABELS[action] ?? action behavior)', () => {
    const label = resolveActionLabel({ action: 'something.unknown', payload: {}, assigneeEmail: null });
    expect(label).toBe('something.unknown');
  });

  test('a pre-existing static action (e.g. atc.created) is returned unchanged, ignoring payload/assigneeEmail', () => {
    const label = resolveActionLabel({
      action: 'atc.created',
      payload: { title: 'Login succeeds' },
      assigneeEmail: 'should-not-appear@example.com',
    });
    expect(label).toBe('created an ATC');
  });
});

// BK-1835 — `bug.corrected`: one entry, each changed field named, title and
// severity with previous and new value (AI Product Owner P6).
describe('resolveActionLabel — BK-1835 bug.corrected', () => {
  test('severity P3 to P2 reads as a pair (AC-04 "severity changed from P3 to P2")', () => {
    const label = resolveActionLabel({
      action: 'bug.corrected',
      payload: { title: 'Checkout', changed_fields: ['severity'], severity_change: { from: 'P3', to: 'P2' }, title_change: null },
      assigneeEmail: null,
    });
    expect(label).toBe('corrected this defect: severity P3 → P2');
  });

  test('two fields at once are both listed in one label, title first', () => {
    const label = resolveActionLabel({
      action: 'bug.corrected',
      payload: {
        title: 'Checkout button does nothing on the second click',
        changed_fields: ['severity', 'title'],
        title_change: { from: 'Checkout button does nothing', to: 'Checkout button does nothing on the second click' },
        severity_change: { from: 'P3', to: 'P2' },
      },
      assigneeEmail: null,
    });
    expect(label).toBe('corrected this defect: title "Checkout button does nothing" → "Checkout button does nothing on the second click", severity P3 → P2');
  });

  test('description and steps are named without their text', () => {
    const label = resolveActionLabel({
      action: 'bug.corrected',
      payload: { title: 'X', changed_fields: ['description', 'steps_to_reproduce'], title_change: null, severity_change: null },
      assigneeEmail: null,
    });
    expect(label).toBe('corrected this defect: description, steps to reproduce');
  });

  test('a malformed payload falls back to the plain label', () => {
    expect(resolveActionLabel({ action: 'bug.corrected', payload: {}, assigneeEmail: null })).toBe('corrected this defect');
  });
});

// BK-596 — a rename carries the name before and after.
describe('resolveActionLabel — test.renamed', () => {
  test('names the old and the new title', () => {
    const label = resolveActionLabel({ action: 'test.renamed', payload: { old_title: 'Checkout - guest', new_title: 'Checkout - guest, card' }, assigneeEmail: null });
    expect(label).toBe('renamed a Test: "Checkout - guest" → "Checkout - guest, card"');
  });

  test('a malformed payload falls back to the plain label', () => {
    expect(resolveActionLabel({ action: 'test.renamed', payload: {}, assigneeEmail: null })).toBe('renamed a Test');
  });
});
