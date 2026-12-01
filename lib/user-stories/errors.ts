import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { throwIfProjectReadOnly } from '@lib/api/project-read-only';
import { forbiddenRole } from '@lib/api/role-refusal';

// Shared User-Story error mapping (BK-14), used by both the scoped create/list
// route and the flat mutate route.

// Map a Postgrest write error: 23505 = the partial unique index (duplicate Jira
// key in this project); 42501 / RLS = a member below the write role, since both
// callers read the story or its module through RLS first (404 to a non-member).
export function mapStoryWriteError(error: { code?: string, message: string }): never {
  throwIfProjectReadOnly(error);
  if (error.code === '23505') {
    throw new ApiError('conflict', 'This Jira issue is already linked to a story in this project.', {
      details: { reason: 'external_id_duplicate' },
    });
  }
  if (error.code === '42501' || error.message.toLowerCase().includes('row-level security')) {
    throw storyForbiddenRole();
  }
  throw new ApiError('internal_error', error.message);
}

export function storyForbiddenRole(): ApiError {
  return forbiddenRole('Changing user stories requires the member role or higher.');
}

// An RLS-scoped edit that touched no row: re-read so a concurrent archive is not reported as a role refusal.
export async function zeroRowStoryUpdateError(db: SupabaseClient<Database>, id: string): Promise<ApiError> {
  const { data, error } = await db.from('user_stories').select('id').eq('id', id).is('archived_at', null).maybeSingle();
  if (error) {
    return new ApiError('internal_error', error.message);
  }
  return data ? storyForbiddenRole() : new ApiError('not_found', 'Story not found.');
}

export function titleMessage(reason: string): string {
  switch (reason) {
    case 'title_required':
      return 'Title is required.';
    case 'title_too_short':
      return 'Title must be at least 3 characters.';
    case 'title_too_long':
      return 'Title must be at most 200 characters.';
    default:
      return 'Title is invalid.';
  }
}
