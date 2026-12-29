'use client';

import type { TestBulkChange } from '@components/tests/TestBulkEditBar';
import type { AutomationStatus } from '@lib/tests/automation-status';
import type { TestBulkEditReport } from '@lib/tests/bulk-edit';
import type { TestListSortColumn } from '@lib/tests/test-list';
import { TestBulkEditBar } from '@components/tests/TestBulkEditBar';
import { TestBulkEditOverlay } from '@components/tests/TestBulkEditDialog';
import { TestsListSkeleton, TestsListView } from '@components/tests/TestsListView';
import { TestsListViewToggle } from '@components/tests/TestsListViewToggle';
import { useRowSelection } from '@lib/hooks/use-row-selection';
import {
  automationStatusFilterSearch,
  countByAutomationStatus,
  filterTestsByAutomationStatus,
  nextAutomationStatusFilter,
  parseAutomationStatusFilter,
} from '@lib/tests/automation-status';
import { refusedTestIds } from '@lib/tests/bulk-edit-input';
import {
  filterTestsByTag,
  nextTestListSort,
  parseTestListSort,
  resolveTestListViewState,
  sortTestList,
  testListSortSearch,
} from '@lib/tests/test-list';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbench } from '../../workbench-context';

// BK-666 — the Project Tests list, `/projects/{slug}/tests`. It renders the
// SAME `tests` array the explorer's Tests group renders (resolved once by the
// project layout, BK-620's ALL-match scoping) and the SAME toolbar tag filter
// state, so the list adds no scoping rule and no filter control of its own
// (AC-04, AC-07). The route group `(list)` scopes `loading.tsx` to this page:
// a `tests/loading.tsx` would also become the fallback of `tests/[testId]` and
// `tests/new`.

function TestsListScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const {
    projectSlug,
    workspaceId,
    tests,
    canCreate,
    testTagFilter,
    filteredTestIds,
    testTagLookupFailed,
    retryTestTagLookup,
    tagInput,
    setTagInput,
    setTestTagFilter,
  } = useWorkbench();

  const { column, direction } = parseTestListSort(searchParams);
  const sort = { column, direction };
  const automationStatus = parseAutomationStatusFilter(searchParams);
  const visible = useMemo(() => filterTestsByTag(tests, filteredTestIds), [tests, filteredTestIds]);
  // BK-227 — counts over every filter except status; the status filter applies last (AND).
  const statusCounts = useMemo(() => countByAutomationStatus(visible), [visible]);
  const statusVisible = useMemo(() => filterTestsByAutomationStatus(visible, automationStatus), [visible, automationStatus]);
  const rows = useMemo(() => sortTestList(statusVisible, { column, direction }), [statusVisible, column, direction]);
  const viewState = resolveTestListViewState({
    totalCount: tests.length,
    visibleCount: visible.length,
    appliedTag: testTagFilter,
    typedTag: tagInput,
    lookupFailed: testTagLookupFailed,
    automationStatus,
    statusVisibleCount: statusVisible.length,
  });

  const allIds = useMemo(() => tests.map(t => t.id), [tests]);
  const visibleIds = useMemo(() => (viewState === 'rows' ? rows.map(t => t.id) : []), [viewState, rows]);
  const selection = useRowSelection(allIds, visibleIds);
  const [bulkChange, setBulkChange] = useState<TestBulkChange | null>(null);
  const names = useMemo(() => new Map(tests.map(t => [t.id, t.title])), [tests]);
  const hiddenCount = viewState === 'pending' || viewState === 'failed' ? 0 : selection.hiddenCount;

  // After a write under a tag filter the table can unmount once the lookup answers, so focus follows it.
  const previousCount = useRef(selection.count);
  const previousIds = useRef(filteredTestIds);
  const writeFinished = useRef(false);
  const focusPending = useRef(false);
  useEffect(() => {
    const barGone = previousCount.current > 0 && selection.count === 0;
    const lookupAnswered = previousIds.current !== filteredTestIds;
    previousCount.current = selection.count;
    previousIds.current = filteredTestIds;
    if (selection.count > 0) {
      focusPending.current = false;
      return;
    }
    if (barGone) { focusPending.current = true; }
    if (!focusPending.current) { return; }
    const lostFocus = document.activeElement === null || document.activeElement === document.body;
    if (lostFocus) {
      const target = document.querySelector<HTMLElement>('[data-testid="tests-select-all"]')
        ?? document.querySelector<HTMLElement>('[data-testid="test-tag-filter"]');
      target?.focus();
    }
    const awaitLookup = barGone && writeFinished.current && testTagFilter !== null;
    if (barGone) { writeFinished.current = false; }
    if (!awaitLookup && (barGone || lookupAnswered)) { focusPending.current = false; }
  }, [selection.count, filteredTestIds, testTagFilter]);

  const onBulkFinished = (report: TestBulkEditReport | null) => {
    setBulkChange(null);
    writeFinished.current = true;
    if (report) {
      const refused = refusedTestIds(report);
      if (refused.length > 0) { selection.replace(refused); }
      else { selection.clear(); }
    }
    router.refresh();
    retryTestTagLookup();
  };

  // The sort rides in the address so Back from a Test restores it (AC-06); the
  // tag filter survives on its own because the workbench provider stays mounted.
  // Written with `history.replaceState`, which Next feeds into
  // `useSearchParams` without a server round trip (the workbench address mirror
  // does the same), so a quick second click on a header reverses at once.
  const onSort = (column: TestListSortColumn) => {
    const search = testListSortSearch(searchParams.toString(), nextTestListSort(sort, column));
    window.history.replaceState(null, '', `${pathname}${search}`);
  };

  const setAutomationStatus = (next: AutomationStatus | null) => {
    const search = automationStatusFilterSearch(searchParams.toString(), next);
    window.history.replaceState(null, '', `${pathname}${search}`);
  };

  // Same effect as the toolbar control's own clear button. The Clear button
  // unmounts with the no-match block, so focus moves to the tag box it cleared.
  const onClearTag = () => {
    setTagInput('');
    setTestTagFilter(null, null);
    document.querySelector<HTMLInputElement>('[data-testid="test-tag-filter"]')?.focus();
  };

  return (
    <>
      <TestsListView
        projectSlug={projectSlug}
        rows={rows}
        totalCount={tests.length}
        viewState={viewState}
        appliedTag={testTagFilter}
        sort={sort}
        canCreate={canCreate}
        viewToggle={<TestsListViewToggle projectSlug={projectSlug} active="active" />}
        onSort={onSort}
        onClearTag={onClearTag}
        onRetry={retryTestTagLookup}
        automationStatus={automationStatus}
        statusCounts={statusCounts}
        onAutomationStatus={status => setAutomationStatus(nextAutomationStatusFilter(automationStatus, status))}
        onClearAutomationStatus={() => setAutomationStatus(null)}
        selection={canCreate
          ? {
              count: selection.count,
              headerState: selection.headerState,
              isSelected: selection.isSelected,
              onToggle: selection.toggle,
              onToggleVisible: selection.toggleVisible,
            }
          : undefined}
        bulkBar={canCreate && selection.count > 0 && (
          <TestBulkEditBar
            count={selection.count}
            hiddenCount={hiddenCount}
            onClear={selection.clear}
            onReview={setBulkChange}
          />
        )}
      />
      {canCreate && bulkChange && (
        <TestBulkEditOverlay
          request={{ workspaceId, testIds: [...selection.selected], mode: bulkChange.mode, tags: bulkChange.tags }}
          names={names}
          hiddenCount={hiddenCount}
          onCancel={() => setBulkChange(null)}
          onFinished={onBulkFinished}
        />
      )}
    </>
  );
}

export default function ActiveTestsList() {
  // `useSearchParams()` needs a Suspense boundary (Next).
  return (
    <Suspense fallback={<TestsListSkeleton />}>
      <TestsListScreen />
    </Suspense>
  );
}
