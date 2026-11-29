import type { StoryTraceabilityPayload } from '@lib/traceability/chain-view';
import { TraceabilityChainSkeleton, TraceabilityChainView } from '@components/traceability/TraceabilityChainView';
import { TraceabilityStoryPicker } from '@components/traceability/TraceabilityStoryPicker';
import { ACTIVE_WORKSPACE_COOKIE } from '@lib/api/workspace-cookie';
import { reportStoryTraceability } from '@lib/supabase/rpc';
import { createClient } from '@lib/supabase/server';
import { resolveActiveWorkspaceId } from '@lib/workspaces/active';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

interface PageProps {
  params: Promise<{ projectSlug: string }>
  searchParams: Promise<{ story?: string | string[], scope?: string | string[] }>
}

// BK-45 — the per-story evidence chain (`/projects/[projectSlug]/traceability?story={userStoryId}`,
// route + entry-point ratified in Jira comment 12171, AI Product Owner
// decision "A4 + V1"). Sits inside the existing `[projectSlug]` layout — the
// layout's `ProjectShell` (sidebar/topbar/explorer) is already mounted, so
// this file renders ONLY the content slot, same shape as `metrics/page.tsx`
// (BK-46/47).
//
// The initial read happens server-side (fast first paint, no waterfall), the
// same SECURITY DEFINER RPC (`bunkai_report_story_traceability` via the
// `reportStoryTraceability` wrapper) the headless `GET /api/v1/projects/{id}/traceability`
// route uses — one read, one rulebook. `TraceabilityChainView` is a client
// component so the error state's Retry button can re-fetch through that same
// API route without a full page reload.
export default async function ProjectTraceabilityPage({ params, searchParams }: PageProps) {
  const { projectSlug } = await params;
  const { story, scope } = await searchParams;
  if (Array.isArray(story)) { notFound(); }
  const userStoryId = story || null;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <TraceabilityStoryPicker userStoryId={userStoryId} scope={typeof scope === 'string' ? scope : null}>
        <Suspense fallback={<TraceabilityChainSkeleton />}>
          <TraceabilitySection projectSlug={projectSlug} userStoryId={userStoryId} />
        </Suspense>
      </TraceabilityStoryPicker>
    </div>
  );
}

async function TraceabilitySection({ projectSlug, userStoryId }: { projectSlug: string, userStoryId: string | null }) {
  const supabase = await createClient();

  // Resolve `projectId` the SAME way `ProjectLayout` / `metrics/page.tsx` do
  // (BK-147): a Project slug is unique only PER WORKSPACE.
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

  // BK-50 — `name` added to both reads (previously `id`-only) so the
  // exported snapshot's "workspace / project / story identity" line (PO
  // ruling, comment 12239 §4) can be threaded down without a second
  // round trip.
  const { data: project, error: projectErr } = await supabase
    .from('projects')
    .select('id, name')
    .eq('workspace_id', activeWorkspaceId)
    .eq('slug', projectSlug)
    .limit(1)
    .maybeSingle();
  if (projectErr || !project) { notFound(); }

  const { data: workspace } = await supabase
    .from('workspaces')
    .select('name')
    .eq('id', activeWorkspaceId)
    .maybeSingle();
  const workspaceName = workspace?.name ?? '';

  if (!userStoryId) {
    return (
      <TraceabilityChainView
        key="none"
        projectId={project.id}
        userStoryId={null}
        initialPayload={null}
        projectName={project.name}
        workspaceName={workspaceName}
      />
    );
  }

  // BK-329 — the URL asserts this Story belongs to `project` (resolved from
  // `projectSlug` above). Verify it under the caller's own RLS before
  // rendering the chain or threading `projectName` into BK-50's export
  // header — a mismatch resolves to the SAME not-found this page already
  // renders for an unknown slug (`route.ts` carries the API-side half of
  // this same check, resolved the same way: module_id -> modules.project_id).
  const { data: story } = await supabase
    .from('user_stories')
    .select('id, modules!user_stories_module_id_fkey(project_id)')
    .eq('id', userStoryId)
    .maybeSingle();
  if (!story || story.modules?.project_id !== project.id) { notFound(); }

  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new Error('No session.');
    }

    const { data, error } = await reportStoryTraceability(supabase, {
      actorUserId: user.id,
      userStoryId,
    });
    if (error) {
      throw error;
    }

    return (
      <TraceabilityChainView
        key={userStoryId}
        projectId={project.id}
        userStoryId={userStoryId}
        initialPayload={data as unknown as StoryTraceabilityPayload}
        projectName={project.name}
        workspaceName={workspaceName}
      />
    );
  }
  catch {
    return (
      <TraceabilityChainView
        key={userStoryId}
        projectId={project.id}
        userStoryId={userStoryId}
        initialPayload={null}
        initialError="Could not load the evidence chain."
        projectName={project.name}
        workspaceName={workspaceName}
      />
    );
  }
}
