import type { ReadOnlyAudience } from '@components/billing/ReadOnlyProjectNotice';
import type { AtcStatus } from '@lib/types';
import type { ReactNode } from 'react';
import type { ExplorerEnvironmentItem, ExplorerTestItem } from './project-explorer';
import { ACTIVE_WORKSPACE_COOKIE } from '@lib/api/workspace-cookie';
import { fetchLatestResults, withLatestResults } from '@lib/atcs/latest-run-result';
import { readProjectReadOnly } from '@lib/billing/project-read-only-state';
import {
  fetchExplorerTests,
  fetchTreeAcceptanceCriteria,
  fetchTreeAtcs,
  fetchTreeModules,
  fetchTreeStories,
} from '@lib/projects/workbench-tree-query';
import { createAdminClient } from '@lib/supabase/admin';
import { createClient } from '@lib/supabase/server';
import { toAutomationStatus } from '@lib/tests/automation-status';
import { buildModuleTree } from '@lib/tree';
import { resolveActiveWorkspaceId } from '@lib/workspaces/active';
import { WORKSPACE_DELETED_LANDING } from '@lib/workspaces/deleted-notice';
import { isProjectInDeletedWorkspaceOf } from '@lib/workspaces/deleted-project';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { ProjectShell } from './project-shell';

interface LayoutProps {
  children: ReactNode
  params: Promise<{ projectSlug: string }>
}

// Persistent project layout (BK-147). Loads the explorer tree + Tests once and
// renders the project shell (explorer + toolbar + tab bar) around `children`.
// Next keeps this layout mounted across the index, an open ATC, and an open
// Test, so the explorer never disappears. The detail routes render their own
// content into the shell's content slot. See ADR-0003.
export default async function ProjectLayout({ children, params }: LayoutProps) {
  const { projectSlug } = await params;
  const supabase = await createClient();

  // Project slugs are only unique PER WORKSPACE (BK-52), so the lookup must be
  // scoped to the caller's active workspace.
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
  if (!activeWorkspaceId) {
    await redirectIfWorkspaceDeleted(supabase, projectSlug);
    notFound();
  }

  const { data: project, error: projectErr } = await supabase
    .from('projects')
    .select('*')
    .eq('workspace_id', activeWorkspaceId)
    .eq('slug', projectSlug)
    .limit(1)
    .maybeSingle();

  if (projectErr || !project) {
    await redirectIfWorkspaceDeleted(supabase, projectSlug);
    notFound();
  }

  const { data: workspace } = await supabase
    .from('workspaces')
    .select('*')
    .eq('id', project.workspace_id)
    .single();

  if (!workspace) { notFound(); }

  // Resolve the caller's workspace role to gate the create affordances (the API
  // remains the authority; this is a UX hint). Default to hiding when unknown.
  const { data: { user } } = await supabase.auth.getUser();
  let canCreate = false;
  // BK-1619 — owner / admin only: the import dialog links to Settings > Jira for
  // them, and stays text-only for everyone else. A UX hint; the API is the authority.
  let canConfigure = false;
  let canRemoveEnvironments = false;
  let readOnlyAudience: ReadOnlyAudience = 'other';
  if (user) {
    const { data: membership } = await supabase
      .from('workspace_members')
      .select('role')
      .eq('workspace_id', project.workspace_id)
      .eq('user_id', user.id)
      .maybeSingle();
    canCreate = membership != null && membership.role !== 'viewer';
    canRemoveEnvironments = canCreate;
    canConfigure = membership != null && (membership.role === 'owner' || membership.role === 'admin');
    if (membership?.role === 'owner' || membership?.role === 'admin') {
      readOnlyAudience = membership.role;
    }
  }
  const readOnly = await readProjectReadOnly(project.workspace_id, project.id);
  if (readOnly) {
    canCreate = false;
    canConfigure = false;
  }

  // `archived_at IS NULL` keeps soft-deleted (BK-10) modules and their cascade
  // out of the active tree and every downstream listing. BK-1233: every
  // tree read is paged past PostgREST's 1000-row cap (`workbench-tree-query`).
  // Only stories (by module) and ACs (by story) depend on an earlier read, so
  // that chain runs alongside the independent reads.
  const loadModuleChain = async () => {
    const modules = await fetchTreeModules(supabase, project.id);
    const stories = await fetchTreeStories(supabase, modules.map(m => m.id));
    const acceptanceCriteria = await fetchTreeAcceptanceCriteria(supabase, stories.map(s => s.id));
    return { modules, stories, acceptanceCriteria };
  };

  // The Project's Tests (BK-27, scoped by their chain since BK-620) feed the
  // explorer's flat Tests group; BK-148 adds
  // the project's environments for the explorer's Environments group (name asc,
  // mirroring the GET route's stable order).
  const loadEnvironments = async () => {
    const { data, error } = await supabase
      .from('project_environments')
      .select('id, name, created_at')
      .eq('project_id', project.id)
      .order('name', { ascending: true });
    if (error) { throw new Error(error.message); }
    return data;
  };

  // BK-2486 — the stored `atcs.status` has no writer, so the explorer, the Table
  // and the Mind map read each ATC's latest Run result instead. One call covers
  // every live ATC of the Project; a failed read throws, it never reads as Unrun.
  const loadLatestResults = async () => {
    if (!user) { return new Map<string, AtcStatus>(); }
    return fetchLatestResults(supabase, { actorUserId: user.id, projectId: project.id });
  };

  const [{ modules, stories, acceptanceCriteria }, treeAtcs, testsData, environmentsData, latestResults] = await Promise.all([
    loadModuleChain(),
    fetchTreeAtcs(supabase, project.id),
    fetchExplorerTests(supabase, activeWorkspaceId, project.id),
    loadEnvironments(),
    loadLatestResults(),
  ]);

  const atcs = withLatestResults(treeAtcs, latestResults);

  const tree = buildModuleTree({
    modules,
    stories,
    acceptanceCriteria,
    atcs,
  });

  const moduleById = new Map(modules.map(m => [m.id, m]));
  const rows = atcs.map(a => ({
    ...a,
    module_path: moduleById.get(a.module_id)?.path ?? '—',
  }));

  const tests: ExplorerTestItem[] = testsData.map(t => ({
    id: t.id,
    title: t.title,
    created_at: t.created_at,
    step_count: t.test_steps.length,
    tags: t.tags ?? [],
    automation_status: toAutomationStatus(t.automation_status),
  }));

  const environments: ExplorerEnvironmentItem[] = (environmentsData ?? []).map(e => ({
    id: e.id,
    name: e.name,
    created_at: e.created_at,
  }));

  return (
    <ProjectShell
      key={project.slug}
      projectId={project.id}
      projectSlug={project.slug}
      projectName={project.name}
      workspaceName={workspace.name}
      tree={tree}
      rows={rows}
      tests={tests}
      environments={environments}
      canCreate={canCreate}
      canConfigure={canConfigure}
      readOnly={readOnly}
      readOnlyAudience={readOnlyAudience}
      canRemoveEnvironments={canRemoveEnvironments}
    >
      {children}
    </ProjectShell>
  );
}

// BK-1129 — BK-512 Scenario N3 on a reload (or any navigation) of a project
// URL, the Runner included: when the project is gone because the Owner deleted
// the caller's workspace, send them to the shell's re-point + announcement
// instead of the generic 404. Runs only on the not-found paths, BEFORE the
// no-workspace branch too, so a member whose last workspace was deleted ends
// on onboarding. The service-role read is scoped to the caller's own
// memberships (see isProjectInDeletedWorkspaceOf).
async function redirectIfWorkspaceDeleted(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectSlug: string,
): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (user && await isProjectInDeletedWorkspaceOf(createAdminClient(), { projectSlug, userId: user.id })) {
    redirect(WORKSPACE_DELETED_LANDING);
  }
}
