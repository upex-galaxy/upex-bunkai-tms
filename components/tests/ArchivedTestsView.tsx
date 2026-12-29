'use client';

import type { ArchivedTestRow } from '@lib/tests/project-tests';
import type { ReactNode, Ref } from 'react';
import { revalidateAfterArchiveChange } from '@app/(app)/atcs/actions';
import { Button, buttonVariants } from '@components/ui/button';
import { formatActivityTime } from '@lib/activity/view';
import { restoreTest } from '@lib/tests/archive-client';
import { TEST_RESTORE_FAILURE_COPY, testRestoredToast } from '@lib/tests/archive-copy';
import {
  ARCHIVED_TESTS_BACK_LABEL,
  ARCHIVED_TESTS_EMPTY_DESCRIPTION,
  ARCHIVED_TESTS_EMPTY_TITLE,
  ARCHIVED_TESTS_FAILED_TITLE,
  formatArchivedTestCount,
  formatChainLength,
  testListViewHref,
} from '@lib/tests/test-list';
import { cn } from '@lib/utils';
import { AlertTriangle, Archive, ArchiveRestore, GitBranch, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { TagChips } from './TestsListView';
import { TestsListViewToggle } from './TestsListViewToggle';

const HEADER_CELL = 'border-b border-stroke-1 px-3 py-2 text-left font-mono text-xs font-semibold uppercase tracking-wider text-fg-3';

export function ArchivedTestsFrame({
  projectSlug,
  count,
  headingRef,
  children,
}: {
  projectSlug: string
  count: number | null
  headingRef?: Ref<HTMLHeadingElement>
  children: ReactNode
}) {
  return (
    <div data-testid="tests-archived" className="flex flex-1 flex-col overflow-hidden compact:overflow-y-auto compact:overflow-x-auto">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-stroke-1 bg-surface-1 px-4 py-2">
        <h1 ref={headingRef} tabIndex={-1} className="m-0 flex items-center gap-2 text-sm font-medium text-fg-1">
          <GitBranch size={13} className="text-fg-3" aria-hidden />
          Tests
          {count !== null && (
            <span className="font-normal text-fg-3" data-testid="tests-archived-count">{formatArchivedTestCount(count)}</span>
          )}
        </h1>
        <TestsListViewToggle projectSlug={projectSlug} active="archived" />
      </div>
      <div className="min-h-0 flex-1 overflow-auto compact:flex-none compact:overflow-visible">{children}</div>
    </div>
  );
}

function ArchivedBy({ row, testIdSuffix = '' }: { row: ArchivedTestRow, testIdSuffix?: string }) {
  return (
    <>
      <span className="block truncate text-fg-1" data-testid={`tests-archived-by${testIdSuffix}`} title={row.archivedByLabel}>{row.archivedByLabel}</span>
      <span className="block font-mono text-fg-3" data-testid={`tests-archived-at${testIdSuffix}`}>{formatActivityTime(row.archivedAt)}</span>
    </>
  );
}

function archiveKey(row: ArchivedTestRow): string {
  return `${row.id}|${row.archivedAt}`;
}

export interface ArchivedTestsViewProps {
  projectSlug: string
  rows: ArchivedTestRow[]
  error: string | null
  canRestore: boolean
}

export function ArchivedTestsView({ projectSlug, rows, error, canRestore }: ArchivedTestsViewProps) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [restoredKeys, setRestoredKeys] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(false);
  const settledId = useRef<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  const refresh = () => { startTransition(() => { router.refresh(); }); };

  useEffect(() => {
    if (restoringId !== null || settledId.current === null) { return; }
    const id = settledId.current;
    settledId.current = null;
    if (document.activeElement !== null && document.activeElement !== document.body) { return; }
    const retry = tableRef.current?.querySelector<HTMLElement>(`[data-testid="tests-archived-restore-${id}"]`);
    (retry ?? headingRef.current)?.focus();
  }, [restoringId]);

  const restore = async (row: ArchivedTestRow) => {
    if (inFlight.current) { return; }
    inFlight.current = true;
    setRestoringId(row.id);
    setFailures(({ [row.id]: _cleared, ...rest }) => rest);
    const result = await restoreTest(row.id);
    inFlight.current = false;
    settledId.current = row.id;
    setRestoringId(null);
    if (!result.ok) {
      setFailures(prev => ({ ...prev, [row.id]: result.errorMessage }));
      return;
    }
    setRestoredKeys(prev => new Set(prev).add(archiveKey(row)));
    toast.success(testRestoredToast(row.title, result.changed));
    await revalidateAfterArchiveChange().catch(() => {});
    refresh();
  };

  if (error !== null) {
    return (
      <ArchivedTestsFrame projectSlug={projectSlug} count={null}>
        <div
          role="alert"
          data-testid="tests-archived-error"
          className="m-4 flex items-start gap-3 rounded-3 border border-signal-fail/40 bg-surface-1 p-4"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-signal-fail" aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <p className="m-0 text-sm font-semibold text-fg-0">{ARCHIVED_TESTS_FAILED_TITLE}</p>
            <p className="m-0 break-words font-mono text-xs text-fg-3">{error}</p>
            <div>
              <Button type="button" size="sm" data-testid="tests-archived-retry" disabled={refreshing} onClick={refresh}>
                <RefreshCw size={12} aria-hidden />
                Retry
              </Button>
            </div>
          </div>
        </div>
      </ArchivedTestsFrame>
    );
  }

  const visible = rows.filter(row => !restoredKeys.has(archiveKey(row)));

  if (visible.length === 0) {
    return (
      <ArchivedTestsFrame projectSlug={projectSlug} count={0} headingRef={headingRef}>
        <div
          data-testid="tests-archived-empty"
          className="m-4 flex flex-col items-center gap-2 rounded-3 border border-dashed border-stroke-2 px-6 py-12 text-center"
        >
          <Archive size={20} className="text-fg-4" aria-hidden />
          <p className="m-0 text-sm font-semibold text-fg-1">{ARCHIVED_TESTS_EMPTY_TITLE}</p>
          <p className="m-0 max-w-md text-xs leading-relaxed text-fg-3">{ARCHIVED_TESTS_EMPTY_DESCRIPTION}</p>
          <Link
            href={testListViewHref(projectSlug, 'active')}
            data-testid="tests-archived-back"
            className={cn(buttonVariants({ size: 'sm' }), 'mt-1')}
          >
            {ARCHIVED_TESTS_BACK_LABEL}
          </Link>
        </div>
      </ArchivedTestsFrame>
    );
  }

  return (
    <ArchivedTestsFrame projectSlug={projectSlug} count={visible.length} headingRef={headingRef}>
      <table ref={tableRef} data-testid="tests-archived-table" className="w-full border-collapse text-sm">
        <thead className="sticky top-0 z-10 bg-surface-1">
          <tr>
            <th scope="col" className={cn(HEADER_CELL, 'w-full sm:w-2/5 md:max-xl:w-full')}>Name</th>
            <th scope="col" className={cn(HEADER_CELL, 'hidden w-24 sm:table-cell md:max-xl:hidden')}>Chain</th>
            <th scope="col" className={cn(HEADER_CELL, 'hidden sm:table-cell md:max-xl:hidden')}>Tags</th>
            <th scope="col" className={cn(HEADER_CELL, 'hidden sm:table-cell md:max-xl:hidden')}>Archived</th>
            {canRestore && (
              <th scope="col" className={cn(HEADER_CELL, 'w-px')}><span className="sr-only">Restore</span></th>
            )}
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => {
            const failure = failures[row.id];
            const restoring = restoringId === row.id;
            return (
              <tr
                key={row.id}
                data-testid={`tests-archived-row-${row.id}`}
                className="border-b border-stroke-1 transition-colors duration-token ease-token hover:bg-surface-2"
              >
                <td className="max-w-0 px-3 py-2 align-top sm:align-middle">
                  <Link
                    href={`/projects/${projectSlug}/tests/${row.id}`}
                    data-testid={`tests-archived-open-${row.id}`}
                    className="flex min-w-0 items-center gap-2 text-fg-0 hover:text-accent md:max-xl:flex-wrap md:max-xl:gap-y-1"
                    title={row.title}
                  >
                    <span className="flex min-w-0 items-center gap-2 md:max-xl:basis-full">
                      <GitBranch size={12} className="shrink-0 text-fg-3" aria-hidden />
                      <span className="min-w-0 truncate">{row.title}</span>
                    </span>
                    <span className="status-chip shrink-0" data-status="skipped">Archived</span>
                  </Link>
                  <div className="mt-1 flex flex-col gap-1 pl-5 text-xs sm:hidden md:max-xl:flex md:max-xl:pl-0">
                    <span className="font-mono text-fg-2">{formatChainLength(row.step_count)}</span>
                    {row.tags.length > 0 && <TagChips tags={row.tags} />}
                    <div className="min-w-0"><ArchivedBy row={row} testIdSuffix="-compact" /></div>
                  </div>
                  {failure !== undefined && (
                    <div role="alert" data-testid="tests-archived-restore-error" className="mt-1 pl-5 text-xs text-signal-fail md:max-xl:pl-0">
                      <span className="block font-semibold">{TEST_RESTORE_FAILURE_COPY}</span>
                      <span className="block font-mono text-fg-3">{failure}</span>
                    </div>
                  )}
                </td>
                <td className="hidden whitespace-nowrap px-3 py-2 align-middle font-mono text-xs text-fg-2 sm:table-cell md:max-xl:hidden">
                  {formatChainLength(row.step_count)}
                </td>
                <td className="hidden max-w-[280px] px-3 py-2 align-middle sm:table-cell md:max-xl:hidden">
                  <TagChips tags={row.tags} />
                </td>
                <td className="hidden max-w-[240px] whitespace-nowrap px-3 py-2 align-middle text-xs sm:table-cell md:max-xl:hidden">
                  <ArchivedBy row={row} />
                </td>
                {canRestore && (
                  <td className="whitespace-nowrap px-3 py-2 text-right align-top sm:align-middle">
                    <Button
                      type="button"
                      size="sm"
                      data-testid={`tests-archived-restore-${row.id}`}
                      aria-label={`${restoring ? 'Restoring' : failure !== undefined ? 'Retry restoring' : 'Restore'} ${row.title}`}
                      disabled={restoringId !== null}
                      onClick={() => { void restore(row); }}
                    >
                      {failure !== undefined ? <RefreshCw size={12} aria-hidden /> : <ArchiveRestore size={12} aria-hidden />}
                      {restoring ? 'Restoring…' : failure !== undefined ? 'Retry' : 'Restore'}
                    </Button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </ArchivedTestsFrame>
  );
}
