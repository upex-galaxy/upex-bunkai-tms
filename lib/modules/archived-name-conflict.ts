import type { getAuth } from '@lib/api/handler';
import { ApiError } from '@lib/api/error-envelope';

// Null on any other outcome so a sibling restored or deleted meanwhile keeps the plain duplicate answer.

export const MODULE_NAME_ARCHIVED = 'module_name_archived';

type Db = ReturnType<typeof getAuth>['db'];

export function archivedNameMessage(name: string): string {
  return `"${name}" was archived in this parent. Restore it, rename it, or show archived rows to find it.`;
}

export async function archivedNameConflict(
  db: Db,
  target: { projectId: string, path: string },
): Promise<ApiError | null> {
  const { data, error } = await db
    .from('modules')
    .select('id, name, archived_at')
    .eq('project_id', target.projectId)
    .eq('path', target.path)
    .maybeSingle();
  if (error || !data || data.archived_at === null) {
    return null;
  }
  return new ApiError('conflict', archivedNameMessage(data.name), {
    details: {
      reason: MODULE_NAME_ARCHIVED,
      archived_module_id: data.id,
      archived_module_name: data.name,
    },
  });
}
