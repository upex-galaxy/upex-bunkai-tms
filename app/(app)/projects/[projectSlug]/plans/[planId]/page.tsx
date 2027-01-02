import type { TestPlanDetail } from '@components/test-plans/TestPlanDetailView';
import type { TestPlanStatus } from '@components/test-plans/TestPlanStatusChip';
import { TestPlanDetailSkeleton, TestPlanDetailView } from '@components/test-plans/TestPlanDetailView';
import { ACTIVE_WORKSPACE_COOKIE } from '@lib/api/workspace-cookie';
import { readProjectReadOnly } from '@lib/billing/project-read-only-state';
import { planProgress, resolveActivityActors } from '@lib/supabase/rpc';
import { createClient } from '@lib/supabase/server';
import { canClosePlan } from '@lib/test-plans/close-view';
import { parsePlanProgress } from '@lib/test-plans/progress-view';
import { resolveActiveWorkspaceId } from '@lib/workspaces/active';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

interface PageProps {
  params: Promise<{ projectSlug: string, planId: string }>
}

// BK-202 — Test Plan detail page. Test Plans are project-scoped; the read is
// keyed by `planId` + RLS (any workspace member of the plan's project),
// `projectSlug` is the route's display / back-link context only — same shape
// as the Milestone and Run detail pages. A missing / not-visible /
// foreign-workspace plan collapses into one safe `notFound()`
// (non-disclosure), matching the RPC's own P0002 split for the edit path.
export default async function TestPlanDetailPage({ params }: PageProps) {
  const { projectSlug, planId } = await params;

  return (
    <Suspense fallback={<TestPlanDetailSkeleton />}>
      <TestPlanDetailSection projectSlug={projectSlug} planId={planId} />
    </Suspense>
  );
}

async function TestPlanDetailSection({ projectSlug, planId }: { projectSlug: string, planId: string }) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { notFound(); }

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

  // `workspace_id` and `project_id` are selected, not just displayed columns:
  // both are load-bearing below. RLS already hides a plan the caller cannot
  // see, but it does NOT tie the row to the project named in the URL, and the
  // caller's role must be read in the PLAN's workspace rather than in whatever
  // workspace the cookie currently makes active.
  const { data: row, error } = await supabase
    .from('test_plans')
    .select('id, project_id, workspace_id, name, description, goal, status, created_by, created_at, verdict, summary, closed_by, closed_at, progress_snapshot, archived_at, archived_by')
    .eq('id', planId)
    .maybeSingle();
  if (error || !row) { notFound(); }

  // The plan must actually belong to the project this URL names. Without this,
  // /projects/other-project/plans/<id> renders a plan from a different project
  // under the wrong breadcrumb and back-link.
  const { data: routeProject } = await supabase
    .from('projects')
    .select('id')
    .eq('slug', projectSlug)
    .eq('workspace_id', row.workspace_id)
    .maybeSingle();
  if (!routeProject || routeProject.id !== row.project_id) { notFound(); }

  const { data: memberRow } = await supabase
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', row.workspace_id)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle();
  // Edit is member+ IN THE PLAN'S OWN WORKSPACE — deriving it from the active
  // workspace instead would show the Edit affordance to someone who is an
  // admin here and a viewer there. The RPC would still refuse the write with
  // 42501, so that would be a misleading UI rather than an escalation, but a
  // control that appears and then fails is its own defect.
  const canEdit = ['member', 'admin', 'owner'].includes(memberRow?.role ?? '');

  // BK-207 — Close and Reopen are offered to the plan's creator (while they still hold
  // write access) and to admins / owners of the PLAN'S workspace. Presentation only:
  // the RPCs re-derive the role live on every call.
  const canClose = canClosePlan({ role: memberRow?.role, isCreator: row.created_by === user.id });
  const readOnly = await readProjectReadOnly(row.workspace_id, row.project_id);

  // BK-203 — the plan's member tests, joined with `tests` for title/tags.
  const { data: memberRows } = await supabase
    .from('test_plan_tests')
    .select('id, test_id, added_by, created_at, tests(id, title, tags, archived_at)')
    .eq('test_plan_id', row.id)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });

  const rowsForActors = memberRows ?? [];
  const addedByIds = [...new Set(
    rowsForActors.map(r => r.added_by).filter((id): id is string => id !== null),
  )];
  // Union with the plan's own creator so ONE resolveActivityActors call
  // covers both labels — no second RPC round trip.
  const allActorIds = [...new Set([
    ...addedByIds,
    ...(row.created_by ? [row.created_by] : []),
    ...(row.closed_by ? [row.closed_by] : []),
    ...(row.archived_by ? [row.archived_by] : []),
  ])];

  const emailById = new Map<string, string>();
  if (allActorIds.length > 0) {
    const { data: resolved } = await resolveActivityActors(supabase, {
      workspaceId: row.workspace_id,
      userIds: allActorIds,
    });
    for (const actor of (resolved ?? []) as { user_id: string, email: string | null }[]) {
      emailById.set(actor.user_id, actor.email ?? '');
    }
  }

  const creatorLabel = row.created_by ? (emailById.get(row.created_by) ?? '') : '';

  const initialTests = rowsForActors.map(r => ({
    id: r.test_id,
    title: r.tests?.title ?? '',
    tags: r.tests?.tags ?? [],
    archivedAt: r.tests?.archived_at ?? null,
    addedByLabel: r.added_by ? (emailById.get(r.added_by) || 'a workspace member') : 'a workspace member',
  }));

  const testPlan: TestPlanDetail = {
    id: row.id,
    projectId: row.project_id,
    projectSlug,
    name: row.name,
    description: row.description,
    goal: row.goal,
    status: row.status as TestPlanStatus,
    creatorLabel,
    createdAtLabel: row.created_at.slice(0, 10),
    verdict: row.verdict,
    summary: row.summary,
    closedByLabel: row.closed_by ? (emailById.get(row.closed_by) ?? '') : '',
    closedAtIso: row.closed_at,
    archivedAt: row.archived_at,
    archivedByLabel: row.archived_by ? (emailById.get(row.archived_by) ?? '') : '',
  };

  // BK-204 — one RPC per view (ratified fetch-on-view). It runs with the caller's
  // own RLS-scoped client, never the admin client. A failed or malformed answer
  // degrades to a page with a "Progress unavailable" notice: the identity and the
  // member table are still correct and must not disappear with it.
  //
  // BK-207 — a closed plan shows the progress it froze at close time and does not read
  // the live one (nothing may move after the close). A closed row with no usable
  // snapshot (seeded directly, never closed through the RPC) falls back to the live read.
  const frozenProgress = row.status === 'closed' ? parsePlanProgress(row.progress_snapshot) : null;
  let progress = frozenProgress;
  let progressUnavailable = false;
  if (!frozenProgress) {
    const { data: progressData, error: progressError } = await planProgress(supabase, { planId: row.id });
    progress = parsePlanProgress(progressData);
    progressUnavailable = progressError != null;
  }

  return (
    <TestPlanDetailView
      key={row.id}
      testPlan={testPlan}
      initialTests={initialTests}
      progress={progress}
      progressUnavailable={progressUnavailable}
      canEdit={canEdit}
      canClose={canClose}
      readOnly={readOnly}
    />
  );
}
