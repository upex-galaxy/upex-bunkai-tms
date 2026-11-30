import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { seatLimitReached } from '../response';

export const INVITE_NOT_FOUND_MESSAGE = 'Invite not found or you lack permission.';
export const INVITE_ALREADY_ACCEPTED_MESSAGE = 'This invitation was already accepted, so it cannot be resent. The teammate is a member of the workspace.';

export interface RotatedInvite {
  id: string
  email: string
  role: string
  expires_at: string
  created_at: string
}

// BK-2844: a resend never touches accepted_at, so an accepted invitation stays
// accepted and keeps its single seat.
export async function rotateUnacceptedInvite(
  db: SupabaseClient<Database>,
  params: { workspaceId: string, inviteId: string, expiresAt: string },
): Promise<RotatedInvite> {
  const { workspaceId, inviteId, expiresAt } = params;
  const { data, error } = await db
    .from('workspace_invites')
    .update({ expires_at: expiresAt, revoked_at: null })
    .eq('id', inviteId)
    .eq('workspace_id', workspaceId)
    .is('accepted_at', null)
    .select('id, email, role, expires_at, created_at')
    .maybeSingle();

  if (error) {
    if (error.code === '45702') {
      throw await seatLimitReached(db, workspaceId);
    }
    throw new ApiError('internal_error', error.message);
  }
  if (data) {
    return data;
  }

  const { data: existing, error: lookupError } = await db
    .from('workspace_invites')
    .select('accepted_at')
    .eq('id', inviteId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (lookupError) {
    throw new ApiError('internal_error', lookupError.message);
  }
  if (existing?.accepted_at) {
    throw new ApiError('conflict', INVITE_ALREADY_ACCEPTED_MESSAGE, {
      details: { reason: 'invite_already_accepted' },
    });
  }
  throw new ApiError('not_found', INVITE_NOT_FOUND_MESSAGE);
}
