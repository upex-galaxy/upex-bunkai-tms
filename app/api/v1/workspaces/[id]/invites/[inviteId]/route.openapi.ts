import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

const ResendResponseSchema = z
  .object({
    invite: z.object({
      id: z.string().uuid(),
      email: z.string().email(),
      role: z.enum(['viewer', 'member', 'admin']),
      expires_at: z.string().datetime(),
      created_at: z.string().datetime(),
    }),
    token: z.string(),
    accept_url: z.string().url(),
    warning: z.string(),
  })
  .openapi('WorkspaceInviteResendResponse');

const DeleteResponseSchema = z
  .object({ ok: z.literal(true) })
  .openapi('WorkspaceInviteDeleteResponse');

const IdParam = {
  name: 'id',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const, format: 'uuid' as const },
};

const InviteIdParam = {
  name: 'inviteId',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const, format: 'uuid' as const },
};

registry.registerPath({
  method: 'post',
  path: '/api/v1/workspaces/{id}/invites/{inviteId}',
  tags: ['Invites'],
  summary: 'Rotate (resend) a workspace invite token',
  description: 'Generates a new secret + extends expiry by 7 days. Clears a prior revocation; an accepted invite cannot be resent (409 `invite_already_accepted`). Admin/owner only via RLS.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [IdParam, InviteIdParam],
  responses: {
    200: { description: 'Rotated invite.', content: { 'application/json': { schema: ResendResponseSchema } } },
    401: { description: 'Caller is not signed in.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Any of: the Bearer PAT lacks the `workspace:admin` capability; the PAT is not bound to any workspace (there is no global admin — ADR-0005); or the PAT is bound to a DIFFERENT workspace than `{id}`. The token-binding checks run before RLS, so a correctly-scoped RLS row does not rescue a mis-bound token. See ADR-0006.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Invite not found or no permission.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    409: { description: 'The invite was already accepted (`details.reason: invite_already_accepted`); nothing changes.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'Resending a revoked or expired invite would exceed the plan seat limit (`seat_limit_reached`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/v1/workspaces/{id}/invites/{inviteId}',
  tags: ['Invites'],
  summary: 'Revoke a workspace invite',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [IdParam, InviteIdParam],
  responses: {
    200: { description: 'Revoked.', content: { 'application/json': { schema: DeleteResponseSchema } } },
    401: { description: 'Caller is not signed in.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Any of: the Bearer PAT lacks the `workspace:admin` capability; the PAT is not bound to any workspace (there is no global admin — ADR-0005); or the PAT is bound to a DIFFERENT workspace than `{id}`. The token-binding checks run before RLS, so a correctly-scoped RLS row does not rescue a mis-bound token. See ADR-0006.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Invite not found or no permission.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
