import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';

type ScopeTable = 'projects' | 'modules' | 'user_stories' | 'atcs' | 'tests' | 'test_plans' | 'milestones' | 'bugs';

export type CallerScope = { workspaceId: string } | { table: ScopeTable, id: string };

export function forbiddenRole(message: string): ApiError {
  return new ApiError('forbidden', message, { details: { reason: 'forbidden_role' } });
}

function isWriteRefusal(error: { code?: string, message: string }): boolean {
  const message = error.message.toLowerCase();
  if (message.includes('permission denied for')) {
    return false;
  }
  return error.code === '42501' || message.includes('row-level security');
}

// BK-2842: only a member can read the scope through RLS, so naming its role discloses nothing to a non-member.
export async function throwIfMemberBelowWriteRole(
  db: SupabaseClient<Database>,
  scope: CallerScope,
  error: { code?: string, message: string },
  roleMessage: string,
): Promise<void> {
  if (!isWriteRefusal(error)) {
    return;
  }
  if (await callerIsMember(db, scope).catch(() => false)) {
    throw forbiddenRole(roleMessage);
  }
}

async function callerIsMember(db: SupabaseClient<Database>, scope: CallerScope): Promise<boolean> {
  if ('workspaceId' in scope) {
    const { data, error } = await db.rpc('bunkai_is_workspace_member', { ws_id: scope.workspaceId });
    return !error && data === true;
  }
  const { data, error } = await db.from(scope.table).select('id').eq('id', scope.id).maybeSingle();
  return !error && data !== null;
}
