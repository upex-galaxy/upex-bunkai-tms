'use client';

import type { BugsListItemResponse, BugsListPageResponse } from '@app/api/v1/bugs/list-response';
import type { BugRecord } from '@components/bugs/BugFormDialog';
import type { BugBulkChange, BugBulkEditReport } from '@lib/bugs/bulk-edit';
import type { BugSeverity, BugStatus } from '@lib/bugs/constants';
import type { BugsListFilters } from '@lib/bugs/filter-params';
import type { BugAggregates } from '@lib/bugs/list-view';
import type { SavedViewState } from '@lib/saved-views/state';
import type { ReactNode } from 'react';
import { BugBulkEditBar } from '@components/bugs/BugBulkEditBar';
import { BugBulkEditOverlay } from '@components/bugs/BugBulkEditDialog';
import { BugFormDialog } from '@components/bugs/BugFormDialog';
import { BugsHeatmapView } from '@components/bugs/BugsHeatmapView';
import { SavedViewsMenu } from '@components/saved-views/SavedViewsMenu';
import { Button } from '@components/ui/button';
import { Card } from '@components/ui/card';
import { Select } from '@components/ui/select';
import { refusedBugIds } from '@lib/bugs/bulk-edit';
import {
  BUG_SEVERITY_LABEL,
  BUG_SEVERITY_VALUES,
  BUG_STATUS_VALUES,
  BUGS_LIST_PAGE_SIZE,
} from '@lib/bugs/constants';
import { bugsFiltersDiffer, bugsFiltersFromSearchParams, bugsFiltersFromState, bugsStateFromFilters, EMPTY_BUGS_FILTERS } from '@lib/bugs/filter-params';
import {
  assigneeMemberLabels,
  BUG_LIST_EMPTY_DESCRIPTION,
  BUG_LIST_EMPTY_TITLE,
  formatBugListRow,
} from '@lib/bugs/list-view';
import { mergeStateIntoParams } from '@lib/saved-views/state';
import { cn } from '@lib/utils';
import { ArrowDown, ArrowRight, Bug, Grid3x3, Inbox, List as ListIcon, ListX, RefreshCw, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

// BK-41 Slice 3 — the List view of `bug-reports-index.html` on the existing
// `/projects/[projectSlug]/bugs` route (BK-40's bare list gets its own
// module/status/severity filter strip, a live severity/status counts panel,
// keyset "load more" pagination, and a second, distinct empty state — see
// business-rules.md ("counts always reflect the currently applied filters"
// / "an explicit empty state is shown") and AC-7. The Heatmap view toggle
// (BK-42, `BugsHeatmapView.tsx`) is the second selectable view of this SAME
// screen (master-design-plan §4.6 build-order note) — this component now
// owns the view switch itself and renders either half.
//
// Structural precedent: `RunHistoryView.tsx`'s filter+load-older+two-empty-
// states shape, generalized from RunHistoryView's single-select `outcome`
// to two independently multi-select fields (status, severity) plus a
// module scope — Decision 6's OR-within-field/AND-across-fields contract.
// BK-443 — the filters ARE mirrored in the address (`module`, `status`,
// `severity`), the convention Traceability and Run history already follow, so a
// reload or a link renders the same narrowed list and a saved view can restore
// into it. A filter change still re-queries directly from its own click
// handler; the address is written with `history.replaceState` (never
// `router.replace`, which would re-render this route's server component for a
// list that refetches through the API anyway), one history entry per visit.

export interface BugsModuleOption {
  id: string
  name: string
  path: string
}

// BK-264 — one active workspace member, for the List view's own Assignee
// picker (server-fetched in `bugs/page.tsx` alongside `modules`, same
// "preload the small fixed option set server-side" shape). `email` is
// nullable — mirrors `BugsListAssignee`'s own shape (`list-response.ts`),
// since the resolver RPC can return a null email for a user row it cannot
// fully resolve.
export interface BugsWorkspaceMemberOption {
  user_id: string
  email: string | null
  role: string
}

interface BugsListViewProps {
  projectId: string
  // BK-337 — the project's slug, needed to build each row's link into the
  // defect detail record (`/projects/{projectSlug}/bugs/{bugId}`). The list
  // itself is keyed by `projectId` throughout (API calls, filters); the slug
  // is ONLY for building these two hrefs.
  projectSlug: string
  modules: BugsModuleOption[]
  // Same member+ (not-viewer) gate as ProjectLayout's own `canCreate` and
  // RunnerView's `canReportBug` — a viewer sees the list read-only, no "New
  // bug" button at all (structurally absent, not merely hidden).
  canCreateBug: boolean
  // BK-264 — every active member of the current workspace, feeding the
  // Assignee picker below. Deliberately NOT filtered to non-viewer roles: the
  // AC requires a clear, distinct rejection message when a viewer is picked
  // (assign RPC's 45313/`assignee_view_only`), which only a real UI attempt
  // can exercise — pre-filtering the options would make that AC unreachable
  // from this screen.
  workspaceMembers: BugsWorkspaceMemberOption[]
  initialPage: BugsListPageResponse
  // BK-443 — the filters the address carried when the server rendered
  // `initialPage`, so the chips and the rows agree on first paint.
  initialFilters?: BugsListFilters
  // Set when the SERVER-side first-page read failed; the client renders the
  // error block with a Retry that re-queries through the API route.
  initialError?: string | null
}

interface ApiErrorBody {
  error?: { message?: string }
}

const FALLBACK_ERROR_MESSAGE = 'Could not load this Project\'s bugs.';

// AC-7 / business-rules.md's second, distinct empty state: filters are
// active and matched zero defects — NOT the same as "this project has never
// had a defect filed" (`BUG_LIST_EMPTY_TITLE`, reused unchanged from BK-40
// below). Copy adapted from the mockup's own `#empty-state`
// (`bug-reports-index.html`), minus its "0 of 22" figure — that number is
// the UNFILTERED project total, which this page never fetches (Decision 6's
// aggregates are always over the FILTERED set only); asserting a number we
// do not have would be worse than omitting it.
const BUGS_LIST_NO_MATCH_TITLE = 'No defects match the current filters';
const BUGS_LIST_NO_MATCH_DESCRIPTION
  = 'The combination of module, status and severity filters excludes every defect in this project. This is a valid result, not an error — clear the filters to see everything again.';

interface FetchBugsParams {
  moduleId: string | null
  statuses: Set<BugStatus>
  severities: Set<BugSeverity>
  cursor: string | null
}

async function fetchBugsPage(
  projectId: string,
  params: FetchBugsParams,
  signal: AbortSignal,
): Promise<{ ok: true, page: BugsListPageResponse } | { ok: false, message: string }> {
  const query = new URLSearchParams({ project_id: projectId, limit: String(BUGS_LIST_PAGE_SIZE) });
  if (params.moduleId !== null) { query.set('module_id', params.moduleId); }
  if (params.statuses.size > 0) { query.set('status', Array.from(params.statuses).join(',')); }
  if (params.severities.size > 0) { query.set('severity', Array.from(params.severities).join(',')); }
  if (params.cursor !== null) { query.set('cursor', params.cursor); }

  const response = await fetch(`/api/v1/bugs?${query}`, { signal });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
    // Server copy is rendered VERBATIM — never rephrased client-side.
    return { ok: false, message: body.error?.message ?? FALLBACK_ERROR_MESSAGE };
  }
  return { ok: true, page: (await response.json()) as BugsListPageResponse };
}

// Status/severity -> the live `.status-chip`/`.dot` `data-status` family
// (`app/globals.css`). Matches the mockup's own `data-tone` values on its
// filter chip-toggles (`bug-reports-index.html`) verbatim, and
// `lib/bugs/list-view.ts`'s internal (non-exported) `BUG_STATUS_TOKEN`/
// `BUG_SEVERITY_TOKEN` maps this file cannot import without widening that
// module's exports beyond this story's own file scope — kept as a local
// duplicate here, same pattern `RunHistoryView.tsx`'s own local
// `STATUS_TOKEN`/`OUTCOME_DOT_CLASS` maps already establish for a sibling
// list view.
export const STATUS_FILTER_TONE: Record<BugStatus, string> = {
  open: 'fail',
  in_progress: 'running',
  resolved: 'pass',
  closed: 'skipped',
};
export const STATUS_FILTER_LABEL: Record<BugStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};
export const SEVERITY_FILTER_TONE: Record<BugSeverity, string> = {
  P1: 'fail',
  P2: 'blocked',
  P3: 'running',
  P4: 'skipped',
};

// BK-264 — the bugs status lifecycle only ever moves forward one stage at a
// time (`bunkai_transition_bug_status`, migration 0054_bug_assignment_status.
// sql): open -> in_progress -> resolved -> closed, `closed` terminal. Rather
// than a `<select>` that would have to expose (and then disable) the skipped/
// backward options, the control only ever offers the SINGLE valid next
// action — the client enforces the same adjacency the server does, so a
// skip/backward request can never be constructed from this screen in the
// first place.
const NEXT_BUG_STATUS: Record<BugStatus, BugStatus | null> = {
  open: 'in_progress',
  in_progress: 'resolved',
  resolved: 'closed',
  closed: null,
};
const BUG_STATUS_ACTION_LABEL: Record<BugStatus, string> = {
  open: 'Start progress',
  in_progress: 'Mark resolved',
  resolved: 'Close',
  closed: '',
};

interface ToneClasses { text: string, bg: string, border: string, dot: string }
const TONE_CLASSES: Record<string, ToneClasses> = {
  fail: { text: 'text-signal-fail', bg: 'bg-signal-fail-bg', border: 'border-signal-fail', dot: 'bg-signal-fail' },
  blocked: { text: 'text-signal-blocked', bg: 'bg-signal-blocked-bg', border: 'border-signal-blocked', dot: 'bg-signal-blocked' },
  running: { text: 'text-signal-running', bg: 'bg-signal-running-bg', border: 'border-signal-running', dot: 'bg-signal-running' },
  pass: { text: 'text-signal-pass', bg: 'bg-signal-pass-bg', border: 'border-signal-pass', dot: 'bg-signal-pass' },
  skipped: { text: 'text-signal-skipped', bg: 'bg-signal-skipped-bg', border: 'border-signal-skipped', dot: 'bg-signal-skipped' },
};

// One multi-select filter toggle chip — mirrors the mockup's `.chip-toggle`
// (neutral outline idle, tone-colored fill+border when `aria-pressed`).
export function FilterChip({ pressed, tone, label, onClick, testId }: {
  pressed: boolean
  tone: string
  label: ReactNode
  onClick: () => void
  testId: string
}) {
  const toneClasses = TONE_CLASSES[tone];
  return (
    <button
      type="button"
      aria-pressed={pressed}
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-1 border px-2 text-sm font-medium tracking-[0.02em] transition-colors duration-token ease-token',
        pressed
          ? `${toneClasses.border} ${toneClasses.bg} ${toneClasses.text}`
          : 'border-stroke-2 bg-surface-2 text-fg-2 hover:border-stroke-3 hover:bg-surface-4',
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', pressed ? toneClasses.dot : 'bg-fg-3 opacity-60')} />
      {label}
    </button>
  );
}

// One severity/status count pill in the aggregates panel — mirrors the
// mockup's `.count-chip` (dimmed at `count === 0`, same tone family as the
// matching filter chip / table row badge).
export function CountChip({ tone, label, count, testId }: { tone: string, label: ReactNode, count: number, testId: string }) {
  const toneClasses = TONE_CLASSES[tone];
  return (
    <span
      data-testid={testId}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-1 border px-2 py-0.5 text-sm font-medium tracking-[0.02em]',
        toneClasses.border,
        toneClasses.bg,
        toneClasses.text,
        count === 0 && 'opacity-60',
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', toneClasses.dot)} />
      {label}
      <span className="font-mono font-semibold">{count}</span>
    </span>
  );
}

type BugsListViewState = 'error' | 'empty-never' | 'empty-no-match' | 'rows';

// Branch selection for the four mutually exclusive blocks, mirroring
// `resolveRunHistoryViewState`'s shape: a first-page error wins over
// everything; with rows the filter state is irrelevant; without rows,
// whether ANY filter (module/status/severity) is active is what separates
// "this project has no defects at all" from "this combination excludes
// everything" (AC-7 / business-rules.md).
function resolveBugsListViewState(params: { error: boolean, rowCount: number, filtersActive: boolean }): BugsListViewState {
  if (params.error) { return 'error'; }
  if (params.rowCount > 0) { return 'rows'; }
  return params.filtersActive ? 'empty-no-match' : 'empty-never';
}

type BugsScreenView = 'list' | 'heatmap';

export function BugsListView({ projectId, projectSlug, modules, canCreateBug, workspaceMembers, initialPage, initialFilters = EMPTY_BUGS_FILTERS, initialError = null }: BugsListViewProps) {
  // BK-1557 — readable, unique picker labels (never a raw user id).
  const memberLabels = useMemo(() => assigneeMemberLabels(workspaceMembers), [workspaceMembers]);
  // BK-264 — assign/status-transition are gated by the SAME member+
  // (not-viewer) permission `canCreateBug` already represents (both mutations
  // require the identical write-role RPCs a viewer always fails), so no
  // second permission concept is introduced — just a name that reads
  // correctly at each call site below.
  const canManageBugs = canCreateBug;

  // BK-42 — the screen's own List/Heatmap view switch (master-design-plan
  // §4.6). Not persisted/URL-synced — no deep-link requirement in either
  // story's scope. (BK-443 gave the List half's filters an address; this
  // toggle is not a filter and stays out of it.)
  const [view, setView] = useState<BugsScreenView>('list');
  const [items, setItems] = useState<BugsListItemResponse[]>(initialPage.data);
  const [aggregates, setAggregates] = useState<BugAggregates>(initialPage.aggregates);
  const [cursor, setCursor] = useState<string | null>(initialPage.next_cursor);

  // BK-264 — per-row assign / status-advance state. Keyed by bug id (NOT a
  // single shared field) so one row's in-flight request or error never
  // clobbers a sibling row's — mirrors the append-error/first-page-error
  // split already established above, scaled down to per-row granularity.
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [assignErrorById, setAssignErrorById] = useState<Record<string, string>>({});
  const [transitioningId, setTransitioningId] = useState<string | null>(null);
  const [transitionErrorById, setTransitionErrorById] = useState<Record<string, string>>({});

  const [moduleId, setModuleId] = useState<string | null>(initialFilters.moduleId);
  const [statuses, setStatuses] = useState<Set<BugStatus>>(new Set(initialFilters.statuses));
  const [severities, setSeverities] = useState<Set<BugSeverity>>(new Set(initialFilters.severities));

  // First-page error (whole-panel block) vs. append error (inline, load-more
  // control only) — same split as RunHistoryView/ActivityView: an append
  // failure must never unmount rows already loaded and paid for.
  const [error, setError] = useState<string | null>(initialError);
  const [appendError, setAppendError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  // BK-2098 — the bulk selection, by id, so it outlives filters and paging (P9).
  const [selected, setSelected] = useState<ReadonlyMap<string, { version: number }>>(() => new Map());
  const [bulkChange, setBulkChange] = useState<BugBulkChange | null>(null);

  // At most one request is ever useful: a newer one always supersedes
  // whatever is in flight.
  const inFlight = useRef<AbortController | null>(null);
  const startRequest = () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    return controller;
  };
  useEffect(() => () => inFlight.current?.abort(), []);

  // The foot line doubles as the focus target when the load-more button
  // unmounts under the pointer/keyboard that just activated it, and as the
  // polite live region that narrates the row count (mirrors RunHistoryView).
  const footRef = useRef<HTMLDivElement | null>(null);
  const focusFootAfterAppend = useRef(false);
  useEffect(() => {
    if (focusFootAfterAppend.current && cursor === null) {
      focusFootAfterAppend.current = false;
      footRef.current?.focus({ preventScroll: true });
    }
  }, [cursor]);

  // Replace the whole list with page 1 under the given filters — used by
  // every filter toggle, Reset filters, Retry, and a successful create.
  const runQuery = async (
    params: { moduleId: string | null, statuses: Set<BugStatus>, severities: Set<BugSeverity> },
    controller: AbortController,
  ) => {
    const { signal } = controller;
    setLoading(true);
    setError(null);
    setLoadingOlder(false);
    setAppendError(null);
    try {
      const result = await fetchBugsPage(projectId, { ...params, cursor: null }, signal);
      if (signal.aborted) { return; }
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setItems(result.page.data);
      setAggregates(result.page.aggregates);
      setCursor(result.page.next_cursor);
    }
    catch (err) {
      if (signal.aborted) { return; }
      setError(err instanceof Error ? err.message : FALLBACK_ERROR_MESSAGE);
    }
    finally {
      if (inFlight.current === controller) {
        setLoading(false);
      }
    }
  };

  // BK-443 — mirror the filters into the address, keeping every foreign param.
  const syncFilterUrl = (filters: BugsListFilters) => {
    const params = mergeStateIntoParams('bugs', new URLSearchParams(window.location.search), bugsStateFromFilters(filters));
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  };

  const applyFilters = (nextModuleId: string | null, nextStatuses: Set<BugStatus>, nextSeverities: Set<BugSeverity>) => {
    setModuleId(nextModuleId);
    setStatuses(nextStatuses);
    setSeverities(nextSeverities);
    syncFilterUrl({ moduleId: nextModuleId, statuses: [...nextStatuses], severities: [...nextSeverities] });
    void runQuery({ moduleId: nextModuleId, statuses: nextStatuses, severities: nextSeverities }, startRequest());
  };

  // BK-443 — opening a saved view replaces the applied filters (business rule 5).
  const applySavedState = (saved: SavedViewState) => {
    const next = bugsFiltersFromState(saved);
    applyFilters(next.moduleId, new Set(next.statuses), new Set(next.severities));
  };

  // BK-443 — reconcile with the address once on mount. Back after opening a bug
  // re-mounts this list from the server props its history entry was rendered
  // with (the unfiltered first page, when the filters were typed in after the
  // page loaded), while `history.replaceState` left the filtered address in
  // place. Without this the chips and rows could disagree with the URL.
  // Mount-only by design, the Traceability pattern.
  useEffect(() => {
    const raw: Record<string, string> = {};
    for (const [key, value] of new URLSearchParams(window.location.search)) {
      if (!Object.hasOwn(raw, key)) { raw[key] = value; }
    }
    const fromAddress = bugsFiltersFromSearchParams(raw, new Set(modules.map(m => m.id)));
    if (bugsFiltersDiffer(fromAddress, initialFilters)) {
      applyFilters(fromAddress.moduleId, new Set(fromAddress.statuses), new Set(fromAddress.severities));
    }
  }, []);

  const toggleStatus = (value: BugStatus) => {
    const next = new Set(statuses);
    next.has(value) ? next.delete(value) : next.add(value);
    applyFilters(moduleId, next, severities);
  };

  const toggleSeverity = (value: BugSeverity) => {
    const next = new Set(severities);
    next.has(value) ? next.delete(value) : next.add(value);
    applyFilters(moduleId, statuses, next);
  };

  const onModuleChange = (value: string) => {
    applyFilters(value === '' ? null : value, statuses, severities);
  };

  const filtersActive = moduleId !== null || statuses.size > 0 || severities.size > 0;

  const resetFilters = () => applyFilters(null, new Set(), new Set());

  const retry = () => {
    void runQuery({ moduleId, statuses, severities }, startRequest());
  };

  // Append the next keyset page BELOW the current rows — the active filters
  // travel with the cursor, which is what makes "filters stay applied across
  // load more" true rather than a client-side illusion (mirrors
  // RunHistoryView's `loadOlder`).
  const loadMore = async () => {
    if (cursor === null || loading || loadingOlder) { return; }
    const controller = startRequest();
    const { signal } = controller;
    setLoadingOlder(true);
    setAppendError(null);
    try {
      const result = await fetchBugsPage(projectId, { moduleId, statuses, severities, cursor }, signal);
      if (signal.aborted) { return; }
      if (!result.ok) {
        setAppendError(result.message);
        return;
      }
      if (result.page.next_cursor === null) {
        focusFootAfterAppend.current = true;
      }
      setItems(current => [...current, ...result.page.data]);
      setAggregates(result.page.aggregates);
      setCursor(result.page.next_cursor);
    }
    catch (err) {
      if (signal.aborted) { return; }
      setAppendError(err instanceof Error ? err.message : FALLBACK_ERROR_MESSAGE);
    }
    finally {
      if (inFlight.current === controller) {
        setLoadingOlder(false);
      }
    }
  };

  // A successful create is proof the read path works, so it clears any
  // stale first-page error — but unlike BK-40's bare list, the new bug is
  // NOT prepended locally: it may not match the active filters, and the
  // aggregates panel (AC-6) would otherwise silently drift out of sync with
  // the server's own count. Re-querying page 1 under the CURRENT filters is
  // the simple, correct fix — one extra round trip, paid once per create.
  const handleCreated = (_bug: BugRecord) => {
    toast.success('Bug filed');
    void runQuery({ moduleId, statuses, severities }, startRequest());
  };

  // BK-264 — assign / reassign / unassign one bug (`POST /api/v1/bugs/{id}/
  // assign`). On success, re-query page 1 under the CURRENT filters — same
  // reasoning as `handleCreated` above: the route only echoes the raw
  // `assignee_user_id` back (no resolved display info, per that route's own
  // contract), and a full re-query is the simplest way to pick up the
  // resolved `assignee` email while keeping the aggregates panel accurate,
  // rather than hand-merging `workspaceMembers` locally. On failure, the rest
  // of the table is left untouched — only THIS row's own error is set, so one
  // bad assignment never blanks the page (unlike the first-page `error`
  // state, which is reserved for a failed LIST read).
  const handleAssign = async (bugId: string, assigneeUserId: string | null) => {
    setAssigningId(bugId);
    setAssignErrorById((prev) => {
      if (!(bugId in prev)) { return prev; }
      const next = { ...prev };
      delete next[bugId];
      return next;
    });
    try {
      const response = await fetch(`/api/v1/bugs/${bugId}/assign`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assignee_user_id: assigneeUserId }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
        // Server copy rendered VERBATIM — same convention as fetchBugsPage/
        // BugFormDialog/RunnerView's handleMarkSubmit. Each of the assign
        // RPC's rejections (not_a_member, assignee_not_workspace_member,
        // assignee_view_only, not_found) already carries its OWN distinct,
        // actionable wording server-side (`lib/bugs/errors.ts`) — this layer
        // never re-derives or branches on `reason` to avoid a second,
        // divergent copy of that mapping.
        setAssignErrorById(prev => ({ ...prev, [bugId]: body.error?.message ?? 'Could not update the assignee.' }));
        return;
      }
      toast.success(assigneeUserId === null ? 'Bug unassigned' : 'Bug assigned');
      void runQuery({ moduleId, statuses, severities }, startRequest());
    }
    catch (err) {
      setAssignErrorById(prev => ({ ...prev, [bugId]: err instanceof Error ? err.message : 'Network error.' }));
    }
    finally {
      setAssigningId(null);
    }
  };

  // BK-264 — advance one bug's status exactly one lifecycle stage
  // (`POST /api/v1/bugs/{id}/status`). The control that calls this only ever
  // offers `NEXT_BUG_STATUS[currentStatus]` (see that map's own comment) —
  // a skip or backward request can never be constructed from this screen, so
  // the 45310/45311 rejections are unreachable from here by construction, not
  // just handled after the fact.
  const handleStatusAdvance = async (bugId: string, nextStatus: BugStatus) => {
    setTransitioningId(bugId);
    setTransitionErrorById((prev) => {
      if (!(bugId in prev)) { return prev; }
      const next = { ...prev };
      delete next[bugId];
      return next;
    });
    try {
      const response = await fetch(`/api/v1/bugs/${bugId}/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
        setTransitionErrorById(prev => ({ ...prev, [bugId]: body.error?.message ?? 'Could not update this bug\'s status.' }));
        return;
      }
      toast.success('Bug status updated');
      void runQuery({ moduleId, statuses, severities }, startRequest());
    }
    catch (err) {
      setTransitionErrorById(prev => ({ ...prev, [bugId]: err instanceof Error ? err.message : 'Network error.' }));
    }
    finally {
      setTransitioningId(null);
    }
  };

  const canSelect = canManageBugs && view === 'list';
  const loadedIds = items.map(item => item.id);
  const loadedSelectedCount = loadedIds.filter(id => selected.has(id)).length;
  const hiddenSelectedCount = selected.size - loadedSelectedCount;
  const headerCheckState: 'none' | 'some' | 'all' = loadedSelectedCount === 0
    ? 'none'
    : loadedSelectedCount === loadedIds.length ? 'all' : 'some';

  const toggleSelected = (item: BugsListItemResponse) => {
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(item.id)) { next.delete(item.id); }
      else { next.set(item.id, { version: item.content_version }); }
      return next;
    });
  };

  const toggleLoaded = () => {
    setSelected((current) => {
      const next = new Map(current);
      if (headerCheckState === 'all') {
        for (const item of items) { next.delete(item.id); }
      }
      else {
        for (const item of items) {
          if (!next.has(item.id)) { next.set(item.id, { version: item.content_version }); }
        }
      }
      return next;
    });
  };

  // The version the user sees now: a reloaded row carries the newer one.
  const bulkItems = [...selected.entries()].map(([id, entry]) => ({
    id,
    version: items.find(item => item.id === id)?.content_version ?? entry.version,
  }));

  const handleBulkWritten = (report: BugBulkEditReport) => {
    const refused = new Set(refusedBugIds(report));
    setSelected(current => new Map([...current].filter(([id]) => refused.has(id))));
    void runQuery({ moduleId, statuses, severities }, startRequest());
  };

  const handleBulkUnknown = () => {
    void runQuery({ moduleId, statuses, severities }, startRequest());
  };

  const rows = items.map(formatBugListRow);
  const state = resolveBugsListViewState({ error: error !== null, rowCount: rows.length, filtersActive });

  const filteredTotal = Object.values(aggregates.by_status).reduce((sum, n) => sum + n, 0);
  const footText = cursor === null
    ? `${items.length} ${items.length === 1 ? 'defect' : 'defects'} loaded · end of list`
    : `${items.length} of ${filteredTotal} defects loaded`;

  const moreIdleLabel = appendError === null ? 'Load more defects' : 'Try again';
  const moreLabel = loadingOlder ? 'Loading…' : moreIdleLabel;

  return (
    <div data-testid="bugs-list-view" className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-[1000px] flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-lg font-semibold text-fg-0">Bug Reports</h1>
            <div className="flex items-center gap-3">
              <div role="group" aria-label="View" className="flex overflow-hidden rounded-2 border border-stroke-2">
                <button
                  type="button"
                  aria-pressed={view === 'list'}
                  data-testid="bugs-view-list"
                  onClick={() => setView('list')}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 px-3 text-sm font-medium transition-colors duration-token ease-token',
                    view === 'list' ? 'bg-accent text-white' : 'bg-surface-2 text-fg-2 hover:bg-surface-4',
                  )}
                >
                  <ListIcon size={13} />
                  List
                </button>
                <button
                  type="button"
                  aria-pressed={view === 'heatmap'}
                  data-testid="bugs-view-heatmap"
                  onClick={() => setView('heatmap')}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 border-l border-stroke-2 px-3 text-sm font-medium transition-colors duration-token ease-token',
                    view === 'heatmap' ? 'bg-accent text-white' : 'bg-surface-2 text-fg-2 hover:bg-surface-4',
                  )}
                >
                  <Grid3x3 size={13} />
                  Heatmap
                </button>
              </div>
              {canCreateBug && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="bugs-list-new-button"
                  onClick={() => setCreateOpen(true)}
                >
                  <Bug size={11} />
                  New bug
                </Button>
              )}
            </div>
          </div>

          {view === 'heatmap' && <BugsHeatmapView projectId={projectId} />}

          {view === 'list' && (
            <>
              {/* Filter toolbar — module (subtree rollup, server-side), status and
              severity (both multi-select, OR-within-field / AND-across-fields
              per Decision 6). Mirrors the mockup's `.toolbar` grouping. */}
              <div
                data-testid="bugs-list-toolbar"
                className="flex flex-wrap items-end gap-4 rounded-3 border border-stroke-2 bg-surface-2 p-3 shadow-card"
              >
                <label className="flex flex-col gap-1.5">
                  <span className="text-2xs font-semibold uppercase tracking-[0.04em] text-fg-2">Module</span>
                  <Select
                    data-testid="bugs-list-module-filter"
                    value={moduleId ?? ''}
                    onChange={e => onModuleChange(e.target.value)}
                    className="min-w-[220px]"
                  >
                    <option value="">All modules</option>
                    {modules.map(m => (
                      <option key={m.id} value={m.id}>{m.path}</option>
                    ))}
                  </Select>
                  <span className="text-2xs text-fg-3">Includes all nested sub-modules</span>
                </label>

                <div className="flex flex-col gap-1.5">
                  <span id="bugs-status-filter-label" className="text-2xs font-semibold uppercase tracking-[0.04em] text-fg-2">Status</span>
                  <div role="group" aria-labelledby="bugs-status-filter-label" className="flex flex-wrap gap-1.5">
                    {BUG_STATUS_VALUES.map(value => (
                      <FilterChip
                        key={value}
                        pressed={statuses.has(value)}
                        tone={STATUS_FILTER_TONE[value]}
                        label={STATUS_FILTER_LABEL[value]}
                        onClick={() => toggleStatus(value)}
                        testId={`bugs-list-filter-status-${value}`}
                      />
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span id="bugs-severity-filter-label" className="text-2xs font-semibold uppercase tracking-[0.04em] text-fg-2">Severity</span>
                  <div role="group" aria-labelledby="bugs-severity-filter-label" className="flex flex-wrap gap-1.5">
                    {BUG_SEVERITY_VALUES.map(value => (
                      <FilterChip
                        key={value}
                        pressed={severities.has(value)}
                        tone={SEVERITY_FILTER_TONE[value]}
                        label={(
                          <>
                            <span className="font-mono">{value}</span>
                            {' '}
                            {BUG_SEVERITY_LABEL[value]}
                          </>
                        )}
                        onClick={() => toggleSeverity(value)}
                        testId={`bugs-list-filter-severity-${value}`}
                      />
                    ))}
                  </div>
                </div>

                <div className="ml-auto flex items-center gap-2">
                  <SavedViewsMenu
                    projectId={projectId}
                    kind="bugs"
                    currentState={bugsStateFromFilters({ moduleId, statuses: [...statuses], severities: [...severities] })}
                    onApply={applySavedState}
                    moduleIds={new Set(modules.map(m => m.id))}
                  />
                  {filtersActive && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="bugs-list-reset-filters"
                      onClick={resetFilters}
                    >
                      <X size={12} />
                      Reset filters
                    </Button>
                  )}
                </div>
              </div>

              {/* Counts panel — severity/status breakdown over the FULL filtered
              set (AC-6), not just the page currently loaded. Shown for every
              non-error state so a genuine "everything is zero" reads exactly
              as informative as a populated one. */}
              {state !== 'error' && (
                <div
                  data-testid="bugs-list-counts"
                  aria-live="polite"
                  className="flex flex-wrap items-center gap-3 text-sm"
                >
                  <span className="font-mono text-fg-0">{filteredTotal}</span>
                  <span className="text-fg-2">{filteredTotal === 1 ? 'defect in view' : 'defects in view'}</span>
                  <span className="mx-1 h-3.5 w-px bg-stroke-2" aria-hidden="true" />
                  <span className="text-fg-2">Severity</span>
                  {BUG_SEVERITY_VALUES.map(value => (
                    <CountChip
                      key={value}
                      tone={SEVERITY_FILTER_TONE[value]}
                      label={value}
                      count={aggregates.by_severity[value]}
                      testId={`bugs-list-count-severity-${value}`}
                    />
                  ))}
                  <span className="mx-1 h-3.5 w-px bg-stroke-2" aria-hidden="true" />
                  <span className="text-fg-2">Status</span>
                  {BUG_STATUS_VALUES.map(value => (
                    <CountChip
                      key={value}
                      tone={STATUS_FILTER_TONE[value]}
                      label={STATUS_FILTER_LABEL[value]}
                      count={aggregates.by_status[value]}
                      testId={`bugs-list-count-status-${value}`}
                    />
                  ))}
                </div>
              )}

              {canSelect && selected.size > 0 && (
                <BugBulkEditBar
                  count={selected.size}
                  hiddenCount={hiddenSelectedCount}
                  onClear={() => setSelected(new Map())}
                  onReview={setBulkChange}
                />
              )}

              <Card className="overflow-hidden">
                {state === 'error' && (
                  <div data-testid="bugs-list-error" className="flex flex-col items-start gap-3 p-4">
                    <p className="text-sm text-fg-2">{error}</p>
                    <Button
                      type="button"
                      size="sm"
                      data-testid="bugs-list-retry"
                      disabled={loading}
                      onClick={retry}
                    >
                      <RefreshCw size={13} />
                      {loading ? 'Retrying…' : 'Retry'}
                    </Button>
                  </div>
                )}

                {state === 'empty-never' && (
                  <div
                    data-testid="bugs-list-empty"
                    className="flex flex-col items-center gap-2 px-4 py-8 text-center"
                  >
                    <ListX size={18} className="text-fg-3" />
                    <span className="text-md font-semibold text-fg-1">{BUG_LIST_EMPTY_TITLE}</span>
                    <span className="max-w-[46ch] text-sm text-fg-3">{BUG_LIST_EMPTY_DESCRIPTION}</span>
                  </div>
                )}

                {state === 'empty-no-match' && (
                  <div
                    data-testid="bugs-list-no-match"
                    className="flex flex-col items-center gap-2 px-4 py-8 text-center"
                  >
                    <Inbox size={18} className="text-fg-3" />
                    <span className="text-md font-semibold text-fg-1">{BUGS_LIST_NO_MATCH_TITLE}</span>
                    <span className="max-w-[46ch] text-sm text-fg-3">{BUGS_LIST_NO_MATCH_DESCRIPTION}</span>
                    <Button
                      type="button"
                      size="sm"
                      data-testid="bugs-list-no-match-clear"
                      className="mt-1"
                      onClick={resetFilters}
                    >
                      <X size={12} />
                      Clear filters
                    </Button>
                  </div>
                )}

                {state === 'rows' && (
                  <>
                    {/* BK-1557 — scroll edge: a fade marks the side with
                        more columns (Run sits past the card at narrow widths). */}
                    <div data-testid="bugs-list-scroll" className="scroll-edge-x">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr>
                            {canSelect && (
                              <th scope="col" className="w-8 border-b border-stroke-2 bg-surface-1 px-3 py-2 text-left">
                                <LoadedRowsCheckbox
                                  state={headerCheckState}
                                  disabled={items.length === 0}
                                  onToggle={toggleLoaded}
                                />
                              </th>
                            )}
                            {['Bug', 'Title', 'Module', 'Severity', 'Status', 'Assignee', 'Run'].map(column => (
                              <th
                                key={column}
                                scope="col"
                                className="whitespace-nowrap border-b border-stroke-2 bg-surface-1 px-3 py-2 text-left text-2xs font-medium uppercase tracking-[0.06em] text-fg-3"
                              >
                                {column}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody
                          data-testid="bugs-list-rows"
                          aria-busy={loading}
                          className={cn('transition-opacity duration-token ease-token', loading && 'opacity-40')}
                        >
                          {items.map((item, rowIndex) => {
                            const row = rows[rowIndex];
                            // BK-264 — the single valid next status, if any
                            // (`closed` is terminal). Only THIS action is
                            // ever offered, so a skip/backward move is never
                            // constructable from this control.
                            const nextStatus = NEXT_BUG_STATUS[row.status as BugStatus] ?? null;
                            return (
                              <tr
                                key={row.id}
                                data-testid={`bugs-list-row-${row.id}`}
                                className="transition-colors duration-token ease-token hover:bg-surface-3"
                              >
                                {canSelect && (
                                  <td className="w-8 border-t border-stroke-1 px-3 py-1.5">
                                    <input
                                      type="checkbox"
                                      data-testid="bugs-list-row-select"
                                      aria-label={`Select ${row.title}`}
                                      checked={selected.has(item.id)}
                                      onChange={() => toggleSelected(item)}
                                      className="size-3.5 cursor-pointer accent-accent"
                                    />
                                  </td>
                                )}
                                <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
                                  {/* BK-337 — the Bug cell opens the defect detail record. */}
                                  <Link
                                    href={`/projects/${projectSlug}/bugs/${row.id}`}
                                    className="font-mono text-xs font-medium text-fg-0 underline decoration-transparent underline-offset-2 transition-colors duration-token ease-token hover:decoration-fg-0"
                                    title={row.id}
                                    data-testid={`bugs-list-row-${row.id}-bug-link`}
                                  >
                                    {row.id.slice(0, 8)}
                                  </Link>
                                </td>
                                <td className="max-w-[280px] truncate border-t border-stroke-1 px-3 py-1.5 text-sm text-fg-1">
                                  {row.title}
                                </td>
                                <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
                                  <span className="font-mono text-xs text-fg-2">{row.modulePath}</span>
                                </td>
                                <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
                                  <span className="status-chip" data-status={row.severityToken}>
                                    <span className="dot" data-status={row.severityToken} />
                                    {row.severity}
                                    {' · '}
                                    {row.severityLabel}
                                  </span>
                                </td>
                                <td className="border-t border-stroke-1 px-3 py-1.5">
                                  <div className="flex flex-col items-start gap-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="status-chip" data-status={row.statusToken}>
                                        <span className="dot" data-status={row.statusToken} />
                                        {row.statusLabel}
                                      </span>
                                      {/* BK-264 — the ONLY interactive status
                                      control on this row: a single forward
                                      action, shown only for a member+ actor
                                      (canManageBugs) and only when the bug
                                      isn't already `closed` (terminal). A
                                      viewer sees the plain chip above with no
                                      popup affordance — structurally
                                      read-only, mirrors master-design-plan
                                      §4.7's BK-227 dropdown-vs-read-only-badge
                                      precedent for a comparable member+/
                                      viewer split. */}
                                      {canManageBugs && nextStatus && (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="sm"
                                          data-testid="bugs-list-status-advance"
                                          disabled={transitioningId === item.id}
                                          onClick={() => { void handleStatusAdvance(item.id, nextStatus); }}
                                        >
                                          <ArrowRight size={11} />
                                          {transitioningId === item.id ? 'Updating…' : BUG_STATUS_ACTION_LABEL[row.status as BugStatus]}
                                        </Button>
                                      )}
                                    </div>
                                    {transitionErrorById[item.id] && (
                                      <p data-testid="bugs-list-status-error" className="max-w-[220px] whitespace-normal text-2xs text-signal-fail">
                                        {transitionErrorById[item.id]}
                                      </p>
                                    )}
                                  </div>
                                </td>
                                <td className="border-t border-stroke-1 px-3 py-1.5">
                                  {canManageBugs
                                    ? (
                                        <div className="flex flex-col items-start gap-1">
                                          <Select
                                            aria-label="Assignee"
                                            data-testid="bugs-list-assignee-select"
                                            value={item.assignee_user_id ?? ''}
                                            disabled={assigningId === item.id}
                                            onChange={(e) => {
                                              void handleAssign(item.id, e.target.value === '' ? null : e.target.value);
                                            }}
                                            size="sm"
                                            className="min-w-[160px] max-w-[220px]"
                                          >
                                            <option value="">Unassigned</option>
                                            {workspaceMembers.map((member, index) => (
                                              <option key={member.user_id} value={member.user_id}>
                                                {memberLabels[index]}
                                              </option>
                                            ))}
                                          </Select>
                                          {assignErrorById[item.id] && (
                                            <p data-testid="bugs-list-assignee-error" className="max-w-[200px] whitespace-normal text-2xs text-signal-fail">
                                              {assignErrorById[item.id]}
                                            </p>
                                          )}
                                        </div>
                                      )
                                    : (
                                        // Structurally read-only for a viewer —
                                        // no select, no popup affordance — same
                                        // "not merely disabled styling" shape
                                        // the status control above uses.
                                        <span data-testid="bugs-list-assignee-readonly" className="text-xs text-fg-2">
                                          {item.assignee ? (item.assignee.email ?? 'Assigned') : 'Unassigned'}
                                        </span>
                                      )}
                                </td>
                                <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
                                  {/* BK-337 (2026-08-10 PO ruling) — the Run cell opens
                                      the SAME defect detail record as the Bug cell, not
                                      the run report page. The Origin panel inside that
                                      record is the one place a reader continues on to
                                      the actual run. A standalone bug (no run_id) has
                                      nothing to link — its "—" stays plain text. */}
                                  {item.run_id
                                    ? (
                                        <Link
                                          href={`/projects/${projectSlug}/bugs/${row.id}`}
                                          className="font-mono text-xs text-fg-2 underline decoration-transparent underline-offset-2 transition-colors duration-token ease-token hover:decoration-fg-2"
                                          data-testid={`bugs-list-row-${row.id}-run-link`}
                                        >
                                          {row.runLinkLabel}
                                        </Link>
                                      )
                                    : <span className="font-mono text-xs text-fg-2">{row.runLinkLabel}</span>}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {(cursor !== null || appendError !== null) && (
                      <div className="flex flex-col items-center gap-2 border-t border-stroke-2 bg-surface-1 px-3 py-2">
                        {appendError !== null && (
                          <p data-testid="bugs-list-append-error" className="text-center text-sm text-fg-2">
                            {appendError}
                          </p>
                        )}
                        {cursor !== null && (
                          <Button
                            type="button"
                            size="sm"
                            data-testid="bugs-list-load-more"
                            disabled={loading || loadingOlder}
                            onClick={() => { void loadMore(); }}
                          >
                            {appendError === null ? <ArrowDown size={12} /> : <RefreshCw size={13} />}
                            {moreLabel}
                          </Button>
                        )}
                      </div>
                    )}

                    <div
                      ref={footRef}
                      tabIndex={-1}
                      aria-live="polite"
                      data-testid="bugs-list-foot"
                      className="flex items-center gap-2 border-t border-stroke-2 bg-surface-1 px-3 py-2 font-mono text-xs text-fg-3 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    >
                      {footText}
                    </div>
                  </>
                )}
              </Card>
            </>
          )}
        </div>
      </div>

      {bulkChange && (
        <BugBulkEditOverlay
          projectId={projectId}
          items={bulkItems}
          change={bulkChange}
          hiddenCount={hiddenSelectedCount}
          onWritten={handleBulkWritten}
          onUnknown={handleBulkUnknown}
          onClose={() => setBulkChange(null)}
        />
      )}

      {createOpen && (
        <BugFormDialog
          open
          onClose={() => setCreateOpen(false)}
          onCreated={handleCreated}
          context={{ mode: 'standalone', projectId, modules }}
          initialTitle=""
          initialSeverity="P3"
          initialStepsToReproduce=""
          initialEvidenceUrls={[]}
        />
      )}
    </div>
  );
}

// BK-2098 — the header checkbox speaks about the LOADED rows only (P9).
function LoadedRowsCheckbox({ state, disabled, onToggle }: { state: 'none' | 'some' | 'all', disabled: boolean, onToggle: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) { ref.current.indeterminate = state === 'some'; }
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      data-testid="bugs-list-select-all"
      aria-label="Select all loaded Bugs"
      checked={state === 'all'}
      disabled={disabled}
      onChange={onToggle}
      className="size-3.5 cursor-pointer accent-accent"
    />
  );
}

// Suspense fallback for `bugs/page.tsx`'s async section, following the
// `RunHistorySkeleton` precedent: a static skeleton not gated by the same
// async read as the real table, so it paints immediately.
export function BugsListSkeleton() {
  return (
    <div
      data-testid="bugs-list-skeleton"
      role="status"
      aria-busy="true"
      aria-label="Loading Bug Reports"
      className="flex flex-1 flex-col overflow-hidden"
    >
      <div className="flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-[1000px] flex-col gap-3" aria-hidden="true">
          <div className="h-7 w-40 animate-status-pulse rounded-2 bg-surface-3" />
          <div className="h-16 w-full animate-status-pulse rounded-3 bg-surface-3" />
          <Card className="flex flex-col gap-2 p-4">
            <div className="h-3 w-full animate-status-pulse rounded-1 bg-surface-3" />
            <div className="h-3 w-5/6 animate-status-pulse rounded-1 bg-surface-3" />
            <div className="h-3 w-4/6 animate-status-pulse rounded-1 bg-surface-3" />
          </Card>
        </div>
      </div>
    </div>
  );
}
