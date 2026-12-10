import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { seatLimitReached } from '../response';

export const INVITE_NOT_FOUND_MESSAGE = 'Invite not found or you lack permission.';
export const INVITE_ALREADY_ACCEPTED_MESSAGE = 'This invitation was already accepted, so it cannot be resent. Send a new invitation instead.';

export interface RotatedInvite {
  id: string
  email: string
  role: string
  expires_at: string
  created_at: string
}

// Resend is one transaction in `bunkai_resend_workspace_invite` (migration 0157):
// the invite row is locked, an accepted invitation is refused, and expiry,
// inviter and token secret change together, so the old link dies in the same
// instant the new one is born. A signed-in admin calls it with their own client.
export async function rotateUnacceptedInvite(
  db: SupabaseClient<Database>,
  params: { workspaceId: string, inviteId: string, tokenHash: string, expiresAt: string },
): Promise<RotatedInvite> {
  const { workspaceId, inviteId, tokenHash, expiresAt } = params;
  const { data, error } = await db.rpc('bunkai_resend_workspace_invite', {
    p_workspace_id: workspaceId,
    p_invite_id: inviteId,
    p_token_hash: tokenHash,
    p_expires_at: expiresAt,
  });

  if (error) {
    if (error.code === '45702') {
      throw await seatLimitReached(db, workspaceId);
    }
    if (error.code === '45224') {
      throw new ApiError('conflict', INVITE_ALREADY_ACCEPTED_MESSAGE, {
        details: { reason: 'invite_already_accepted' },
      });
    }
    if (error.code === 'P0002') {
      throw new ApiError('not_found', INVITE_NOT_FOUND_MESSAGE);
    }
    throw new ApiError('internal_error', error.message);
  }

  return data as unknown as RotatedInvite;
}
