import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';

// BK-2239: the write gate answers 42501 for a non-member and a Viewer alike; a Viewer already knows it is a member, so naming its role discloses nothing.
export async function isActiveViewerOfTestWorkspace(
  db: SupabaseClient<Database>,
  params: { testId: string, userId: string },
): Promise<boolean> {
  const { data: test } = await db
    .from('tests')
    .select('workspace_id')
    .eq('id', params.testId)
    .maybeSingle();
  if (!test) {
    return false;
  }

  const { data: workspace } = await db
    .from('workspaces')
    .select('deleted_at')
    .eq('id', test.workspace_id)
    .maybeSingle();
  if (!workspace || workspace.deleted_at) {
    return false;
  }

  const { data: membership } = await db
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', test.workspace_id)
    .eq('user_id', params.userId)
    .eq('status', 'active')
    .maybeSingle();
  return membership?.role === 'viewer';
}

export function automationStatusForbiddenRole(): ApiError {
  return new ApiError('forbidden', 'Changing a Test\'s automation status requires the member role or higher.', {
    details: { reason: 'forbidden_role' },
  });
}
