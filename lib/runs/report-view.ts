// BK-38 — Project Run Report view-state logic: framework-agnostic, pure
// functions only. All I/O stays in `runs/page.tsx` (server) and
// `ProjectRunsReportView` (client); this file is what makes the branch
// selection, the empty-state copy, and the filter-summary text unit-testable
// without a browser or a live DB. Mirrors `lib/runs/history-view.ts`'s
// `resolveRunHistoryViewState` pattern (BK-37, the same pattern one story
// earlier), but branches on FOUR independent filter axes instead of BK-37's
// single `outcome !== null` check — see `hasActiveReportFilters` below.

import type { RunModeFilter } from '@lib/runs/run-mode';

export type ReportViewState = 'error' | 'empty-no-runs' | 'empty-no-automated' | 'empty-no-match' | 'rows';

// BK-225 — filter-invariant project context the RPC returns beside the page:
// does the Project have any Run at all, and any automated one.
export interface ReportScope {
  has_runs: boolean
  has_automated: boolean
}

interface ResolveReportViewStateParams {
  // FIRST-PAGE failure only. A failed "load older" is NOT an input here, same
  // split as `resolveRunHistoryViewState`: it must leave the rows mounted and
  // report inline at the load-older control, so the caller keeps it in its
  // own state and never routes it through this resolver.
  error: boolean
  rowCount: number
  // True when ANY of date/module/status/executor is set. Unlike BK-37 (a
  // single `outcome` value), BK-38 has four independent filter axes, so the
  // "is a filter active at all" question needs its own boolean rather than a
  // single nullable value.
  hasActiveFilters: boolean
  // BK-225 — Mode control state + project context. Optional: absent context
  // keeps the BK-38 behavior exactly.
  modeFilter?: RunModeFilter
  scope?: ReportScope | null
}

// Branch selection for the four mutually exclusive blocks. A first-page error
// wins over everything (a failed first query also resolves to zero rows, and
// rendering "no runs" on a broken request would be a lie). With rows, the
// filters are irrelevant. Without rows, the project-level `scope` decides
// first when it is known: a Project with no run at all is ATC-06 ("no runs
// yet for this Project") under any Mode or filter (BK-1991). Otherwise ACTIVE
// FILTERS are what separates ATC-06 from ATC-03 ("no match for the current
// filter combination"), with the automated empty state between them for
// Mode = Automated on a Project that has runs but no automated one.
export function resolveReportViewState({ error, rowCount, hasActiveFilters, modeFilter, scope }: ResolveReportViewStateParams): ReportViewState {
  if (error) {
    return 'error';
  }
  if (rowCount > 0) {
    return 'rows';
  }
  // BK-225 / BK-1991: the project-level scope decides before the filters do.
  // A Project with no run at all shows the first-use state whatever the Mode
  // and whatever other filter is set (4.4, ruled 2026-10-25): `has_runs` is
  // filter-invariant, so no filter can be what hides a run. The automated
  // empty state is PROJECT-level too — only when Mode = Automated and runs
  // exist but none is automated. When automated runs exist but other filters
  // exclude them, the generic no-match state wins (4.3).
  if (scope) {
    if (!scope.has_runs) {
      return 'empty-no-runs';
    }
    if (modeFilter === 'automated' && !scope.has_automated) {
      return 'empty-no-automated';
    }
  }
  return hasActiveFilters ? 'empty-no-match' : 'empty-no-runs';
}

// The filter shape both the empty-state resolver and the summary helpers
// below read from. `status`/`executor` are arrays (multi-select, unlike
// BK-37's single-select `outcome`) — a non-empty array counts as "this axis
// is active" the same way a non-null date or module id does.
export interface ReportFilterState {
  dateFrom: string | null
  dateTo: string | null
  moduleId: string | null
  status: readonly string[]
  executor: readonly string[]
  branch: string | null
}

export const EMPTY_REPORT_FILTERS: ReportFilterState = {
  dateFrom: null,
  dateTo: null,
  moduleId: null,
  status: [],
  executor: [],
  branch: null,
};

export function reportFilterParams(filters: ReportFilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.dateFrom !== null) { params.set('date_from', filters.dateFrom); }
  if (filters.dateTo !== null) { params.set('date_to', filters.dateTo); }
  if (filters.moduleId !== null) { params.set('module_id', filters.moduleId); }
  for (const status of filters.status) { params.append('status', status); }
  for (const executor of filters.executor) { params.append('executor', executor); }
  if (filters.branch !== null) { params.set('branch', filters.branch); }
  return params;
}

// The four INDEPENDENT axes named in the implementation plan's UI-1 task: the
// whole date range counts as ONE axis (either bound being set means "the date
// axis is active"), not two. This is the boolean `resolveReportViewState`
// consumes — see `activeReportFilterCount` below for the mockup's own
// five-chip tally, which is a DIFFERENT count used only for display copy.
export function hasActiveReportFilters(filters: ReportFilterState): boolean {
  return (
    filters.dateFrom !== null
    || filters.dateTo !== null
    || filters.moduleId !== null
    || filters.status.length > 0
    || filters.executor.length > 0
    || filters.branch !== null
  );
}

// Mirrors the mockup's own `active` counter verbatim (test-runs-index.html's
// `render()`): `date_from` and `date_to` count as two INDEPENDENT chips, so a
// caller with both bounds set sees "2 filters active" for the date range
// alone. Feeds the table-foot copy ("runs 1-N * N filters active"), not the
// view-state branch above.
export function activeReportFilterCount(filters: ReportFilterState): number {
  return (
    (filters.dateFrom !== null ? 1 : 0)
    + (filters.dateTo !== null ? 1 : 0)
    + (filters.moduleId !== null ? 1 : 0)
    + (filters.status.length > 0 ? 1 : 0)
    + (filters.executor.length > 0 ? 1 : 0)
    + (filters.branch !== null ? 1 : 0)
  );
}

// The table-foot line (mirrors the mockup's `#table-foot` / BK-37's `footText`
// convention): "runs 1-N * N filters active" when at least one axis is set,
// "runs 1-N * sorted by last activity" otherwise.
export function reportTableFootText(rowCount: number, filters: ReportFilterState): string {
  const activeCount = activeReportFilterCount(filters);
  const suffix = activeCount > 0
    ? `${activeCount} filter${activeCount > 1 ? 's' : ''} active`
    : 'sorted by last activity ↓';
  return `runs 1–${rowCount} · ${suffix}`;
}

// Two PO-contracted, DISTINCT empty states (Key Contract Decision's "No Runs
// and no matching filters use distinct empty states"). Both title strings are
// the mockup's own `.state-empty .t` text verbatim (`test-runs-index.html`).
// The no-match description is the mockup's generic, non-interpolated variant
// (`#live-empty .d`) — the one bound to the live/interactive state, not the
// states-strip's illustrative "Nothing in MOD-021..." variant, which requires
// per-filter interpolation the component does not attempt. The no-runs
// description has no literal string anywhere in the mockup or the story (the
// mockup's states strip never draws this state) — authored here, once, so the
// component and its tests share a single source, the same way
// `RUN_HISTORY_EMPTY_NEVER_RUN` is BK-37's single source for its own copy.
export const REPORT_EMPTY_NO_RUNS_TITLE = 'No runs yet for this Project';
export const REPORT_EMPTY_NO_RUNS_DESCRIPTION
  = 'This Project has no recorded runs yet. Once the first run starts, it will appear here.';

export const REPORT_EMPTY_NO_MATCH_TITLE = 'No runs match these filters';
export const REPORT_EMPTY_NO_MATCH_DESCRIPTION
  = 'The combination you applied matches nothing in this project. Totals above show zero — that is a valid result, not an error.';

export const REPORT_EMPTY_NO_AUTOMATED_TITLE = 'No automated runs reported yet';
export const REPORT_EMPTY_NO_AUTOMATED_DESCRIPTION
  = 'Automated runs appear here when an agent executes a Test through the Bunkai API or a CI pipeline reports a run. Manual sessions stay under the Manual mode.';
export const REPORT_API_DOCS_HREF = '/api/docs';
export const REPORT_API_DOCS_LABEL = 'How runs are reported';

export interface ReportEmptyStateCopy {
  title: string
  description: string
}

// One lookup so the component and its tests never risk the two states
// silently converging on the same sentence (mirrors BK-37's
// `runHistoryNoMatchMessage`, minus the outcome interpolation this feature
// doesn't need).
export function reportNoMatchBranchDescription(branch: string): string {
  return `No run on branch "${branch}" matches the filters you applied. The branch must match exactly, including upper and lower case.`;
}

export function resolveReportEmptyStateCopy(state: 'empty-no-runs' | 'empty-no-automated' | 'empty-no-match', branch: string | null = null): ReportEmptyStateCopy {
  if (state === 'empty-no-match' && branch !== null) {
    return { title: REPORT_EMPTY_NO_MATCH_TITLE, description: reportNoMatchBranchDescription(branch) };
  }
  if (state === 'empty-no-automated') {
    return { title: REPORT_EMPTY_NO_AUTOMATED_TITLE, description: REPORT_EMPTY_NO_AUTOMATED_DESCRIPTION };
  }
  return state === 'empty-no-runs'
    ? { title: REPORT_EMPTY_NO_RUNS_TITLE, description: REPORT_EMPTY_NO_RUNS_DESCRIPTION }
    : { title: REPORT_EMPTY_NO_MATCH_TITLE, description: REPORT_EMPTY_NO_MATCH_DESCRIPTION };
}

// The totals-strip scope line. The mockup's own version reads "N of M runs in
// current scope", where M is the SIZE OF ITS STATIC DEMO DATASET (15 rows) --
// a number the real API never returns: `GET .../runs/report` responds with
// `{ items, totals: { passed, failed }, next_cursor }` and no total-row-count
// field (confirmed against the committed route + RPC, not assumed). Rendering
// a fabricated "of M" would mean inventing a number the server never sent, so
// this adapts the same INFORMATION the mockup's line carries (how much of the
// current scope is on screen) using only what is actually known: how many
// rows are loaded, and whether the keyset cursor says more exist.
export function reportScopeLabel(loadedCount: number, hasMore: boolean): string {
  const noun = loadedCount === 1 ? 'run' : 'runs';
  return hasMore
    ? `${loadedCount} ${noun} loaded in current scope · more available`
    : `${loadedCount} ${noun} in current scope`;
}
