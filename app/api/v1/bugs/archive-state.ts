import type { Principal } from '@lib/api/principal';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { throwIfMemberBelowWriteRole } from '@lib/api/role-refusal';
import { mapBugRpcError } from '@lib/bugs/errors';
import { assertBugTokenWorkspace } from '@lib/bugs/token-workspace';
import { archiveBug, restoreBug } from '@lib/supabase/rpc';

export type BugArchiveAction = 'archive' | 'restore';

export interface BugArchiveResult {
  bug: Record<string, unknown>
  changed: boolean
}

const ROLE_REFUSAL: Record<BugArchiveAction, string> = {
  archive: 'Archiving a defect requires the member role or higher.',
  restore: 'Restoring a defect requires the member role or higher.',
};

export async function performBugArchiveAction(
  db: SupabaseClient<Database>,
  args: { bugId: string, action: BugArchiveAction },
): Promise<BugArchiveResult> {
  const call = args.action === 'archive' ? archiveBug : restoreBug;
  const { data, error } = await call(db, { bugId: args.bugId });
  if (error) {
    await throwIfMemberBelowWriteRole(db, { table: 'bugs', id: args.bugId }, error, ROLE_REFUSAL[args.action]);
    mapBugRpcError(error, { notFoundEntity: 'bug' });
  }
  return data as unknown as BugArchiveResult;
}

export async function handleBugArchiveAction(
  request: NextRequest,
  auth: { principal: Principal, db: SupabaseClient<Database> },
  action: BugArchiveAction,
): Promise<BugArchiveResult> {
  const bugId = new URL(request.url).pathname.split('/').filter(Boolean).at(-2) ?? '';
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(bugId)) {
    throw new ApiError('bad_request', 'Bug id must be a UUID.');
  }
  await assertBugTokenWorkspace(auth.principal, bugId);
  return performBugArchiveAction(auth.db, { bugId, action });
}
