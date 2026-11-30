import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { throwIfProjectReadOnly } from '@lib/api/project-read-only';

// Shared Acceptance-Criterion error mapping (BK-15), used by both the scoped
// create/list route and the flat mutate route.

// Map an error from a SECURITY DEFINER rpc() call (insert / move / archive). The
// RPCs raise 42501 for a non-member too, so every caller MUST read the parent
// through RLS first (404 for a non-member) before calling the RPC.
export function mapCriterionRpcError(
  error: { code?: string, message: string },
  notFoundMessage = 'Acceptance criterion not found.',
): never {
  throwIfProjectReadOnly(error);
  if (error.code === '42501') {
    throw criterionForbiddenRole();
  }
  if (error.code === 'P0002') {
    throw new ApiError('not_found', notFoundMessage);
  }
  throw new ApiError('internal_error', error.message);
}

// Map a Postgrest error from a direct (RLS-scoped) title/description update —
// 42501 / an RLS denial means the caller is a viewer, not a member.
export function mapCriterionWriteError(error: { code?: string, message: string }): never {
  throwIfProjectReadOnly(error);
  if (error.code === '42501' || error.message.toLowerCase().includes('row-level security')) {
    throw criterionForbiddenRole();
  }
  throw new ApiError('internal_error', error.message);
}

// BK-2094: the caller already read the criterion, so naming its role discloses nothing.
export function criterionForbiddenRole(): ApiError {
  return new ApiError('forbidden', 'Changing acceptance criteria requires the member role or higher.', {
    details: { reason: 'forbidden_role' },
  });
}

// An RLS-scoped edit that touched no row: re-read so a concurrent archive is not reported as a role refusal.
export async function zeroRowCriterionUpdateError(db: SupabaseClient<Database>, id: string): Promise<ApiError> {
  const { data } = await db.from('acceptance_criteria').select('id, archived_at').eq('id', id).maybeSingle();
  if (!data) {
    return new ApiError('not_found', 'Acceptance criterion not found.');
  }
  if (data.archived_at !== null) {
    return new ApiError('conflict', 'Acceptance criterion is already archived.', {
      details: { reason: 'already_archived' },
    });
  }
  return criterionForbiddenRole();
}

export function criterionTitleMessage(reason: string): string {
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
