import { ErrorEnvelopeSchema, registry } from '@lib/openapi/registry';
import { BugArchiveResponseSchema } from '../archive/route.openapi';

registry.registerPath({
  method: 'post',
  path: '/api/v1/bugs/{id}/restore',
  tags: ['Bugs'],
  summary: 'Restore an archived defect',
  description: 'Bearer `atc:write` (or cookie session); member role or higher, not only who archived it. Returns the defect to the active lists, counts and heatmap with its status, severity, assignee and evidence unchanged. The one exception: an assignee who left the workspace or became a Viewer meanwhile was unassigned. A defect on an archived Module stays out of the active lists until the Module is restored too (`bug.module.archived_at`). One `bug.restored` activity event per real change, no notification, no Jira call. Restoring an active defect is a 200 with `changed: false` and no event.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'The defect to restore.' }],
  responses: {
    200: { description: 'Restored, or already active.', content: { 'application/json': { schema: BugArchiveResponseSchema } } },
    400: { description: 'Malformed id (`bad_request`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:write scope, a Viewer (`details.reason: forbidden_role`), or a token scoped to another workspace (`token_workspace_mismatch`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Defect not found, also returned to a caller who is not a member of its workspace (non-disclosing).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'The Project is over its workspace plan\'s limit and is read-only (`project_read_only`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
