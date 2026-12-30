'use client';

import type { ReadOnlyAudience } from '@components/billing/ReadOnlyProjectNotice';
import type { AtcListFilters } from '@lib/atcs/list-filters';
import type { ArchivedModuleName } from '@lib/projects/workbench-tree-query';
import type { AddressWriter } from '@lib/saved-views/address-writer';
import type { SavedViewState } from '@lib/saved-views/state';
import type { Atc, ModuleTreeNode } from '@lib/types';
import type { ReactNode } from 'react';
import type { ExplorerEnvironmentItem, ExplorerTestItem } from './project-explorer';
import { EMPTY_ATC_LIST_FILTERS } from '@lib/atcs/list-filters';
import { createAddressWriter, isLinkTarget } from '@lib/saved-views/address-writer';
import { clampSavedViewText } from '@lib/saved-views/constants';
import { stateFromParams } from '@lib/saved-views/state';
import { workbenchFiltersFromState, workbenchStateFromFilters } from '@lib/saved-views/workbench-state';
import { shortSlug } from '@lib/utils';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

// Client state layer for the project workbench (BK-147). The persistent shell
// (project-shell.tsx) and the index page both read this. Tabs are route-driven:
// the ACTIVE tab is derived from the URL, and the open-tab set is ephemeral
// client state that survives child-route navigation because the layout (and
// this provider) stay mounted. Switching projects remounts the provider (the
// shell is keyed by slug), so tabs reset by construction — out of scope to
// persist tabs across sessions/devices.

// How long the workbench waits after the last filter change before it rewrites
// the address.
const ADDRESS_WRITE_DELAY_MS = 250;

export type WorkbenchView = 'tree' | 'table' | 'mindmap';

export type WorkbenchTabKind = 'atc' | 'test' | 'run';

export interface WorkbenchTab {
  kind: WorkbenchTabKind
  id: string
  href: string
  label: string
  layer?: string
  status?: string
  stepCount?: number
}

export type ProjectRow = Atc & { module_path: string };

export interface WorkbenchData {
  projectId: string
  projectSlug: string
  projectName: string
  workspaceName: string
  workspaceId: string
  tree: ModuleTreeNode[]
  archivedModules: ArchivedModuleName[]
  rows: ProjectRow[]
  tests: ExplorerTestItem[]
  // BK-148 — the project's environments, fed to the explorer's Environments group.
  environments: ExplorerEnvironmentItem[]
  canCreate: boolean
  // BK-1619 — true only for a workspace owner / admin (may open Settings > Jira).
  canConfigure?: boolean
  readOnly?: boolean
  readOnlyAudience?: ReadOnlyAudience
  // Member and above, kept on a read-only project: its lock never refuses a DELETE.
  canRemoveEnvironments?: boolean
}

interface WorkbenchContextValue extends WorkbenchData {
  view: WorkbenchView
  setView: (view: WorkbenchView) => void
  openTabs: WorkbenchTab[]
  activeAtcId: string | null
  activeTestId: string | null
  // BK-34 — the active 'run' route's id (null off a run route). Runs are not in
  // the loaded project data, so a run tab's label is supplied lazily by the
  // runner view via `registerRunLabel` once the composed run payload loads.
  activeRunId: string | null
  registerRunLabel: (id: string, label: string) => void
  closeTab: (kind: WorkbenchTabKind, id: string) => void
  // BK-33 — Test tag filter shared between the toolbar control and the explorer
  // Tests group. `testTagFilter` is the active tag (null = no filter); when set,
  // `filteredTestIds` is the id set the explorer scopes the Tests list to
  // (empty array = the tag matches no Test → "No Tests carry this tag").
  testTagFilter: string | null
  filteredTestIds: string[] | null
  setTestTagFilter: (tag: string | null, ids: string[] | null, failed?: boolean) => void
  // BK-1548 — the tag lookup failed (a page answered non-2xx or the network
  // dropped), so the explorer shows an error with Retry instead of reading the
  // empty scope as "No Tests carry this tag". `tagLookupAttempt` bumps on Retry
  // so the toolbar filter re-runs the lookup for the same tag.
  testTagLookupFailed: boolean
  tagLookupAttempt: number
  retryTestTagLookup: () => void
  // BK-399 — the ATC table's technique / priority / layer facets. They live
  // here, not inside AtcTable, so switching workbench views or opening an ATC
  // and coming back does not silently drop the filter the user set. Not
  // URL-synced: no deep-link requirement in scope, matching the same call
  // BugsListView made for its own filters.
  atcFilters: AtcListFilters
  setAtcFilters: (patch: Partial<AtcListFilters>) => void
  resetAtcFilters: () => void
  // BK-443 — the two raw text inputs of the toolbar (ATC search, Test tag) live
  // here, next to `atcFilters`, so a saved view can set them and the address can
  // mirror them. Each toolbar control still owns what it DOES with its text.
  atcQuery: string
  setAtcQuery: (value: string) => void
  tagInput: string
  setTagInput: (value: string) => void
  // BK-443 — every workbench filter as one canonical saved-view state, and the
  // way to make the workbench show a given state (opening a view replaces).
  savedViewState: SavedViewState
  applySavedViewState: (state: SavedViewState) => void
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);

export function useWorkbench(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) { throw new Error('useWorkbench must be used within a WorkbenchProvider'); }
  return ctx;
}

// Returns a tab descriptor for an item that EXISTS in the loaded project data,
// or null. A deleted / invisible item resolves to null so it never spawns a
// stray tab — the route's not-found page renders inside the shell instead.
function findTab(
  rows: ProjectRow[],
  tests: ExplorerTestItem[],
  runLabels: Record<string, string>,
  projectSlug: string,
  kind: WorkbenchTabKind,
  id: string,
): WorkbenchTab | null {
  if (kind === 'atc') {
    const atc = rows.find(r => r.id === id);
    if (!atc) { return null; }
    return {
      kind: 'atc',
      id,
      href: `/projects/${projectSlug}/atcs/${id}`,
      label: shortSlug(atc.slug),
      layer: atc.layer,
      status: atc.status,
    };
  }
  if (kind === 'run') {
    // Runs aren't in the loaded project data — return the tab immediately (so a
    // run route always gets a tab) with a placeholder label that the runner
    // view refines via `registerRunLabel`.
    return {
      kind: 'run',
      id,
      href: `/projects/${projectSlug}/runs/${id}`,
      label: runLabels[id] ?? 'Run',
    };
  }
  const test = tests.find(t => t.id === id);
  if (!test) { return null; }
  return {
    kind: 'test',
    id,
    href: `/projects/${projectSlug}/tests/${id}`,
    label: test.title,
    stepCount: test.step_count,
  };
}

export function WorkbenchProvider({
  children,
  projectId,
  projectSlug,
  projectName,
  workspaceName,
  workspaceId,
  tree,
  archivedModules,
  rows,
  tests,
  environments,
  canCreate,
  canConfigure = false,
  readOnly = false,
  readOnlyAudience = 'other',
  canRemoveEnvironments = false,
}: WorkbenchData & { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams<{ atcId?: string, testId?: string, runId?: string }>();
  const activeAtcId = params.atcId ?? null;
  const activeTestId = params.testId ?? null;
  const activeRunId = params.runId ?? null;

  const [view, setView] = useState<WorkbenchView>('tree');
  // BK-34 — lazy label registry for run tabs. Runs aren't in the loaded project
  // data, so the runner view registers its `test_title` once the composed run
  // payload loads; the tab seeds with a placeholder and refines on registration.
  const [runLabels, setRunLabels] = useState<Record<string, string>>({});
  const registerRunLabel = useCallback(
    (id: string, label: string) =>
      setRunLabels(prev => (prev[id] === label ? prev : { ...prev, [id]: label })),
    [],
  );
  // BK-33 — active tag filter + the matching Test id set (null = no filter).
  const [testTagFilter, setTagFilter] = useState<string | null>(null);
  const [filteredTestIds, setFilteredTestIds] = useState<string[] | null>(null);
  const [testTagLookupFailed, setTestTagLookupFailed] = useState(false);
  const [tagLookupAttempt, setTagLookupAttempt] = useState(0);
  // Stable identity so the toolbar filter's debounced effect can list it as a
  // dependency without re-running every render.
  const setTestTagFilter = useCallback((tag: string | null, ids: string[] | null, failed = false) => {
    setTagFilter(tag);
    setFilteredTestIds(ids);
    setTestTagLookupFailed(failed);
  }, []);
  const retryTestTagLookup = useCallback(() => setTagLookupAttempt(n => n + 1), []);
  // BK-399 — ATC list facets. Stable setter identities so the table can list
  // them as effect/callback dependencies without re-running every render.
  const [atcFilters, setAtcFiltersState] = useState<AtcListFilters>(EMPTY_ATC_LIST_FILTERS);
  const setAtcFilters = useCallback(
    (patch: Partial<AtcListFilters>) => setAtcFiltersState(prev => ({ ...prev, ...patch })),
    [],
  );
  const resetAtcFilters = useCallback(() => setAtcFiltersState(EMPTY_ATC_LIST_FILTERS), []);

  // BK-443 — toolbar text inputs, lifted so they can be saved, restored and
  // mirrored into the address.
  const [atcQuery, setAtcQueryRaw] = useState('');
  const [tagInput, setTagInputRaw] = useState('');
  // Capped at the control, in code points, so a saved view and the address never
  // silently drop the tail of what the member typed.
  const setAtcQuery = useCallback((value: string) => setAtcQueryRaw(clampSavedViewText(value)), []);
  const setTagInput = useCallback((value: string) => setTagInputRaw(clampSavedViewText(value)), []);
  const savedViewState = useMemo(
    () => workbenchStateFromFilters({ atcQuery, tagInput, atcFilters }),
    [atcQuery, tagInput, atcFilters],
  );
  const applySavedViewState = useCallback((state: SavedViewState) => {
    const next = workbenchFiltersFromState(state);
    setAtcQueryRaw(next.atcQuery);
    setTagInputRaw(next.tagInput);
    setAtcFiltersState(next.atcFilters);
  }, []);

  // BK-443 — the project index address mirrors the workbench filters (the
  // convention Traceability and Run history follow). Starts empty (SSR-safe),
  // is hydrated from the address once on mount, and only THEN starts writing:
  // writing first would erase the params it is about to read. Written with
  // `history.replaceState` (one history entry per visit), only on the index
  // route, keeping every foreign param (`?module=` is the Command Palette's).
  const indexHref = `/projects/${projectSlug}`;
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    if (pathname === indexHref) {
      applySavedViewState(stateFromParams('workbench', new URLSearchParams(window.location.search)));
    }
    setHydrated(true);
    // Mount-only by design; a project switch remounts the provider.
  }, []);
  const savedViewKey = JSON.stringify(savedViewState);
  // The pending address write, so a navigation that starts from inside this
  // provider (closing a tab) can cancel it first.
  const addressWriter = useRef<AddressWriter | null>(null);
  useEffect(() => {
    if (!hydrated || pathname !== indexHref) { return; }
    // Debounced: the text filters change at keystroke rate, and one history
    // call per keystroke is wasteful and throttled by browsers. Saving and
    // restoring read the STATE, never the address, so the delay changes nothing
    // about them. A replaceState turns into a router restore that DISCARDS a
    // navigation still pending, so the write is cancelled the moment a link is
    // clicked, when a tab is closed, and on unmount; and the timer re-checks the
    // pathname before it writes (see `address-writer.ts`). A cancelled write is
    // made again by this effect once the member is back on the index route.
    const writer = createAddressWriter({
      delayMs: ADDRESS_WRITE_DELAY_MS,
      indexPath: indexHref,
      location: () => window.location,
      replace: (url) => { window.history.replaceState(null, '', url); },
    });
    addressWriter.current = writer;
    const cancelOnLinkClick = (event: MouseEvent) => {
      if (isLinkTarget(event.target)) { writer.cancel(); }
    };
    document.addEventListener('click', cancelOnLinkClick, true);
    writer.schedule(savedViewState);
    return () => {
      writer.cancel();
      document.removeEventListener('click', cancelOnLinkClick, true);
      if (addressWriter.current === writer) { addressWriter.current = null; }
    };
    // `savedViewKey` stands in for `savedViewState`: the effect re-runs on a change of content.
  }, [hydrated, pathname, indexHref, savedViewKey]);
  const [openTabs, setOpenTabs] = useState<WorkbenchTab[]>(() => {
    const seed = activeAtcId
      ? findTab(rows, tests, runLabels, projectSlug, 'atc', activeAtcId)
      : activeTestId
        ? findTab(rows, tests, runLabels, projectSlug, 'test', activeTestId)
        : activeRunId
          ? findTab(rows, tests, runLabels, projectSlug, 'run', activeRunId)
          : null;
    return seed ? [seed] : [];
  });

  // Visiting a detail route registers it as a tab (dedup) and makes it active.
  useEffect(() => {
    const kind: WorkbenchTabKind | null = activeAtcId
      ? 'atc'
      : activeTestId
        ? 'test'
        : activeRunId
          ? 'run'
          : null;
    const id = activeAtcId ?? activeTestId ?? activeRunId;
    if (!kind || !id) { return; }
    const tab = findTab(rows, tests, runLabels, projectSlug, kind, id);
    if (!tab) { return; } // deleted / invisible item -> no tab; the not-found page shows
    setOpenTabs((prev) => {
      const existing = prev.find(t => t.kind === kind && t.id === id);
      if (!existing) { return [...prev, tab]; }
      // A run tab's label refines when `registerRunLabel` populates `runLabels`
      // — swap in the fresh label if it changed, otherwise keep prev identity.
      if (existing.label !== tab.label) {
        return prev.map(t => (t.kind === kind && t.id === id ? tab : t));
      }
      return prev;
    });
  }, [activeAtcId, activeTestId, activeRunId, rows, tests, runLabels, projectSlug]);

  useEffect(() => {
    setOpenTabs((prev) => {
      const next = prev.map((t) => {
        const status = t.kind === 'atc' ? rows.find(r => r.id === t.id)?.status : undefined;
        return status && status !== t.status ? { ...t, status } : t;
      });
      return next.some((t, i) => t !== prev[i]) ? next : prev;
    });
  }, [rows]);

  const closeTab = useCallback((kind: WorkbenchTabKind, id: string) => {
    const idx = openTabs.findIndex(t => t.kind === kind && t.id === id);
    const next = openTabs.filter(t => !(t.kind === kind && t.id === id));
    setOpenTabs(next);
    // Navigate AFTER computing the next list and OUTSIDE the state updater —
    // calling router.push() inside a setState updater fires during render and
    // triggers "Cannot update Router while rendering WorkbenchProvider".
    const isActive
      = (kind === 'atc' && id === activeAtcId)
        || (kind === 'test' && id === activeTestId)
        || (kind === 'run' && id === activeRunId);
    if (isActive) {
      // A navigation is about to start: drop a pending address write, which
      // would otherwise discard it.
      addressWriter.current?.cancel();
      const neighbour = next[idx] ?? next[idx - 1] ?? null;
      router.push(neighbour ? neighbour.href : `/projects/${projectSlug}`);
    }
  }, [openTabs, activeAtcId, activeTestId, activeRunId, router, projectSlug]);

  // BK-1618 — the value keeps its identity until something it carries changes.
  // As a fresh object on every render, the provider's own mount-time re-render
  // (`setHydrated` above) became a context change. On a full page load React
  // reads a context change above a Suspense boundary it has not hydrated yet as
  // a reason to render that boundary again on the client, while the server copy
  // still waits in React's hidden streaming container: two Tests lists. The
  // same rule holds the auth provider above this one (`auth-context.tsx`).
  const value = useMemo<WorkbenchContextValue>(() => ({
    projectId,
    projectSlug,
    projectName,
    workspaceName,
    workspaceId,
    tree,
    archivedModules,
    rows,
    tests,
    environments,
    canCreate,
    canConfigure,
    readOnly,
    readOnlyAudience,
    canRemoveEnvironments,
    view,
    setView,
    openTabs,
    activeAtcId,
    activeTestId,
    activeRunId,
    registerRunLabel,
    closeTab,
    testTagFilter,
    filteredTestIds,
    setTestTagFilter,
    testTagLookupFailed,
    tagLookupAttempt,
    retryTestTagLookup,
    atcFilters,
    setAtcFilters,
    resetAtcFilters,
    atcQuery,
    setAtcQuery,
    tagInput,
    setTagInput,
    savedViewState,
    applySavedViewState,
  }), [
    projectId,
    projectSlug,
    projectName,
    workspaceName,
    workspaceId,
    tree,
    archivedModules,
    rows,
    tests,
    environments,
    canCreate,
    canConfigure,
    readOnly,
    readOnlyAudience,
    canRemoveEnvironments,
    view,
    openTabs,
    activeAtcId,
    activeTestId,
    activeRunId,
    registerRunLabel,
    closeTab,
    testTagFilter,
    filteredTestIds,
    setTestTagFilter,
    testTagLookupFailed,
    tagLookupAttempt,
    retryTestTagLookup,
    atcFilters,
    setAtcFilters,
    resetAtcFilters,
    atcQuery,
    setAtcQuery,
    tagInput,
    setTagInput,
    savedViewState,
    applySavedViewState,
  ]);

  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>;
}
