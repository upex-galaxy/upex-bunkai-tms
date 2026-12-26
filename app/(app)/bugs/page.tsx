import type { WorkspaceBugsPage, WorkspaceBugsViewKind } from '@lib/bugs/workspace-bugs-constants';
import { WorkspaceBugsPageHeader, WorkspaceBugsSkeleton, WorkspaceBugsView } from '@components/bugs/WorkspaceBugsView';
import { ACTIVE_WORKSPACE_COOKIE } from '@lib/api/workspace-cookie';
import { loadReadOnlyProjectSlugs } from '@lib/billing/read-only-projects';
import { canCorrectDefect } from '@lib/bugs/correction-view';
import { listWorkspaceBugProjects, listWorkspaceBugs } from '@lib/bugs/workspace-bugs';
import { resolveWorkspaceBugsView, WORKSPACE_BUGS_ERROR_MESSAGE } from '@lib/bugs/workspace-bugs-view';
import { createClient } from '@lib/supabase/server';
import { resolveActiveWorkspaceId } from '@lib/workspaces/active';
import { cookies } from 'next/headers';
import { Suspense } from 'react';

// BK-555 — the workspace-wide Bug Reports index (`/bugs`): every defect of
// every Project in the active workspace, most severe first, read-only, for
// every role. The first page is read here on the server through the SAME
// helper the API route uses, so the table paints complete;
// `WorkspaceBugsView` owns every later query. BK-3309: `?view=archived` is the
// same screen over the archived defects.

const EMPTY_PAGE: WorkspaceBugsPage = {
  data: [],
  aggregates: {
    by_severity: { P1: 0, P2: 0, P3: 0, P4: 0 },
    by_status: { open: 0, in_progress: 0, resolved: 0, closed: 0 },
  },
  next_cursor: null,
  workspace_bug_count: 0,
};

interface WorkspaceBugsIndexPageProps {
  searchParams: Promise<{ view?: string | string[] }>
}

export default async function WorkspaceBugsIndexPage({ searchParams }: WorkspaceBugsIndexPageProps) {
  const view = resolveWorkspaceBugsView((await searchParams).view);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspaceBugsPageHeader view={view} />
      <Suspense key={view} fallback={<WorkspaceBugsSkeleton />}>
        <WorkspaceBugsSection view={view} />
      </Suspense>
    </div>
  );
}

// A failed read is handed to the view as its error state with Retry; it never
// throws to the route error boundary and takes the shell with it.
async function WorkspaceBugsSection({ view }: { view: WorkspaceBugsViewKind }) {
  const supabase = await createClient();
  const { data: workspaces } = await supabase
    .from('workspaces')
    .select('id')
    .order('created_at', { ascending: true });
  const cookieStore = await cookies();
  const cookieActive = cookieStore.get(ACTIVE_WORKSPACE_COOKIE)?.value ?? null;
  const workspaceId = resolveActiveWorkspaceId(cookieActive, (workspaces ?? []).map(w => w.id));

  // No workspace at all is the empty state, not an error.
  if (workspaceId === null) {
    return <WorkspaceBugsView workspaceId="" projects={[]} initialPage={EMPTY_PAGE} view={view} />;
  }

  const archived = view === 'archived';
  const [result, projects, canWrite, readOnlyProjectSlugs] = await Promise.all([
    listWorkspaceBugs(supabase, { workspaceId, archivedOnly: archived }),
    listWorkspaceBugProjects(supabase, workspaceId),
    archived ? canWriteDefects(supabase, workspaceId) : false,
    archived ? loadReadOnlyProjectSlugs(supabase, workspaceId) : [],
  ]);

  // Keyed on the workspace: a switch remounts the view, so no row, option or
  // count of the previous workspace survives it (AC-20).
  return (
    <WorkspaceBugsView
      key={workspaceId}
      workspaceId={workspaceId}
      projects={projects ?? []}
      initialPage={result.ok ? result.page : EMPTY_PAGE}
      initialError={result.ok && projects !== null ? null : WORKSPACE_BUGS_ERROR_MESSAGE}
      view={view}
      canWrite={canWrite}
      readOnlyProjectSlugs={readOnlyProjectSlugs}
    />
  );
}

async function canWriteDefects(supabase: Awaited<ReturnType<typeof createClient>>, workspaceId: string): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { return false; }
  const { data: membership } = await supabase
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', workspaceId)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle();
  return canCorrectDefect(membership?.role);
}
