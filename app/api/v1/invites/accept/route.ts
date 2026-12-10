import type { Database } from '@lib/types/supabase';
import type { WorkspaceRole } from '@lib/workspaces/invites';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { hashInviteToken } from '@lib/api/invite-tokens';
import { createAdminClient } from '@lib/supabase/admin';
import { inviteAcceptAction } from '@lib/workspaces/invites';
import { z } from 'zod';
import {
  alreadyMember,
  invalidInviteToken,
  INVITE_ACCEPTED_MESSAGE,
  INVITE_EXPIRED_MESSAGE,
  INVITE_REVOKED_MESSAGE,
  redeemInvite,
} from './response';

// POST /api/v1/invites/accept — invitee redeems a raw token. The caller must
// be signed in. This route owns the token hash, the non-disclosure order and the
// email gate; the membership write and the invite stamp are one transaction in
// `bunkai_accept_workspace_invite` (migration 0118, BK-1589), which also refuses
// an invite whose inviter was removed or demoted since issuing it, and (0158)
// one whose token a resend replaced after this route looked it up.
//
// Email matching: the caller's auth email must equal the invite's email.
// Bypassing this would let a user redeem invites addressed to other people.

const BodySchema = z.object({
  token: z.string().min(8).max(256),
});

interface RedeemableInvite {
  id: string
  workspace_id: string
  email: string
  role: string
}

// Resolve a hashed token to an invite the caller may try to redeem, or throw.
//
// Order matters for non-disclosure. Workspace liveness is checked BEFORE the
// revoked / accepted / expired states: `bunkai_request_workspace_deletion`
// (0084) revokes pending invites rather than deleting them, so without this
// check a deleted workspace's invite answered 409 "Invite has been revoked."
// while a never-issued token answered 404 — telling an outsider the
// workspace once existed. A soft-deleted (or already purged) workspace now
// gets exactly the never-existed refusal, whatever state its invite is in.
// Invites to LIVE workspaces keep their specific 409 messages, which the
// invitee needs and which disclose nothing they were not already sent.
export async function resolveRedeemableInvite(
  db: SupabaseClient<Database>,
  tokenHash: string,
): Promise<RedeemableInvite> {
  // The token hash lives in a sibling table QA/analytics roles cannot read.
  // Resolve the invite id from the hash, then load the invite metadata.
  const { data: secret, error: secretError } = await db
    .from('workspace_invite_secrets')
    .select('invite_id')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (secretError) {
    throw new ApiError('internal_error', secretError.message);
  }
  if (!secret) {
    throw invalidInviteToken();
  }

  const { data: invite, error: lookupError } = await db
    .from('workspace_invites')
    .select('id, workspace_id, email, role, expires_at, accepted_at, revoked_at')
    .eq('id', secret.invite_id)
    .maybeSingle();

  if (lookupError) {
    throw new ApiError('internal_error', lookupError.message);
  }
  if (!invite) {
    throw invalidInviteToken();
  }

  const { data: workspace, error: workspaceError } = await db
    .from('workspaces')
    .select('deleted_at')
    .eq('id', invite.workspace_id)
    .maybeSingle();

  if (workspaceError) {
    throw new ApiError('internal_error', workspaceError.message);
  }
  if (!workspace || workspace.deleted_at) {
    throw invalidInviteToken();
  }

  if (invite.revoked_at) {
    throw new ApiError('conflict', INVITE_REVOKED_MESSAGE);
  }
  if (invite.accepted_at) {
    throw new ApiError('conflict', INVITE_ACCEPTED_MESSAGE);
  }
  if (new Date(invite.expires_at) < new Date()) {
    throw new ApiError('conflict', INVITE_EXPIRED_MESSAGE);
  }

  return { id: invite.id, workspace_id: invite.workspace_id, email: invite.email, role: invite.role };
}

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const { principal } = getAuth(ctx);
  const admin = createAdminClient();

  // Email-gated redemption: the caller's auth email must equal the invite's
  // email. Email lives in auth.users, so resolve it via the admin auth API
  // (works for cookie and PAT callers alike).
  const { data: caller, error: callerError } = await admin.auth.admin.getUserById(principal.userId);
  const callerEmail = caller?.user?.email ?? null;
  if (callerError || !callerEmail) {
    throw new ApiError('unauthorized', 'You must be signed in to accept an invite.');
  }

  const payload: unknown = await request.json().catch(() => {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  });
  const { token } = BodySchema.parse(payload);

  const tokenHash = await hashInviteToken(token);

  const invite = await resolveRedeemableInvite(admin, tokenHash);

  if (invite.email.toLowerCase() !== callerEmail.toLowerCase()) {
    throw new ApiError('forbidden', 'This invite was sent to a different email address.');
  }

  // BK-62: an accept must never demote. If the caller already holds an active
  // membership with an equal or higher role, refuse early; the RPC holds the same
  // rule under its lock, for a role that changes after this read.
  const { data: existingMember, error: existingError } = await admin
    .from('workspace_members')
    .select('role, status')
    .eq('workspace_id', invite.workspace_id)
    .eq('user_id', principal.userId)
    .maybeSingle();

  if (existingError) {
    throw new ApiError('internal_error', existingError.message);
  }

  const action = inviteAcceptAction(existingMember, invite.role as WorkspaceRole);
  if (action === 'reject_already_member') {
    throw alreadyMember();
  }

  const redeemed = await redeemInvite(admin, { inviteId: invite.id, userId: principal.userId, tokenHash });

  return jsonResponse({
    ok: true,
    workspace_id: redeemed.workspace_id,
    role: redeemed.role,
  });
}, {
  auth: 'authenticated',
  why: 'Deferred debt carried from BK-262 shift-left: the caller is not yet a member of the workspace when accepting an invite, so no capability-in-that-workspace check can apply.',
});
