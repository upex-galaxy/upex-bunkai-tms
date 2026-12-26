import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';
import { WorkspaceBugsParams, WorkspaceBugsSchema } from '../route.openapi';

const ArchivedWorkspaceBugsSchema = WorkspaceBugsSchema
  .extend({
    workspace_bug_count: z.number().int().describe('Every archived defect of the workspace the caller can see, unfiltered and exact.'),
  })
  .openapi('ArchivedWorkspaceBugs');

registry.registerPath({
  method: 'get',
  path: '/api/v1/workspaces/{id}/bugs/archived',
  tags: ['Workspaces'],
  summary: 'List the archived defects of a workspace, with who archived each one and when',
  description: 'Bearer `atc:read` (or cookie session), Viewers included. The same filters, order, paging and counts as `GET /api/v1/workspaces/{id}/bugs`, over archived defects only. Unlike the active list it also returns archived defects filed against an archived module, so each one can be found and restored. A foreign, nonexistent, or lost-membership workspace id returns the same empty `200` an empty workspace does.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: WorkspaceBugsParams,
  responses: {
    200: { description: 'One page of the workspace\'s archived defects (possibly empty), the filtered counts and the unfiltered count.', content: { 'application/json': { schema: ArchivedWorkspaceBugsSchema } } },
    400: { description: 'The workspace id is not a UUID, or the cursor is malformed (`bad_request`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:read scope.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'A filter value or `limit` is invalid (`validation_failed`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    500: { description: 'The defects could not be read (`internal_error`), never collapsed into an empty list.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
