import type { AcceptanceCriterion, Module, UserStory } from '@lib/types';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllPages } from '@lib/atcs/export-query';
import { batchIds, dedupeById, fetchTreeAcceptanceCriteria, fetchTreeStories } from '@lib/projects/workbench-tree-query';

type Db = SupabaseClient<Database>;

export type AnchoringModule = Pick<Module, 'id' | 'path' | 'name'>;

export interface AnchoringOptions {
  modules: AnchoringModule[]
  stories: UserStory[]
  storyAcs: Record<string, AcceptanceCriterion[]>
}

async function fetchModulesByPath(db: Db, projectId: string): Promise<AnchoringModule[]> {
  return dedupeById(await fetchAllPages<AnchoringModule>(async (offset, limit) => db
    .from('modules')
    .select('id, path, name')
    .eq('project_id', projectId)
    .is('archived_at', null)
    .order('path', { ascending: true })
    .order('id', { ascending: true })
    .range(offset, offset + limit - 1)));
}

function byCreation(a: UserStory, b: UserStory): number {
  if (a.created_at !== b.created_at) { return a.created_at < b.created_at ? -1 : 1; }
  return a.id < b.id ? -1 : 1;
}

export async function fetchAnchoringOptions(db: Db, projectId: string): Promise<AnchoringOptions> {
  const modules = await fetchModulesByPath(db, projectId);
  const stories = (await fetchTreeStories(db, modules.map(m => m.id))).sort(byCreation);
  const criteria = await fetchTreeAcceptanceCriteria(db, stories.map(s => s.id));

  const storyAcs: Record<string, AcceptanceCriterion[]> = Object.fromEntries(stories.map(s => [s.id, []]));
  for (const criterion of criteria) { storyAcs[criterion.user_story_id].push(criterion); }

  return { modules, stories, storyAcs };
}

export async function fetchCriteriaByIds(db: Db, criterionIds: string[]): Promise<AcceptanceCriterion[]> {
  const batches = await Promise.all(batchIds(criterionIds).map(async (batch) => {
    const { data, error } = await db.from('acceptance_criteria').select('*').in('id', batch);
    if (error) { throw new Error(error.message); }
    return data as AcceptanceCriterion[];
  }));
  return batches.flat().sort((a, b) => a.position - b.position);
}
