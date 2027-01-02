'use client';

import type { TestPlanStatus } from '@components/test-plans/TestPlanStatusChip';
import type { PlanVerdict } from '@lib/test-plans/close-validation';
import type { PlanStatusFilter } from '@lib/test-plans/close-view';
import type { PlanProgressSummary } from '@lib/test-plans/progress-view';
import { READ_ONLY_PROJECT_NOTE } from '@components/billing/ReadOnlyProjectNotice';
import { TestPlanArchiveButton } from '@components/test-plans/TestPlanArchiveButton';
import { TestPlanArchivedBadge } from '@components/test-plans/TestPlanArchivedBadge';
import { TestPlanForm } from '@components/test-plans/TestPlanForm';
import { PlanMiniBar } from '@components/test-plans/TestPlanProgress';
import { TestPlanStatusChip } from '@components/test-plans/TestPlanStatusChip';
import { Button, buttonVariants } from '@components/ui/button';
import { Card } from '@components/ui/card';
import { allPlansArchivedCopy, plansListHref, plansSubline } from '@lib/test-plans/archive-view';
import { verdictChipToken, verdictLabel } from '@lib/test-plans/close-view';
import { cn } from '@lib/utils';
import { Archive, ClipboardList, Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

// BK-202 — the project-scoped Test Plans list (`/projects/[projectSlug]/
// plans`, the route the mockup names). Reuses the live Card + table grammar
// `/milestones` and `/bugs` already render with (master-design-plan §4.11 +
// Critical Rule #14 live-UI-first): the mockup is the inspiration, the
// shipped components are the source of truth for how it is built.
//
// BK-207 adds the All / Open / Closed filter (server-side, `?status=`, links so it
// survives a reload) and the closed-row treatment: muted row, verdict chip next to the
// status chip, progress read from the snapshot frozen at close.
//
// Deliberately ABSENT versus the mockup, because it has no data source — the same
// treatment BK-205 applied to the milestone detail's readiness block (§5 D25), and
// absence rather than a disabled control:
//   - the mono `PLAN-001` id column (plans have a uuid, no human-facing key)
// The "Tests" count column IS rendered — scope.md lists it — and reads the
// plan's live membership count (BK-203). BK-204 adds the "Progress" column: a
// miniature of the detail's stacked bar plus the passed percentage.

export interface TestPlanListItem {
  id: string
  name: string
  description: string
  goal: string
  status: TestPlanStatus
  testCount: number
  // BK-204 — null when the progress read failed or the plan is unknown to it.
  progress: PlanProgressSummary | null
  // BK-207 — the final verdict of a closed plan; null while open.
  verdict: PlanVerdict | null
  creatorLabel: string
  archivedAt: string | null
}

interface TestPlansListViewProps {
  projectId: string
  projectSlug: string
  testPlans: TestPlanListItem[]
  // True when the batch progress read errored: every dash then reads "Progress unavailable".
  progressUnavailable?: boolean
  // BK-207 — the active server-side filter; null means All.
  statusFilter?: PlanStatusFilter | null
  showArchived?: boolean
  archivedInProject?: number
  archivedInFilter?: number
  // Member+ gate — a viewer sees the list with the create action
  // STRUCTURALLY absent, not merely hidden (business-rules.md, AC 4.1).
  canCreate: boolean
  readOnly?: boolean
}

const UNRESOLVED_CREATOR = 'a workspace member';
const COLUMNS = ['Name', 'Goal / release', 'Status', 'Tests', 'Progress', 'Created by'];
const ACTIONS_COLUMN = 'actions';

export function TestPlansListView({ projectId, projectSlug, testPlans, progressUnavailable = false, statusFilter = null, showArchived = false, archivedInProject = 0, archivedInFilter = 0, canCreate: canCreateRole, readOnly = false }: TestPlansListViewProps) {
  const canCreate = canCreateRole && !readOnly;
  const [creating, setCreating] = useState(false);
  const allArchived = testPlans.length === 0 && archivedInFilter > 0 && !showArchived;
  const showArchivedHref = plansListHref(projectSlug, { status: statusFilter, showArchived: true });

  return (
    <div data-testid="test-plans-list-view" className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-[900px] flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="m-0 text-md font-semibold text-fg-0">Test Plans</h1>
              <p data-testid="test-plans-count" className="m-0 text-xs text-fg-3">
                {plansSubline({ shownCount: testPlans.length, shownArchivedCount: testPlans.filter(plan => plan.archivedAt !== null).length })}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(archivedInProject > 0 || showArchived) && (
                <Link
                  href={plansListHref(projectSlug, { status: statusFilter, showArchived: !showArchived })}
                  data-testid="test-plans-show-archived-toggle"
                  className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                >
                  <Archive size={13} aria-hidden="true" />
                  {showArchived ? 'Hide archived' : 'Show archived'}
                </Link>
              )}
              {canCreate && !creating && (
                <Button
                  type="button"
                  data-testid="test-plans-new-button"
                  variant="primary"
                  size="sm"
                  onClick={() => setCreating(true)}
                >
                  <Plus size={13} />
                  New plan
                </Button>
              )}
              {readOnly && (
                <span data-testid="test-plans-read-only-note" className="text-xs text-fg-3">
                  {READ_ONLY_PROJECT_NOTE}
                </span>
              )}
              {!canCreateRole && !readOnly && (
                <span data-testid="test-plans-viewer-note" className="text-xs text-fg-3">
                  Creating test plans requires the member role or higher.
                </span>
              )}
            </div>
          </div>

          <StatusFilter projectSlug={projectSlug} active={statusFilter} showArchived={showArchived} />

          {creating && (
            <TestPlanForm
              mode="create"
              targetId={projectId}
              onSaved={() => setCreating(false)}
              onCancel={() => setCreating(false)}
            />
          )}

          <Card className="overflow-hidden">
            {allArchived
              ? (
                  <div
                    data-testid="test-plans-all-archived"
                    className="flex flex-col items-center gap-2 px-4 py-8 text-center"
                  >
                    <Archive size={18} className="text-fg-3" aria-hidden="true" />
                    <span className="text-md font-semibold text-fg-1">
                      {statusFilter ? `No active ${statusFilter} test plans` : 'No active test plans'}
                    </span>
                    <span className="max-w-[52ch] text-sm text-fg-3">{allPlansArchivedCopy(archivedInFilter, statusFilter)}</span>
                    <Link
                      href={showArchivedHref}
                      data-testid="test-plans-all-archived-show"
                      className={buttonVariants({ variant: 'default', size: 'sm' })}
                    >
                      Show archived
                    </Link>
                  </div>
                )
              : testPlans.length === 0
                ? (
                    <div
                      data-testid="test-plans-empty"
                      className="flex flex-col items-center gap-2 px-4 py-8 text-center"
                    >
                      <ClipboardList size={18} className="text-fg-3" />
                      <span className="text-md font-semibold text-fg-1">
                        {statusFilter ? `No ${statusFilter} test plans` : 'No test plans yet'}
                      </span>
                      <span className="max-w-[52ch] text-sm text-fg-3">
                        {statusFilter
                          ? 'No plan in this project has this status. Switch the filter to see the others.'
                          : canCreate
                            ? 'A plan groups tests toward a goal — a release, a milestone, a hardening pass — so a cycle runs against an agreed scope instead of ad-hoc.'
                            : 'No test plan has been created for this project yet.'}
                      </span>
                      {canCreate && !creating && !statusFilter && (
                        <Button
                          type="button"
                          data-testid="test-plans-empty-new-button"
                          variant="primary"
                          size="sm"
                          onClick={() => setCreating(true)}
                        >
                          <Plus size={13} />
                          Create first plan
                        </Button>
                      )}
                    </div>
                  )
                : (
                    <div className="relative overflow-x-auto">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr>
                            {[...COLUMNS, ...(canCreate ? [ACTIONS_COLUMN] : [])].map(column => (
                              <th
                                key={column}
                                scope="col"
                                className={cn(
                                  'whitespace-nowrap border-b border-stroke-2 bg-surface-1 px-3 py-2 text-left text-2xs font-medium uppercase tracking-[0.06em] text-fg-3',
                                  column === ACTIONS_COLUMN && 'sticky right-0 border-l border-l-stroke-1',
                                )}
                              >
                                {column === ACTIONS_COLUMN ? <span className="sr-only">Actions</span> : column}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody data-testid="test-plans-rows">
                          {testPlans.map(testPlan => (
                            <TestPlanRow key={testPlan.id} testPlan={testPlan} projectSlug={projectSlug} progressUnavailable={progressUnavailable} canManage={canCreate} showArchivedHref={showArchivedHref} />
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
          </Card>
        </div>
      </div>
    </div>
  );
}

const FILTER_OPTIONS: { value: PlanStatusFilter | null, label: string }[] = [
  { value: null, label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
];

// Plain links to `?status=`: the filter is a server read, so the URL is the state.
function StatusFilter({ projectSlug, active, showArchived }: { projectSlug: string, active: PlanStatusFilter | null, showArchived: boolean }) {
  return (
    <nav data-testid="test-plans-status-filter" aria-label="Filter plans by status" className="flex w-fit gap-0.5 rounded-2 border border-stroke-2 bg-surface-1 p-0.5">
      {FILTER_OPTIONS.map(option => (
        <Link
          key={option.label}
          href={plansListHref(projectSlug, { status: option.value, showArchived })}
          data-testid={`test-plans-filter-${option.value ?? 'all'}`}
          aria-current={active === option.value ? 'page' : undefined}
          className={cn(
            'rounded-1 px-2.5 py-1 text-xs font-medium transition-colors duration-token ease-token',
            active === option.value ? 'bg-surface-3 text-fg-0' : 'text-fg-3 hover:text-fg-1',
          )}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

function TestPlanRow({ testPlan, projectSlug, progressUnavailable, canManage, showArchivedHref }: { testPlan: TestPlanListItem, projectSlug: string, progressUnavailable: boolean, canManage: boolean, showArchivedHref: string }) {
  const archived = testPlan.archivedAt !== null;

  return (
    <tr
      data-testid={`test-plan-row-${testPlan.id}`}
      data-closed={testPlan.status === 'closed' ? 'true' : undefined}
      data-archived={archived ? 'true' : undefined}
      className={cn(
        'group cursor-pointer transition-colors duration-token ease-token hover:bg-surface-3',
        testPlan.status === 'closed' && '[&>td:not([data-actions])]:opacity-70',
      )}
    >
      <td className="border-t border-stroke-1 px-3 py-1.5">
        <span className="inline-flex items-center gap-2">
          <Link
            href={`/projects/${projectSlug}/plans/${testPlan.id}`}
            className={cn('text-sm font-medium hover:underline focus-visible:underline', archived ? 'text-fg-2' : 'text-fg-0')}
          >
            {testPlan.name}
          </Link>
          {archived && <TestPlanArchivedBadge testId={`test-plan-archived-${testPlan.id}`} />}
        </span>
        {testPlan.description.length > 0 && (
          <span className="mt-0.5 block max-w-[46ch] truncate text-xs text-fg-3">
            {testPlan.description}
          </span>
        )}
      </td>
      <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
        {testPlan.goal.length > 0
          ? (
              <span className="inline-flex items-center rounded-1 border border-stroke-2 bg-surface-3 px-2 py-0.5 font-mono text-xs text-fg-2">
                {testPlan.goal}
              </span>
            )
          : <span className="text-sm text-fg-4">—</span>}
      </td>
      <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
        <span className="inline-flex items-center gap-1.5">
          <TestPlanStatusChip status={testPlan.status} testId={`test-plan-status-${testPlan.id}`} />
          {testPlan.verdict && (
            <span data-testid={`test-plan-verdict-${testPlan.id}`} className="status-chip" data-status={verdictChipToken(testPlan.verdict)}>
              <span className="dot" data-status={verdictChipToken(testPlan.verdict)} />
              {verdictLabel(testPlan.verdict)}
            </span>
          )}
        </span>
      </td>
      <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
        <span className="font-mono text-xs text-fg-2" data-testid={`test-plan-test-count-${testPlan.id}`}>
          {testPlan.testCount}
        </span>
        <span className="ml-1 text-xs text-fg-3">{testPlan.testCount === 1 ? 'test' : 'tests'}</span>
      </td>
      <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
        <PlanMiniBar planId={testPlan.id} summary={testPlan.progress} unavailable={progressUnavailable} />
      </td>
      <td className="whitespace-nowrap border-t border-stroke-1 px-3 py-1.5">
        <span className="text-sm text-fg-2">{testPlan.creatorLabel || UNRESOLVED_CREATOR}</span>
      </td>
      {canManage && (
        <td data-actions className="sticky right-0 whitespace-nowrap border-l border-t border-stroke-1 bg-surface-2 px-1.5 py-1.5 text-right transition-colors duration-token ease-token group-hover:bg-surface-3">
          <TestPlanArchiveButton
            testPlanId={testPlan.id}
            name={testPlan.name}
            archived={archived}
            showArchivedHref={showArchivedHref}
            testId={`test-plan-${archived ? 'restore' : 'archive'}-${testPlan.id}`}
          />
        </td>
      )}
    </tr>
  );
}

export function TestPlansListSkeleton() {
  return (
    <div data-testid="test-plans-list-skeleton" className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-[900px] flex-col gap-3" aria-hidden="true">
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
