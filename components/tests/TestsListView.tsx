import type { HeaderCheckState } from '@lib/selection/row-selection';
import type { AutomationStatus, AutomationStatusCounts } from '@lib/tests/automation-status';
import type { TestListItem, TestListSort, TestListSortColumn, TestListViewState } from '@lib/tests/test-list';
import type { ReactNode } from 'react';
import { Button, buttonVariants } from '@components/ui/button';
import { AUTOMATION_STATUS_LABEL, AUTOMATION_STATUSES } from '@lib/tests/automation-status';
import {
  formatChainLength,
  formatTestCreatedDate,
  formatTestListCount,
  TEST_LIST_EMPTY_DESCRIPTION_CAN_CREATE,
  TEST_LIST_EMPTY_DESCRIPTION_READ_ONLY,
  TEST_LIST_EMPTY_TITLE,
  TEST_LIST_FAILED_DESCRIPTION,
  TEST_LIST_FAILED_TITLE,
  TEST_LIST_NO_MATCH_TITLE,
  testListNoMatchDescription,
  testListNoStatusMatchDescription,
  testListNoStatusMatchTitle,
} from '@lib/tests/test-list';
import { cn } from '@lib/utils';
import { AlertTriangle, ArrowDown, ArrowUp, GitBranch, Inbox, Plus, RefreshCw, X } from 'lucide-react';
import Link from 'next/link';
import { AUTOMATION_STATUS_ICON, AutomationStatusBadge } from './AutomationStatusBadge';
import { TestsSelectAllCheckbox } from './TestsSelectAllCheckbox';

// BK-666 — the Project Tests list (master-design-plan §4.23, §5 D57). No mockup
// draws a Tests list, so the screen is assembled from the LIVE surfaces it sits
// beside: the ATC table's header strip, sticky mono header row and tag chips
// (`AtcTable.tsx`), the ATC Library's named error with Retry and its skeleton
// (`AtcLibraryView.tsx`), and the explorer's Test glyph and chain count. Frozen
// §2 tokens only. Presentational: the container (`tests/(list)/active-tests-list.tsx`) owns
// the workbench state, this only draws what `lib/tests/test-list.ts` decided.
// Sorting is not animated: it is a frequent action and rows should land at once.

export interface TestsListViewProps {
  projectSlug: string
  // Already filtered and sorted: the whole visible set, never a page of it.
  rows: TestListItem[]
  totalCount: number
  viewState: TestListViewState
  appliedTag: string | null
  sort: TestListSort
  canCreate: boolean
  onSort: (column: TestListSortColumn) => void
  onClearTag: () => void
  onRetry: () => void
  // BK-227 — the single-select status filter; counts follow every other filter.
  automationStatus?: AutomationStatus | null
  statusCounts?: AutomationStatusCounts
  onAutomationStatus?: (status: AutomationStatus) => void
  onClearAutomationStatus?: () => void
  // BK-2474 — writers only; absent means no checkbox column and no count.
  selection?: TestsListSelection
  bulkBar?: ReactNode
  viewToggle?: ReactNode
}

export interface TestsListSelection {
  count: number
  headerState: HeaderCheckState
  isSelected: (id: string) => boolean
  onToggle: (id: string) => void
  onToggleVisible: () => void
}

function AutomationStatusFilter({
  active,
  counts,
  onChoose,
}: {
  active: AutomationStatus | null
  counts: AutomationStatusCounts
  onChoose: (status: AutomationStatus) => void
}) {
  return (
    <div role="group" aria-label="Filter by automation status" data-testid="tests-automation-filter" className="flex flex-wrap items-center gap-1">
      <span className="mr-0.5 font-mono text-2xs font-semibold uppercase tracking-wider text-fg-4">Status</span>
      {AUTOMATION_STATUSES.map((status) => {
        const Icon = AUTOMATION_STATUS_ICON[status];
        const pressed = active === status;
        return (
          <button
            key={status}
            type="button"
            aria-pressed={pressed}
            data-testid={`tests-automation-filter-${status}`}
            onClick={() => onChoose(status)}
            className={cn(
              'inline-flex items-center gap-1 rounded-1 border px-1.5 py-0.5 text-xs transition-colors duration-token ease-token',
              pressed
                ? 'border-accent bg-surface-3 text-fg-0'
                : 'border-stroke-2 bg-surface-2 text-fg-2 hover:border-stroke-3 hover:text-fg-1',
            )}
          >
            <Icon size={11} aria-hidden />
            {AUTOMATION_STATUS_LABEL[status]}
            <span className="font-mono text-2xs text-fg-3" data-testid={`tests-automation-count-${status}`}>{counts[status]}</span>
          </button>
        );
      })}
    </div>
  );
}

const SORT_LABEL: Record<TestListSortColumn, string> = {
  name: 'Name',
  chain: 'Chain',
  created: 'Created',
};

export function TagChips({ tags }: { tags: string[] }) {
  if (tags.length === 0) {
    return <span className="text-xs text-fg-4">—</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {tags.map(t => (
        <span
          key={t}
          className="rounded-1 border border-stroke-1 bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg-2"
        >
          {t}
        </span>
      ))}
    </div>
  );
}

function SortHeader({
  column,
  sort,
  onSort,
  className,
}: {
  column: TestListSortColumn
  sort: TestListSort
  onSort: (column: TestListSortColumn) => void
  className?: string
}) {
  const active = sort.column === column;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
      className={cn('border-b border-stroke-1 px-3 py-2 text-left', className)}
    >
      <button
        type="button"
        data-testid={`tests-list-sort-${column}`}
        onClick={() => onSort(column)}
        className={cn(
          'inline-flex items-center gap-1 font-mono text-xs font-semibold uppercase tracking-wider transition-colors duration-token ease-token hover:text-fg-0',
          active ? 'text-fg-1' : 'text-fg-3',
        )}
      >
        {SORT_LABEL[column]}
        {active && sort.direction === 'asc' && <ArrowUp size={10} aria-hidden />}
        {active && sort.direction === 'desc' && <ArrowDown size={10} aria-hidden />}
      </button>
    </th>
  );
}

export function TestsListSkeleton() {
  return (
    <div
      data-testid="tests-list-loading"
      aria-busy="true"
      aria-label="Loading Tests"
      className="flex flex-col gap-2 p-4"
    >
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="h-7 animate-pulse rounded-2 bg-surface-2" />
      ))}
    </div>
  );
}

export function TestsListView({
  projectSlug,
  rows,
  totalCount,
  viewState,
  appliedTag,
  sort,
  canCreate,
  onSort,
  onClearTag,
  onRetry,
  automationStatus = null,
  statusCounts,
  onAutomationStatus,
  onClearAutomationStatus,
  selection,
  bulkBar,
  viewToggle,
}: TestsListViewProps) {
  // While a lookup is pending or failed there is no truthful count to show.
  const showCount = viewState !== 'pending' && viewState !== 'failed';
  const showStatusFilter = statusCounts !== undefined && onAutomationStatus !== undefined
    && (viewState === 'rows' || viewState === 'empty-no-status-match');

  return (
    // `compact`: the strip, the bulk bar and the table scroll as one region (BK-3213).
    <div data-testid="tests-list" className="flex flex-1 flex-col overflow-hidden compact:overflow-y-auto compact:overflow-x-auto">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-stroke-1 bg-surface-1 px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1 className="m-0 flex items-center gap-2 text-sm font-medium text-fg-1">
            <GitBranch size={13} className="text-fg-3" aria-hidden />
            Tests
            {showCount && (
              <span className="font-normal text-fg-3" data-testid="tests-list-count">
                {formatTestListCount(rows.length, totalCount, appliedTag, automationStatus)}
              </span>
            )}
          </h1>
          {viewToggle}
          {selection && (
            <span data-testid="tests-selection-count" aria-live="polite" className="font-mono text-xs text-fg-2">
              {selection.count > 0 ? `${selection.count} selected` : ''}
            </span>
          )}
        </div>
        {showStatusFilter && (
          <AutomationStatusFilter active={automationStatus} counts={statusCounts} onChoose={onAutomationStatus} />
        )}
        {viewState === 'rows' && (
          <p className="m-0 hidden text-xs text-fg-3 xl:block">
            Filter with the tag box above. Click a Test to open its chain.
          </p>
        )}
      </div>

      {bulkBar}

      <div className="min-h-0 flex-1 overflow-auto compact:flex-none compact:overflow-visible">
        {viewState === 'pending' && <TestsListSkeleton />}

        {viewState === 'failed' && (
          <div
            role="alert"
            data-testid="tests-list-error"
            className="m-4 flex items-start gap-3 rounded-3 border border-signal-fail/40 bg-surface-1 p-4"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-signal-fail" aria-hidden />
            <div className="flex flex-1 flex-col gap-2">
              <p className="m-0 text-sm font-semibold text-fg-0">{TEST_LIST_FAILED_TITLE}</p>
              <p className="m-0 text-xs text-fg-3">{TEST_LIST_FAILED_DESCRIPTION}</p>
              <div>
                <Button type="button" size="sm" data-testid="tests-list-retry" onClick={onRetry}>
                  <RefreshCw size={12} aria-hidden />
                  Retry
                </Button>
              </div>
            </div>
          </div>
        )}

        {viewState === 'empty-never' && (
          <div
            data-testid="tests-list-empty"
            className="m-4 flex flex-col items-center gap-2 rounded-3 border border-dashed border-stroke-2 px-6 py-12 text-center"
          >
            <GitBranch size={20} className="text-fg-4" aria-hidden />
            <p className="m-0 text-sm font-semibold text-fg-1">{TEST_LIST_EMPTY_TITLE}</p>
            <p className="m-0 max-w-md text-xs leading-relaxed text-fg-3">
              {canCreate ? TEST_LIST_EMPTY_DESCRIPTION_CAN_CREATE : TEST_LIST_EMPTY_DESCRIPTION_READ_ONLY}
            </p>
            {canCreate && (
              <Link
                href={`/projects/${projectSlug}/tests/new`}
                className={cn(buttonVariants({ variant: 'primary', size: 'sm' }), 'mt-1')}
                data-testid="tests-list-empty-new-test"
              >
                <Plus size={11} aria-hidden />
                New Test
              </Link>
            )}
          </div>
        )}

        {viewState === 'empty-no-match' && appliedTag !== null && (
          <div
            data-testid="tests-list-no-match"
            className="mx-auto flex max-w-[46ch] flex-col items-center gap-2 px-4 py-12 text-center"
          >
            <Inbox size={18} className="text-fg-3" aria-hidden />
            <p className="m-0 text-md font-semibold text-fg-1">{TEST_LIST_NO_MATCH_TITLE}</p>
            <p className="m-0 text-sm leading-relaxed text-fg-3">{testListNoMatchDescription(appliedTag, totalCount)}</p>
            <Button type="button" size="sm" data-testid="tests-list-no-match-clear" className="mt-1" onClick={onClearTag}>
              <X size={12} aria-hidden />
              Clear tag
            </Button>
          </div>
        )}

        {viewState === 'empty-no-status-match' && automationStatus !== null && (
          <div
            data-testid="tests-list-no-status-match"
            className="mx-auto flex max-w-[46ch] flex-col items-center gap-2 px-4 py-12 text-center"
          >
            <Inbox size={18} className="text-fg-3" aria-hidden />
            <p className="m-0 text-md font-semibold text-fg-1">{testListNoStatusMatchTitle(automationStatus)}</p>
            <p className="m-0 text-sm leading-relaxed text-fg-3">{testListNoStatusMatchDescription(automationStatus, appliedTag)}</p>
            {onClearAutomationStatus && (
              <Button type="button" size="sm" data-testid="tests-list-no-status-match-clear" className="mt-1" onClick={onClearAutomationStatus}>
                <X size={12} aria-hidden />
                Clear status
              </Button>
            )}
          </div>
        )}

        {viewState === 'rows' && (
          <table data-testid="tests-list-table" className="w-full border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-surface-1">
              <tr>
                {selection && (
                  <th scope="col" className="w-8 border-b border-stroke-1 px-3 py-2 text-left">
                    <TestsSelectAllCheckbox state={selection.headerState} onToggle={selection.onToggleVisible} />
                  </th>
                )}
                <SortHeader column="name" sort={sort} onSort={onSort} className="sm:w-1/2 md:max-xl:w-auto" />
                <SortHeader column="chain" sort={sort} onSort={onSort} className="w-24" />
                <th
                  scope="col"
                  className="hidden border-b border-stroke-1 px-3 py-2 text-left font-mono text-xs font-semibold uppercase tracking-wider text-fg-3 sm:table-cell md:max-xl:hidden"
                >
                  Tags
                </th>
                <SortHeader column="created" sort={sort} onSort={onSort} className="hidden w-32 sm:table-cell md:max-xl:hidden" />
              </tr>
            </thead>
            <tbody>
              {rows.map(test => (
                <tr
                  key={test.id}
                  data-testid={`tests-list-row-${test.id}`}
                  className="border-b border-stroke-1 transition-colors duration-token ease-token hover:bg-surface-2"
                >
                  {selection && (
                    <td className="w-8 px-3 py-2 align-top sm:align-middle">
                      <input
                        type="checkbox"
                        data-testid={`tests-list-select-${test.id}`}
                        aria-label={`Select ${test.title}`}
                        checked={selection.isSelected(test.id)}
                        onChange={() => selection.onToggle(test.id)}
                        className="size-3.5 cursor-pointer accent-accent"
                      />
                    </td>
                  )}
                  <td className="max-w-0 px-3 py-2 align-middle">
                    <Link
                      href={`/projects/${projectSlug}/tests/${test.id}`}
                      data-testid={`tests-list-open-${test.id}`}
                      className="flex min-w-0 items-center gap-2 text-fg-0 hover:text-accent md:max-xl:flex-wrap md:max-xl:gap-y-1"
                      title={test.title}
                    >
                      <span className="flex min-w-0 items-center gap-2 md:max-xl:basis-full">
                        <GitBranch size={12} className="shrink-0 text-fg-3" aria-hidden />
                        <span className="min-w-0 truncate">{test.title}</span>
                      </span>
                      <AutomationStatusBadge status={test.automation_status} data-testid={`tests-list-status-${test.id}`} />
                    </Link>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 sm:hidden md:max-xl:flex md:max-xl:pl-0">
                      {test.tags.length > 0 && <TagChips tags={test.tags} />}
                      <span className="font-mono text-2xs text-fg-3">{formatTestCreatedDate(test.created_at)}</span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 align-top font-mono text-xs text-fg-2 sm:align-middle">
                    {formatChainLength(test.step_count)}
                  </td>
                  <td className="hidden max-w-[280px] px-3 py-2 align-middle sm:table-cell md:max-xl:hidden">
                    <TagChips tags={test.tags} />
                  </td>
                  <td
                    className="hidden whitespace-nowrap px-3 py-2 align-middle font-mono text-xs text-fg-3 sm:table-cell md:max-xl:hidden"
                    title={test.created_at}
                  >
                    {formatTestCreatedDate(test.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
