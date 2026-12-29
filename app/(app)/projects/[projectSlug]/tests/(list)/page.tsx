import type { ArchivedTestRow } from '@lib/tests/project-tests';
import { ArchivedTestsFrame } from '@components/tests/ArchivedTestsView';
import { TestsListSkeleton } from '@components/tests/TestsListView';
import { ACTIVE_WORKSPACE_COOKIE } from '@lib/api/workspace-cookie';
import { createClient } from '@lib/supabase/server';
import { fetchArchivedProjectTests } from '@lib/tests/project-tests';
import { parseTestListView } from '@lib/tests/test-list';
import { resolveActiveWorkspaceId } from '@lib/workspaces/active';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import ActiveTestsList from './active-tests-list';
import { ArchivedTestsList } from './archived-tests-list';

interface PageProps {
  params: Promise<{ projectSlug: string }>
  searchParams: Promise<{ view?: string | string[] }>
}

export default async function ProjectTestsPage({ params, searchParams }: PageProps) {
  const [{ projectSlug }, { view }] = await Promise.all([params, searchParams]);
  if (parseTestListView(view) === 'active') {
    return <ActiveTestsList />;
  }
  return (
    <Suspense
      key="archived"
      fallback={(
        <ArchivedTestsFrame projectSlug={projectSlug} count={null}>
          <TestsListSkeleton />
        </ArchivedTestsFrame>
      )}
    >
      <ArchivedTestsSection projectSlug={projectSlug} />
    </Suspense>
  );
}

async function ArchivedTestsSection({ projectSlug }: { projectSlug: string }) {
  const { rows, error } = await readArchivedTests(projectSlug);
  if (rows === null) { notFound(); }
  return <ArchivedTestsList rows={rows} error={error} />;
}

async function readArchivedTests(projectSlug: string): Promise<{ rows: ArchivedTestRow[] | null, error: string | null }> {
  try {
    const supabase = await createClient();
    const { data: workspaces, error: workspacesError } = await supabase
      .from('workspaces')
      .select('id')
      .order('created_at', { ascending: true });
    if (workspacesError) { throw new Error(workspacesError.message); }
    const cookieActive = (await cookies()).get(ACTIVE_WORKSPACE_COOKIE)?.value ?? null;
    const workspaceId = resolveActiveWorkspaceId(cookieActive, workspaces.map(w => w.id));
    if (!workspaceId) { return { rows: null, error: null }; }

    const { data: project, error: projectError } = await supabase
      .from('projects')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('slug', projectSlug)
      .maybeSingle();
    if (projectError) { throw new Error(projectError.message); }
    if (!project) { return { rows: null, error: null }; }

    return { rows: await fetchArchivedProjectTests(supabase, { workspaceId, projectId: project.id }), error: null };
  }
  catch (err) {
    return { rows: [], error: err instanceof Error ? err.message : 'The server did not say why.' };
  }
}
