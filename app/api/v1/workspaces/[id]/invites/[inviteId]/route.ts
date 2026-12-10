import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { generateInviteToken, hashInviteToken } from '@lib/api/invite-tokens';
import { assertWorkspaceContext } from '@lib/api/principal';
import { webUrl } from '@lib/urls';
import { rotateUnacceptedInvite } from './response';

// POST   /api/v1/workspaces/{id}/invites/{inviteId} — rotate the token
//                                                     (resend = same email,
//                                                     fresh secret + expiry;
//                                                     409 once accepted).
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

  const data = await rotateUnacceptedInvite(db, { workspaceId, inviteId, tokenHash: newHash, expiresAt: newExpiresAt });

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
