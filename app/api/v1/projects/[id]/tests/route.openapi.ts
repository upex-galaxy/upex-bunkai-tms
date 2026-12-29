import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';
import { AUTOMATION_STATUSES } from '@lib/tests/automation-status';

const ProjectTestSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    created_at: z.string().datetime({ offset: true }),
    step_count: z.number().int().describe('How many ATCs the Test chains.'),
    tags: z.array(z.string()),
    automation_status: z.enum(AUTOMATION_STATUSES),
    archived_at: z.string().datetime({ offset: true }).nullable().optional().describe('Only with `include_archived=true`. Null while the Test is active.'),
    archived_by: z.string().uuid().nullable().optional().describe('Only with `include_archived=true`. Null while the Test is active, or when that account was deleted.'),
  })
  .openapi('ProjectTest');

registry.registerPath({
  method: 'get',
  path: '/api/v1/projects/{id}/tests',
  tags: ['Tests'],
  summary: 'List a project\'s Tests',
  description: 'Bearer `atc:read` (or cookie session). Any workspace member, viewers included. Returns every Test whose whole chain is in the Project, newest first; a Test that chains ATCs of two Projects is listed in neither. Active Tests only by default; `?include_archived=true` adds the archived ones and the `archived_at` and `archived_by` fields.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [
    { name: 'id', in: 'path' as const, required: true, schema: { type: 'string' as const, format: 'uuid' as const } },
    {
      name: 'include_archived',
      in: 'query' as const,
      required: false,
      schema: { type: 'string' as const, enum: ['true'] },
      description: 'Also return archived Tests. Off by default; any other value leaves them out.',
    },
  ],
  responses: {
    200: { description: 'The Project\'s Tests.', content: { 'application/json': { schema: z.object({ tests: z.array(ProjectTestSchema) }) } } },
    400: { description: 'Malformed project id.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Caller is not signed in.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:read scope, or a token bound to another workspace (`details.reason = token_workspace_mismatch`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Project not found, or out of reach.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
