import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';
import { BugDetailSchema } from '../../route.openapi';

export const BugArchiveResponseSchema = z
  .object({
    bug: BugDetailSchema,
    changed: z.boolean().describe('False when the call changed nothing: the defect was already in the state the call asks for.'),
  })
  .openapi('BugArchiveResponse');

registry.registerPath({
  method: 'post',
  path: '/api/v1/bugs/{id}/archive',
  tags: ['Bugs'],
  summary: 'Archive a defect',
  description: 'Bearer `atc:write` (or cookie session); member role or higher. Archives a defect of any status and keeps its status, severity, assignee, evidence, Run and step links. Archived defects leave every active list, count, search, the Module heatmap and the Story traceability report, and are read-only: a correction, an assignment or a status change answers 409 `bug_archived`. One `bug.archived` activity event per real change, no notification, no Jira call. Archiving an archived defect is a 200 with `changed: false` and no event.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'The defect to archive.' }],
  responses: {
    200: { description: 'Archived, or already archived.', content: { 'application/json': { schema: BugArchiveResponseSchema } } },
    400: { description: 'Malformed id (`bad_request`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:write scope, a Viewer (`details.reason: forbidden_role`), or a token scoped to another workspace (`token_workspace_mismatch`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Defect not found, also returned to a caller who is not a member of its workspace (non-disclosing).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'The Project is over its workspace plan\'s limit and is read-only (`project_read_only`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
