import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { buildEntityHref } from '@lib/notifications/entity-routes';
import { isTestChainInProject } from '@lib/tests/project-scope';

export const LINKABLE_ACTIVITY_ENTITY_TYPES = ['atc', 'test', 'run', 'bug', 'milestone'] as const;

export type LinkableActivityEntityType = (typeof LINKABLE_ACTIVITY_ENTITY_TYPES)[number];

export interface ActivityItemRef {
  entityType: string
  entityId: string | null
}

export const ITEM_UNAVAILABLE_NOTE = '(no longer available)';

export function isLinkableActivityEntity(entityType: string): entityType is LinkableActivityEntityType {
  return (LINKABLE_ACTIVITY_ENTITY_TYPES as readonly string[]).includes(entityType);
}

export function activityItemKey(entityType: string, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export function buildActivityItemHref(params: {
  entityType: LinkableActivityEntityType
  entityId: string
  projectSlug: string
}): string {
  if (params.entityType === 'milestone') {
    return `/projects/${encodeURIComponent(params.projectSlug)}/milestones/${encodeURIComponent(params.entityId)}`;
  }
  return buildEntityHref(params.entityType, { projectSlug: params.projectSlug, entityId: params.entityId });
}

type Db = SupabaseClient<Database>;

function fail(message: string): never {
  throw new ApiError('internal_error', message);
}

async function projectIdsByRow(
  db: Db,
  table: 'atcs' | 'bugs' | 'runs' | 'milestones',
  ids: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) {
    return out;
  }
  const { data, error } = await db.from(table).select('id, project_id').in('id', ids);
  if (error) {
    fail(error.message);
  }
  for (const row of data ?? []) {
    out.set(row.id, row.project_id);
  }
  return out;
}

async function projectIdsByTest(db: Db, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) {
    return out;
  }
  const { data, error } = await db.from('test_steps').select('test_id, atcs(project_id)').in('test_id', ids);
  if (error) {
    fail(error.message);
  }
  const chains = new Map<string, Array<string | null>>();
  for (const step of data ?? []) {
    const chain = chains.get(step.test_id) ?? [];
    chain.push(step.atcs?.project_id ?? null);
    chains.set(step.test_id, chain);
  }
  for (const [testId, chain] of chains) {
    const first = chain[0];
    if (first && isTestChainInProject(chain, first)) {
      out.set(testId, first);
    }
  }
  return out;
}

export async function resolveActivityItemHrefs(
  db: Db,
  params: { workspaceId: string, refs: readonly ActivityItemRef[] },
): Promise<Map<string, string>> {
  const idsByType = new Map<LinkableActivityEntityType, Set<string>>();
  for (const ref of params.refs) {
    if (ref.entityId !== null && isLinkableActivityEntity(ref.entityType)) {
      const ids = idsByType.get(ref.entityType) ?? new Set<string>();
      ids.add(ref.entityId);
      idsByType.set(ref.entityType, ids);
    }
  }
  const idsOf = (type: LinkableActivityEntityType): string[] => [...(idsByType.get(type) ?? [])];

  const [atcs, bugs, runs, milestones, tests] = await Promise.all([
    projectIdsByRow(db, 'atcs', idsOf('atc')),
    projectIdsByRow(db, 'bugs', idsOf('bug')),
    projectIdsByRow(db, 'runs', idsOf('run')),
    projectIdsByRow(db, 'milestones', idsOf('milestone')),
    projectIdsByTest(db, idsOf('test')),
  ]);
  const projectIdsByType: Record<LinkableActivityEntityType, Map<string, string>> = {
    atc: atcs,
    bug: bugs,
    run: runs,
    milestone: milestones,
    test: tests,
  };

  const projectIds = [...new Set([atcs, bugs, runs, milestones, tests].flatMap(found => [...found.values()]))];
  const slugByProjectId = new Map<string, string>();
  if (projectIds.length > 0) {
    const { data, error } = await db
      .from('projects')
      .select('id, slug')
      .eq('workspace_id', params.workspaceId)
      .in('id', projectIds);
    if (error) {
      fail(error.message);
    }
    for (const project of data ?? []) {
      slugByProjectId.set(project.id, project.slug);
    }
  }

  const hrefs = new Map<string, string>();
  for (const [entityType, ids] of idsByType) {
    for (const entityId of ids) {
      const projectId = projectIdsByType[entityType].get(entityId);
      const projectSlug = projectId === undefined ? undefined : slugByProjectId.get(projectId);
      if (projectSlug !== undefined) {
        hrefs.set(activityItemKey(entityType, entityId), buildActivityItemHref({ entityType, entityId, projectSlug }));
      }
    }
  }
  return hrefs;
}
