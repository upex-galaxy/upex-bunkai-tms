import { isBillingActivityAction } from '@lib/activity/constants';

// BK-49 — Activity feed view-state logic: framework-agnostic, pure functions
// only. All I/O stays in `activity/page.tsx` (server) and `ActivityView`
// (client); this file is what makes branch selection, the actor fallback, and
// the run-verdict derivation unit-testable without a browser or a live DB.
// Mirrors `lib/runs/history-view.ts` (BK-37), the same pattern one story
// earlier — Activity has no filter axis, so its state machine is the
// three-way reduction RunHistory's four-way one collapses to without a filter.

export type ActivityViewState = 'error' | 'empty' | 'rows';

interface ResolveActivityViewStateParams {
  // FIRST-PAGE failure only. A failed "load older" is NOT an input here: it
  // must leave the rows mounted and report inline at the load-older control
  // (mirrors RunHistoryView's `appendError` / `error` split).
  error: boolean
  rowCount: number
}

// Branch selection for the three mutually exclusive blocks (AC3 3.1 vs 3.2:
// empty must never be mistaken for a read failure, and vice versa).
export function resolveActivityViewState({ error, rowCount }: ResolveActivityViewStateParams): ActivityViewState {
  if (error) {
    return 'error';
  }
  return rowCount > 0 ? 'rows' : 'empty';
}

// AC1 1.4's safe fallback: an unresolvable actor (departed member, or no
// actor on a system-originated row) renders as neutral copy, never a raw
// uuid, blank cell, or crash.
export function resolveActorLabel(actor: { email: string | null }, action?: string): string {
  if (actor.email === null && action !== undefined && isBillingActivityAction(action)) {
    return 'Billing';
  }
  return actor.email ?? 'a workspace member';
}

// `run.finished`'s verdict is the one payload field ACTION_LABELS calls out
// as "shown alongside" the label (lib/activity/labels.ts) rather than folded
// into the label string itself. Narrows the wire payload's `unknown` shape
// defensively — the SQL projection (migration 0045) only ever emits
// 'passed'|'failed'|null, but this function does not trust that from the
// TS side, matching Risk R1's "verify, don't assume" posture for anything
// crossing the RPC boundary.
export function extractRunVerdict(action: string, payload: Record<string, unknown>): 'passed' | 'failed' | null {
  if (action !== 'run.finished') {
    return null;
  }
  const verdict = payload.verdict;
  return verdict === 'passed' || verdict === 'failed' ? verdict : null;
}

// The ONE timestamp formatter for an activity row, wherever that row is
// rendered — `/activity`'s full feed (BK-49) and Home's condensed one
// (BK-260) both call this, so a change to how an event is stamped cannot
// reach one surface and miss the other. Home leans on exactly that: it shows
// a RELATIVE label as a bounded exception to §5 D21(c) and carries this exact
// value alongside it, which is only a real guarantee while there is a single
// implementation to drift from. It lived as two byte-identical private copies
// until BK-260's review; do not re-inline it.
//
// Deterministic UTC by string-slicing rather than `toLocale*`: `/activity` is
// a CLIENT component that still server-renders its first paint, so a
// timezone-dependent format would drift between server and browser and trip a
// hydration mismatch (mirrors run history's `formatRanAt`).
// '2026-07-29T11:52:00+00:00' -> '2026-07-29 11:52'.
export function formatActivityTime(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

// BK-268 — the "affected Tests" line for an `atc.updated` row. Plain text, no
// interactive control (AC 5.3 / 6.1): "No tests affected" for zero; up to 3
// titles; "and N more" for the remainder (the remainder also absorbs Tests
// that no longer resolve — deleted or invisible — so the count stays true).
// A positive count whose titles ALL failed to resolve gets a neutral copy
// instead of a blank or a raw id. Returns null for any other action.
export function formatAffectedTests(action: string, payload: Record<string, unknown>): string | null {
  if (action !== 'atc.updated') {
    return null;
  }
  const count = typeof payload.affected_test_count === 'number' ? payload.affected_test_count : 0;
  if (count <= 0) {
    return 'No tests affected';
  }
  const titles = Array.isArray(payload.affected_tests)
    ? payload.affected_tests
        .map(t => (t as { title?: unknown } | null)?.title)
        .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
    : [];
  if (titles.length === 0) {
    return count === 1 ? '1 affected test is no longer available' : `${count} affected tests are no longer available`;
  }
  const remaining = count - titles.length;
  if (remaining <= 0) {
    return titles.join(', ');
  }
  return `${titles.join(', ')}, and ${remaining} more`;
}
