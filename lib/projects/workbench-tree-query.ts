import type { AcceptanceCriterion, Atc, Module, UserStory } from '@lib/types';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllPages } from '@lib/atcs/export-query';
import { isTestChainInProject } from '@lib/tests/project-scope';

// BK-1233 — the project layout's reads that feed the workbench explorer tree.
//
// PostgREST caps an unranged read at `db-max-rows` (1000) and answers HTTP 200
// with no error, so the layout's bare `.select()`s showed at most 1000 ATCs per
// Project and silently dropped the rest from every module (same cap BK-315 and
// BK-637 fixed for the CSV export). Every read here is drained to completion
// with `fetchAllPages`, under an ordering that ends in the primary key, so on
// a data set that does not change mid-read the offset windows neither skip
// nor repeat a row. Offset paging is not a snapshot, though: a row inserted or
// restored ahead of the window while the read runs shifts the later pages, so
// a row can come back twice. Every loader therefore dedupes by `id` (first
// occurrence wins), which keeps React keys unique. A concurrent archive can
// still drop one row from this render; the next refresh restores it. Keyset
// pagination would close that gap and is a follow-up.
//
// The two `.in()` reads are also sent in batches: PostgREST puts the id list
// in the GET query string (~40 URL-encoded bytes per uuid) against a gateway
// header buffer of ~8 KB, so a few hundred story ids already produce a 414.
// Same batching precedent as `lib/home/recent-projects.ts`.
//
// A failed page throws instead of returning a partial list: a truncated tree
// is exactly the defect this module exists to remove.

type Db = SupabaseClient<Database>;

export const TREE_IN_FILTER_BATCH = 100;

// BK-601 — the explicit opt-in. Off by default: every caller that says nothing keeps
// reading live rows only, and only the Module tree listing ever passes it.
export interface TreeReadOptions {
  includeArchived?: boolean
}

// Every `Atc` field, and nothing else. `select('*')` also pulled `tsv` (the
// search tsvector), which no tree consumer reads and which the layout then
// serialized into the RSC payload twice (tree + rows) for every ATC.
// `workbench-tree-query.test.ts` fails if this list drifts from `Atc`.
export const TREE_ATC_COLUMNS
  = 'id, project_id, module_id, user_story_id, slug, title, layer, version, status, tags, technique, priority, created_at, updated_at, archived_at';

export interface ExplorerTestSourceRow {
  id: string
  title: string
  created_at: string
  // BK-666 — the Test's tags, for the Project Tests list rows.
  tags: string[]
  automation_status: string
  // One entry per chained ATC: its Project (null when RLS hides the ATC).
  test_steps: { atcs: { project_id: string } | null }[]
}

export function batchIds(ids: string[], size: number = TREE_IN_FILTER_BATCH): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += size) {
    batches.push(ids.slice(start, start + size));
  }
  return batches;
}

// Keeps the first row seen for each `id`. See the header for why offset
// paging can return the same row twice.
export function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.id)) { return false; }
    seen.add(row.id);
    return true;
  });
}

async function fetchInBatches<T>(
  ids: string[],
  fetchBatch: (batch: string[]) => Promise<T[]>,
): Promise<T[]> {
  const results = await Promise.all(batchIds(ids).map(fetchBatch));
  return results.flat();
}

// Live modules of the Project, in display order.
export async function fetchTreeModules(db: Db, projectId: string, options: TreeReadOptions = {}): Promise<Module[]> {
  return dedupeById(await fetchAllPages<Module>(async (offset, limit) => {
    const scoped = db
      .from('modules')
      .select('*')
      .eq('project_id', projectId);
    const { data, error } = await (options.includeArchived ? scoped : scoped.is('archived_at', null))
      .order('position', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    return { data: data as Module[] | null, error };
  }));
}

export type ArchivedModuleName = Pick<Module, 'id' | 'parent_module_id' | 'name' | 'path'>;

export async function fetchArchivedModuleNames(db: Db, projectId: string): Promise<ArchivedModuleName[]> {
  return dedupeById(await fetchAllPages<ArchivedModuleName>(async (offset, limit) => db
    .from('modules')
    .select('id, parent_module_id, name, path')
    .eq('project_id', projectId)
    .not('archived_at', 'is', null)
    .order('id', { ascending: true })
    .range(offset, offset + limit - 1)));
}

// Live ATCs of the Project. Neither the explorer nor the table sorts ATCs, so
// fetch order is display order: creation order, as the unordered read
// returned them in practice.
export async function fetchTreeAtcs(db: Db, projectId: string): Promise<Atc[]> {
  return dedupeById(await fetchAllPages<Atc>(async (offset, limit) => {
    const { data, error } = await db
      .from('atcs')
      .select(TREE_ATC_COLUMNS)
      .eq('project_id', projectId)
      .is('archived_at', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    return { data: data as Atc[] | null, error };
  }));
}

// BK-601 — the Project's archived ATCs, for the opt-in tree only: a Module's archive
// takes its ATCs down and each must stay reachable. Nothing here touches the live read.
export type ArchivedTreeAtc = Atc & { archived_by: string | null, archive_batch_id: string | null };

export async function fetchTreeArchivedAtcs(db: Db, projectId: string): Promise<ArchivedTreeAtc[]> {
  return dedupeById(await fetchAllPages<ArchivedTreeAtc>(async (offset, limit) => {
    const { data, error } = await db
      .from('atcs')
      .select(`${TREE_ATC_COLUMNS}, archived_by, archive_batch_id`)
      .eq('project_id', projectId)
      .not('archived_at', 'is', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    return { data: data as ArchivedTreeAtc[] | null, error };
  }));
}

// Live stories of the given (live) modules. Batched by module, so every
// module's stories come back from one batch, in creation order.
export async function fetchTreeStories(db: Db, moduleIds: string[], options: TreeReadOptions = {}): Promise<UserStory[]> {
  return dedupeById(await fetchInBatches(moduleIds, async batch => fetchAllPages<UserStory>(async (offset, limit) => {
    const scoped = db
      .from('user_stories')
      .select('*')
      .in('module_id', batch);
    const { data, error } = await (options.includeArchived ? scoped : scoped.is('archived_at', null))
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    return { data: data as UserStory[] | null, error };
  })));
}

// Live ACs of the given (live) stories. `buildModuleTree` re-sorts each
// story's ACs by `position`.
export async function fetchTreeAcceptanceCriteria(
  db: Db,
  storyIds: string[],
  options: TreeReadOptions = {},
): Promise<AcceptanceCriterion[]> {
  return dedupeById(await fetchInBatches(storyIds, async batch => fetchAllPages<AcceptanceCriterion>(async (offset, limit) => {
    const scoped = db
      .from('acceptance_criteria')
      .select('*')
      .in('user_story_id', batch);
    const { data, error } = await (options.includeArchived ? scoped : scoped.is('archived_at', null))
      .order('position', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    return { data: data as AcceptanceCriterion[] | null, error };
  })));
}

// The Project's Tests for the explorer's Tests group (BK-27), newest first.
// BK-620: Tests carry no `project_id`, so the workspace's Tests are read with
// the Project of each chained ATC and only those whose WHOLE chain is in this
// Project are kept (`isTestChainInProject`, 0076's ALL-match rule). Before
// this, every Project of a workspace listed every Test of that workspace.
export async function fetchExplorerTests(
  db: Db,
  workspaceId: string,
  projectId: string,
): Promise<ExplorerTestSourceRow[]> {
  const rows = dedupeById(await fetchAllPages<ExplorerTestSourceRow>(async (offset, limit) => {
    const { data, error } = await db
      .from('tests')
      .select('id, title, created_at, tags, automation_status, test_steps(atcs(project_id))')
      .eq('workspace_id', workspaceId)
      // BK-596: the explorer Tests group and the Project Tests list offer a Test
      // for use, so an archived one is not listed and drops out of their totals.
      // It stays reachable at its own address.
      .is('archived_at', null)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + limit - 1);
    return { data: data as ExplorerTestSourceRow[] | null, error };
  }));
  return rows.filter(row => isTestChainInProject(
    row.test_steps.map(step => step.atcs?.project_id),
    projectId,
  ));
}
