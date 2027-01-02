import type { TestPlanListItem } from '@components/test-plans/TestPlansListView';
import type { TestPlanStatus } from '@components/test-plans/TestPlanStatusChip';
import type { PlanProgressSummary } from '@lib/test-plans/progress-view';
import { TestPlansListSkeleton, TestPlansListView } from '@components/test-plans/TestPlansListView';
import { ACTIVE_WORKSPACE_COOKIE } from '@lib/api/workspace-cookie';
import { readProjectReadOnly } from '@lib/billing/project-read-only-state';
import { isShowArchived } from '@lib/milestones/archive-view';
import { plansProgress, resolveActivityActors } from '@lib/supabase/rpc';
import { createClient } from '@lib/supabase/server';
import { parseStatusFilter, parseVerdict } from '@lib/test-plans/close-view';
import { parsePlanProgress, parsePlansProgress } from '@lib/test-plans/progress-view';
import { resolveActiveWorkspaceId } from '@lib/workspaces/active';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

interface PageProps {
  params: Promise<{ projectSlug: string }>
  searchParams: Promise<{ status?: string | string[], archived?: string | string[] }>
}

// BK-202 — the "Test Plans" list view (`/projects/[projectSlug]/plans`, the
// route master-design-plan §4.11 names for this screen). Reads are plain
// RLS-scoped PostgREST selects (ADR-0001 Path B; no RPC for list/detail),
// mirroring the milestones list's workspace/project resolution and
// member-role derivation.
export default async function ProjectTestPlansPage({ params, searchParams }: PageProps) {
  const { projectSlug } = await params;
  // BK-207 — `?status=open|closed`, server-side, default All; an unknown value is All.
  const query = await searchParams;
  const statusFilter = parseStatusFilter(query.status);
  const showArchived = isShowArchived(query.archived);

  return (
    <Suspense fallback={<TestPlansListSkeleton />}>
      <ProjectTestPlansSection projectSlug={projectSlug} statusFilter={statusFilter} showArchived={showArchived} />
    </Suspense>
  );
}

async function ProjectTestPlansSection({ projectSlug, statusFilter, showArchived }: { projectSlug: string, statusFilter: 'open' | 'closed' | null, showArchived: boolean }) {
  const supabase = await createClient();

  const { data: workspaceRows } = await supabase
    .from('workspaces')
    .select('id')
    .order('created_at', { ascending: true });
  const cookieStore = await cookies();
  const cookieActive = cookieStore.get(ACTIVE_WORKSPACE_COOKIE)?.value ?? null;
  const activeWorkspaceId = resolveActiveWorkspaceId(
    cookieActive,
    (workspaceRows ?? []).map(w => w.id),
  );
  if (!activeWorkspaceId) { notFound(); }

  const { data: project, error: projectErr } = await supabase
    .from('projects')
    .select('id, slug')
    .eq('workspace_id', activeWorkspaceId)
    .eq('slug', projectSlug)
    .limit(1)
    .maybeSingle();
  if (projectErr || !project) { notFound(); }

  // Same member+ (not-viewer) gate as ProjectLayout's own `canCreate` and the
  // Milestones list — a viewer sees the list read-only, create action
  // structurally absent (business-rules.md, AC 4.1). This is presentation
  // only: `bunkai_create_test_plan` re-derives the role live on every write,
  // so a stale client role cannot carry a create (AC 4.5).
  const { data: { user } } = await supabase.auth.getUser();
  let canCreate = false;
  if (user) {
    const { data: membership } = await supabase
      .from('workspace_members')
      .select('role')
      .eq('workspace_id', activeWorkspaceId)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .maybeSingle();
    canCreate = membership != null && membership.role !== 'viewer';
  }

  const readOnly = await readProjectReadOnly(activeWorkspaceId, project.id);

  // The status filter is part of the query itself, so it applies before anything else
  // (there is no paging on this list today, and a future one inherits the right order).
  let plansQuery = supabase
    .from('test_plans')
    .select('id, name, description, goal, status, created_by, verdict, progress_snapshot, archived_at')
    .eq('project_id', project.id);
  if (statusFilter) {
    plansQuery = plansQuery.eq('status', statusFilter);
  }
  if (!showArchived) {
    plansQuery = plansQuery.is('archived_at', null);
  }
  const [{ data: rows }, { data: archivedRows }] = await Promise.all([
    plansQuery
      .order('created_at', { ascending: false })
      .order('id', { ascending: false }),
    supabase
      .from('test_plans')
      .select('status')
      .eq('project_id', project.id)
      .not('archived_at', 'is', null),
  ]);
  const archivedPlans = archivedRows ?? [];

  const planRows = rows ?? [];
  const creatorIds = [...new Set(
    planRows.map(row => row.created_by).filter((id): id is string => id !== null),
  )];
  const emailByUserId = new Map<string, string | null>();
  if (creatorIds.length > 0) {
    const { data: resolved } = await resolveActivityActors(supabase, {
      workspaceId: activeWorkspaceId,
      userIds: creatorIds,
    });
    for (const actor of (resolved ?? []) as { user_id: string, email: string | null }[]) {
      emailByUserId.set(actor.user_id, actor.email);
    }
  }

  // BK-203 — live per-plan test counts. One extra query, counted client-side
  // (this list is small-N, same scale the rest of this page already reads at)
  // rather than a denormalized counter column, which would be a second write
  // path to keep in sync with test_plan_tests.
  const planIds = planRows.map(row => row.id);
  // BK-207 — a closed plan reads the progress it froze at close time. Only plans without
  // a usable snapshot (open ones) go to the live batch read.
  const frozenProgressByPlanId = new Map<string, PlanProgressSummary>();
  for (const row of planRows) {
    const frozen = row.status === 'closed' ? parsePlanProgress(row.progress_snapshot) : null;
    if (frozen) { frozenProgressByPlanId.set(row.id, frozen); }
  }
  const liveProgressPlanIds = planIds.filter(id => !frozenProgressByPlanId.has(id));
  const testCountByPlanId = new Map<string, number>();
  if (planIds.length > 0) {
    const { data: memberships } = await supabase
      .from('test_plan_tests')
      .select('test_plan_id')
      .in('test_plan_id', planIds);
    for (const row of memberships ?? []) {
      testCountByPlanId.set(row.test_plan_id, (testCountByPlanId.get(row.test_plan_id) ?? 0) + 1);
    }
  }

  // BK-204 — one batch RPC for the whole list (same rulebook as the detail), with
  // the caller's own client. A failed answer leaves every mini bar as a dash that
  // reads "Progress unavailable", distinct from an empty plan.
  let progressUnavailable = false;
  let progressByPlanId = new Map<string, PlanProgressSummary>();
  if (liveProgressPlanIds.length > 0) {
    const { data: progressData, error: progressError } = await plansProgress(supabase, { planIds: liveProgressPlanIds });
    progressUnavailable = progressError != null;
    progressByPlanId = parsePlansProgress(progressData);
  }

  const testPlans: TestPlanListItem[] = planRows.map(row => ({
    id: row.id,
    name: row.name,
    description: row.description,
    goal: row.goal,
    status: row.status as TestPlanStatus,
    testCount: testCountByPlanId.get(row.id) ?? 0,
    progress: frozenProgressByPlanId.get(row.id) ?? progressByPlanId.get(row.id) ?? null,
    verdict: row.status === 'closed' ? parseVerdict(row.verdict) : null,
    creatorLabel: row.created_by ? (emailByUserId.get(row.created_by) ?? '') : '',
    archivedAt: row.archived_at,
  }));

  return (
    <TestPlansListView
      projectId={project.id}
      projectSlug={project.slug}
      testPlans={testPlans}
      progressUnavailable={progressUnavailable}
      statusFilter={statusFilter}
      showArchived={showArchived}
      archivedInProject={archivedPlans.length}
      archivedInFilter={archivedPlans.filter(row => statusFilter === null || row.status === statusFilter).length}
      canCreate={canCreate}
      readOnly={readOnly}
    />
  );
}
