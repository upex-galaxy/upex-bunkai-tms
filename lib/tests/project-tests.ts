import type { ExplorerTestSourceRow } from '@lib/projects/workbench-tree-query';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TestListItem } from './test-list';
import { fetchAllPages } from '@lib/atcs/export-query';
import { ARCHIVED_ACTOR_UNKNOWN, resolveArchiveActors } from '@lib/atcs/library';
import { dedupeById, fetchExplorerTests } from '@lib/projects/workbench-tree-query';
import { toAutomationStatus } from './automation-status';
import { isTestChainInProject } from './project-scope';

type Db = SupabaseClient<Database>;

const ARCHIVABLE_TEST_COLUMNS = 'id, title, created_at, tags, automation_status, archived_at, archived_by, test_steps(atcs(project_id))';

export interface ProjectTestScope {
  workspaceId: string
  projectId: string
}

interface ArchivableTestSourceRow extends ExplorerTestSourceRow {
  archived_at: string | null
  archived_by: string | null
}

export interface ProjectTestListing extends TestListItem {
  archived_at?: string | null
  archived_by?: string | null
}

export interface ArchivedTestRow extends TestListItem {
  archivedAt: string
  archivedByLabel: string
}

function toListItem(row: ExplorerTestSourceRow): TestListItem {
  return {
    id: row.id,
    title: row.title,
    created_at: row.created_at,
    step_count: row.test_steps.length,
    tags: row.tags,
    automation_status: toAutomationStatus(row.automation_status),
  };
}

async function fetchArchivableTests(
  db: Db,
  { workspaceId, projectId }: ProjectTestScope,
  archivedOnly: boolean,
): Promise<ArchivableTestSourceRow[]> {
  const rows = dedupeById(await fetchAllPages<ArchivableTestSourceRow>(async (offset, limit) => {
    const scoped = db.from('tests').select(ARCHIVABLE_TEST_COLUMNS).eq('workspace_id', workspaceId);
    const { data, error } = await (archivedOnly ? scoped.not('archived_at', 'is', null) : scoped)
      .order(archivedOnly ? 'archived_at' : 'created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + limit - 1);
    return { data: data as ArchivableTestSourceRow[] | null, error };
  }));
  return rows.filter(row => isTestChainInProject(row.test_steps.map(step => step.atcs?.project_id), projectId));
}

export async function loadProjectTests(
  db: Db,
  scope: ProjectTestScope,
  includeArchived: boolean,
): Promise<ProjectTestListing[]> {
  if (!includeArchived) {
    return (await fetchExplorerTests(db, scope.workspaceId, scope.projectId)).map(toListItem);
  }
  return (await fetchArchivableTests(db, scope, false)).map(row => ({
    ...toListItem(row),
    archived_at: row.archived_at,
    archived_by: row.archived_by,
  }));
}

export async function fetchArchivedProjectTests(db: Db, scope: ProjectTestScope): Promise<ArchivedTestRow[]> {
  const rows = await fetchArchivableTests(db, scope, true);
  const actors = await resolveArchiveActors(db, scope.workspaceId, rows.map(row => row.archived_by));
  return rows.map(row => ({
    ...toListItem(row),
    archivedAt: row.archived_at as string,
    archivedByLabel: (row.archived_by === null ? null : actors.get(row.archived_by)) ?? ARCHIVED_ACTOR_UNKNOWN,
  }));
}
