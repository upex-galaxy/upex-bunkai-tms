'use client';

import type { TestPlanStatus } from '@components/test-plans/TestPlanStatusChip';
import type { TestPlanMemberTest } from '@components/test-plans/TestPlanTestsTable';
import type { PlanProgress } from '@lib/test-plans/progress-view';
import { READ_ONLY_PROJECT_NOTE } from '@components/billing/ReadOnlyProjectNotice';
import { CloseTestPlanDialog } from '@components/test-plans/CloseTestPlanDialog';
import { DuplicateTestPlanDialog } from '@components/test-plans/DuplicateTestPlanDialog';
import { TestPickerDialog } from '@components/test-plans/TestPickerDialog';
import { TestPlanArchiveButton } from '@components/test-plans/TestPlanArchiveButton';
import { TestPlanArchivedBadge } from '@components/test-plans/TestPlanArchivedBadge';
import { TestPlanClosedBanner } from '@components/test-plans/TestPlanClosedBanner';
import { TestPlanForm } from '@components/test-plans/TestPlanForm';
import { TestPlanProgress, TestPlanProgressUnavailable } from '@components/test-plans/TestPlanProgress';
import { TestPlanStatusChip } from '@components/test-plans/TestPlanStatusChip';
import { TestPlanTestsTable } from '@components/test-plans/TestPlanTestsTable';
import { Button } from '@components/ui/button';
import { Card, CardContent, CardHeader } from '@components/ui/card';
import { ARCHIVED_PLAN_NOTE, plansListHref } from '@lib/test-plans/archive-view';
import { parseVerdict } from '@lib/test-plans/close-view';
import { planProgressByTest } from '@lib/test-plans/progress-view';
import { Archive, ChevronLeft, Files, Lock, Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';

// BK-202/BK-203 — the Test Plan detail view (`/projects/[projectSlug]/plans/
// [planId]`). BK-202 shipped the plan's own identity (name, goal, status,
// description, creator) plus inline edit, over an EMPTY test area whose empty
// state named the sibling capability — that gap is what BK-203 fills: the
// member-tests table, the "Add tests" picker, and the live count.
//
// BK-204 adds the progress strip under the header and the two outcome columns
// in the table. BK-207 adds the close flow: a "Close plan" action for the creator or
// an admin, a confirmation dialog, and the locked presentation of a closed plan (banner
// with verdict, summary and closed-by line, progress frozen at close time, every
// editing control removed, Reopen for the creator or an admin). Departures from
// `plan-detail.html` are recorded in master-design-plan §5 D46.

export interface TestPlanDetail {
  id: string
  projectId: string
  projectSlug: string
  name: string
  description: string
  goal: string
  status: TestPlanStatus
  creatorLabel: string
  createdAtLabel: string
  // BK-207 — closure data; all null while the plan is open.
  verdict: string | null
  summary: string | null
  closedByLabel: string
  closedAtIso: string | null
  archivedAt: string | null
  archivedByLabel: string
}

interface TestPlanDetailViewProps {
  testPlan: TestPlanDetail
  initialTests: TestPlanMemberTest[]
  // BK-204 — the plan's progress, read once per page view by the server page
  // (fetch-on-view: no polling, no push). null when that read failed: the strip
  // and the outcome columns are then left out instead of showing a guess.
  progress: PlanProgress | null
  // True when the progress read errored, as opposed to a plan with nothing to show.
  progressUnavailable?: boolean
  // Member+ gate — a viewer sees the detail read-only, Edit AND the
  // Add/Remove tests controls structurally absent (business-rules.md, AC 4.4,
  // AC 5.1). The server RPCs re-check the live role on every write
  // regardless, so this is presentation, never the enforcement point.
  canEdit: boolean
  // BK-207 — the plan's creator (with write access) or an admin / owner. Offers Close
  // and Reopen; presentation only, the RPC re-checks the live role on every call.
  canClose: boolean
  readOnly?: boolean
}

const UNRESOLVED_CREATOR = 'a workspace member';

export function TestPlanDetailView({ testPlan, initialTests, progress, progressUnavailable = false, canEdit: canEditRole, canClose: canCloseRole, readOnly = false }: TestPlanDetailViewProps) {
  const archived = testPlan.archivedAt !== null;
  const canWrite = canEditRole && !readOnly;
  const canEdit = canWrite && !archived;
  const canClose = canCloseRole && !readOnly && !archived;
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [tests, setTests] = useState<TestPlanMemberTest[]>(initialTests);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const duplicateButtonRef = useRef<HTMLButtonElement>(null);

  const isClosed = testPlan.status === 'closed';

  // Membership can only be edited while the plan is Open (AC E1) — hidden
  // entirely, not disabled, matching the viewer treatment above. The server
  // RPCs enforce the identical gate as a backstop.
  const canEditMembership = canEdit && testPlan.status === 'open';
  const canRemoveMembers = canEditRole && !archived && testPlan.status === 'open';

  const refetchTests = async () => {
    setRefreshing(true);
    try {
      const res = await fetch(`/api/v1/test-plans/${testPlan.id}/tests`);
      if (!res.ok) { return; }
      const body = (await res.json()) as {
        tests: { id: string, title: string, tags: string[], added_by_email: string | null }[]
      };
      setTests(body.tests.map(t => ({
        id: t.id,
        title: t.title,
        tags: t.tags,
        addedByLabel: t.added_by_email || UNRESOLVED_CREATOR,
      })));
    }
    finally {
      setRefreshing(false);
    }
  };

  // Membership changed: the strip and the columns belong to the server read, so
  // ask the server component to run it again (one RPC per refresh).
  const progressByTest = useMemo(() => (progress ? planProgressByTest(progress) : null), [progress]);

  const handleRemoved = (testId: string) => {
    setTests(prev => prev.filter(t => t.id !== testId));
    router.refresh();
  };

  return (
    <div data-testid="test-plan-detail-view" className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-[900px] flex-col gap-3">
          <Link
            href={`/projects/${testPlan.projectSlug}/plans`}
            data-testid="test-plan-detail-back"
            className="inline-flex w-fit items-center gap-1 text-xs text-fg-3 transition-colors duration-token ease-token hover:text-fg-1"
          >
            <ChevronLeft size={13} />
            Test Plans
          </Link>

          <Card>
            <CardHeader className="flex-row flex-wrap items-start justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 data-testid="test-plan-detail-name" className="m-0 text-md font-semibold text-fg-0">
                    {testPlan.name}
                  </h1>
                  <TestPlanStatusChip status={testPlan.status} testId="test-plan-detail-status" />
                  {archived && <TestPlanArchivedBadge testId="test-plan-detail-archived-badge" />}
                  {testPlan.goal.length > 0 && (
                    <span
                      data-testid="test-plan-detail-goal"
                      className="inline-flex items-center rounded-1 border border-stroke-2 bg-surface-3 px-2 py-0.5 font-mono text-xs text-fg-2"
                    >
                      {testPlan.goal}
                    </span>
                  )}
                  <span data-testid="test-plan-detail-test-count" className="font-mono text-xs text-fg-3">
                    {tests.length}
                    {' '}
                    {tests.length === 1 ? 'test' : 'tests'}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canEditMembership && (
                  <Button
                    type="button"
                    data-testid="test-plan-detail-add-tests-button"
                    variant={canClose ? 'default' : 'primary'}
                    size="sm"
                    disabled={refreshing}
                    onClick={() => setPickerOpen(true)}
                  >
                    <Plus size={13} />
                    Add tests
                  </Button>
                )}
                {canClose && !isClosed && (
                  <Button
                    type="button"
                    data-testid="test-plan-detail-close-button"
                    variant="primary"
                    size="sm"
                    onClick={() => setCloseOpen(true)}
                  >
                    <Lock size={13} />
                    Close plan
                  </Button>
                )}
                {canWrite && (
                  <Button
                    ref={duplicateButtonRef}
                    type="button"
                    data-testid="test-plan-detail-duplicate-button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setDuplicateOpen(true)}
                  >
                    <Files size={13} />
                    Duplicate
                  </Button>
                )}
                {canEdit && !editing && !isClosed && (
                  <Button
                    type="button"
                    data-testid="test-plan-detail-edit-button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditing(true)}
                  >
                    <Pencil size={13} />
                    Edit details
                  </Button>
                )}
                {canWrite && (archived || !editing) && (
                  <TestPlanArchiveButton
                    testPlanId={testPlan.id}
                    name={testPlan.name}
                    archived={archived}
                    showArchivedHref={plansListHref(testPlan.projectSlug, { showArchived: true })}
                    testId={archived ? 'test-plan-detail-restore-button' : 'test-plan-detail-archive-button'}
                    variant={archived ? 'primary' : 'ghost'}
                  />
                )}
                {readOnly && (
                  <span data-testid="test-plan-detail-read-only-note" className="text-xs text-fg-3">
                    {READ_ONLY_PROJECT_NOTE}
                  </span>
                )}
                {!canEditRole && !readOnly && (
                  <span data-testid="test-plan-detail-viewer-note" className="text-xs text-fg-3">
                    Editing requires the member role or higher.
                  </span>
                )}
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {testPlan.description.length > 0 && (
                <p data-testid="test-plan-detail-description" className="m-0 text-sm text-fg-1">
                  {testPlan.description}
                </p>
              )}
              <p className="m-0 text-xs text-fg-3">
                Created by
                {' '}
                <span className="text-fg-2">{testPlan.creatorLabel || UNRESOLVED_CREATOR}</span>
                {' · '}
                <span className="font-mono">{testPlan.createdAtLabel}</span>
              </p>
            </CardContent>
          </Card>

          {archived && (
            <div
              data-testid="test-plan-detail-archived-note"
              role="status"
              className="flex items-start gap-3 rounded-3 border border-stroke-2 bg-surface-2 p-3 text-sm text-fg-1"
            >
              <Archive size={16} className="mt-px shrink-0 text-fg-3" aria-hidden="true" />
              <span className="flex flex-col gap-0.5">
                <b className="font-semibold text-fg-0">{ARCHIVED_PLAN_NOTE}</b>
                <span className="text-xs text-fg-2" data-testid="test-plan-detail-archived-by">
                  {`Archived by ${testPlan.archivedByLabel || UNRESOLVED_CREATOR} · `}
                  <span className="font-mono">{testPlan.archivedAt?.slice(0, 10)}</span>
                </span>
              </span>
            </div>
          )}

          {editing && canEdit && (
            <TestPlanForm
              mode="edit"
              targetId={testPlan.id}
              initialName={testPlan.name}
              initialDescription={testPlan.description}
              initialGoal={testPlan.goal}
              onSaved={() => setEditing(false)}
              onCancel={() => setEditing(false)}
            />
          )}

          {isClosed && (
            <TestPlanClosedBanner
              planId={testPlan.id}
              verdict={parseVerdict(testPlan.verdict)}
              summary={testPlan.summary}
              closedByLabel={testPlan.closedByLabel}
              closedAtIso={testPlan.closedAtIso}
              canReopen={canClose}
            />
          )}
          {progress ? <TestPlanProgress summary={progress} frozen={isClosed} /> : progressUnavailable && <TestPlanProgressUnavailable />}
          <TestPlanTestsTable
            planId={testPlan.id}
            tests={tests}
            progressByTest={progressByTest}
            canEdit={canEditMembership}
            canRemove={canRemoveMembers}
            onRemoved={handleRemoved}
          />
        </div>
      </div>

      <CloseTestPlanDialog
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
        planId={testPlan.id}
        planName={testPlan.name}
        notRunCount={progress ? progress.counts.not_run : null}
        onClosed={() => { setCloseOpen(false); router.refresh(); }}
      />

      <DuplicateTestPlanDialog
        open={duplicateOpen}
        onClose={() => { setDuplicateOpen(false); duplicateButtonRef.current?.focus(); }}
        source={testPlan}
        onDuplicated={(result) => {
          setDuplicateOpen(false);
          router.push(`/projects/${testPlan.projectSlug}/plans/${result.test_plan.id}`);
          router.refresh();
        }}
      />

      <TestPickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        planId={testPlan.id}
        projectId={testPlan.projectId}
        existingTestIds={new Set(tests.map(t => t.id))}
        onAdded={() => { void refetchTests(); router.refresh(); }}
      />
    </div>
  );
}

export function TestPlanDetailSkeleton() {
  return (
    <div data-testid="test-plan-detail-skeleton" className="flex flex-1 flex-col overflow-hidden">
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
