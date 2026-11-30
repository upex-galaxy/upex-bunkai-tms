import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { generateInviteToken, hashInviteToken } from '@lib/api/invite-tokens';
import { assertWorkspaceContext } from '@lib/api/principal';
import { createAdminClient } from '@lib/supabase/admin';
import { webUrl } from '@lib/urls';
import { seatLimitReached } from '../response';

// POST   /api/v1/workspaces/{id}/invites/{inviteId} — rotate the token
//                                                     (resend = same email,
//                                                     fresh secret + expiry).
// DELETE /api/v1/workspaces/{id}/invites/{inviteId} — revoke (sets revoked_at).
//
// Both routes are admin/owner-gated via RLS on `workspace_invites`. The
// service-role client is NOT used here so the policy is the source of truth
// for permission.

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const { workspaceId, inviteId } = extractIds(request);
  if (!isUuid(workspaceId) || !isUuid(inviteId)) {
    throw new ApiError('bad_request', 'workspace id and invite id must be UUIDs.');
  }

  const { principal, db } = getAuth(ctx);
  assertWorkspaceContext(principal, workspaceId);

  const newToken = generateInviteToken();
  const newHash = await hashInviteToken(newToken);
  const newExpiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();

  const { data, error } = await db
    .from('workspace_invites')
    .update({
      expires_at: newExpiresAt,
      revoked_at: null,
      accepted_at: null,
      accepted_by_user_id: null,
    })
    .eq('id', inviteId)
    .eq('workspace_id', workspaceId)
    .select('id, email, role, expires_at, created_at')
    .maybeSingle();

  if (error) {
    if (error.code === '45702') {
      throw await seatLimitReached(db, workspaceId);
    }
    throw new ApiError('internal_error', error.message);
  }
  if (!data) {
    throw new ApiError('not_found', 'Invite not found or you lack permission.');
  }

  // The RLS-gated update above proved the caller is a workspace admin, so the
  // service-role writes below are authorization-safe. Rotate the secret in the
  // sibling table first (QA/analytics cannot read it): if the stamp below fails,
  // the old token is already dead and the invite fails closed.
  const admin = createAdminClient();
  const { error: secretError } = await admin
    .from('workspace_invite_secrets')
    .upsert({ invite_id: inviteId, token_hash: newHash }, { onConflict: 'invite_id' });

  if (secretError) {
    throw new ApiError('internal_error', secretError.message);
  }

  // The caller now answers for this invite: accept re-validates its inviter
  // (BK-1589), and a resend must not hand out a link tied to an Admin who has
  // since lost the authority.
  const { error: stampError } = await admin
    .from('workspace_invites')
    .update({ invited_by_user_id: principal.userId })
    .eq('id', inviteId);

  if (stampError) {
    throw new ApiError('internal_error', stampError.message);
  }

  const acceptUrl = `${webUrl('/invites/accept')}?token=${encodeURIComponent(newToken)}`;

  return jsonResponse({
    invite: data,
    token: newToken,
    accept_url: acceptUrl,
    warning: 'Copy this URL now — the token cannot be retrieved later.',
  });
}, { auth: 'required', requires: ['workspace:admin'] });

export const DELETE = withApiHandler(async (request: NextRequest, ctx) => {
  const { workspaceId, inviteId } = extractIds(request);
  if (!isUuid(workspaceId) || !isUuid(inviteId)) {
    throw new ApiError('bad_request', 'workspace id and invite id must be UUIDs.');
  }

  const { principal, db } = getAuth(ctx);
  assertWorkspaceContext(principal, workspaceId);

  const { data, error } = await db
    .from('workspace_invites')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', inviteId)
    .eq('workspace_id', workspaceId)
    .select('id')
    .maybeSingle();

  if (error) {
    throw new ApiError('internal_error', error.message);
  }
  if (!data) {
    throw new ApiError('not_found', 'Invite not found or you lack permission.');
  }

  return jsonResponse({ ok: true });
}, { auth: 'required', requires: ['workspace:admin'] });

function extractIds(request: NextRequest): { workspaceId: string, inviteId: string } {
  const segments = new URL(request.url).pathname.split('/');
  const wsIdx = segments.lastIndexOf('workspaces');
  const invIdx = segments.lastIndexOf('invites');
  return {
    workspaceId: wsIdx >= 0 ? (segments[wsIdx + 1] ?? '') : '',
    inviteId: invIdx >= 0 ? (segments[invIdx + 1] ?? '') : '',
  };
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
