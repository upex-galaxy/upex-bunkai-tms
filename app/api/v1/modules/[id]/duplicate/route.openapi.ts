import { IDEMPOTENCY_409 } from '@lib/openapi/idempotency';
import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

const DuplicateBodySchema = z
  .object({
    new_name: z.string().optional().describe('2-80 chars, at least one letter or number. HTML tags are stripped first. Leave it out for the first free `<name> (copy)`, `<name> (copy 2)`, shortened to fit 80 characters.'),
  })
  .openapi('ModuleDuplicateBody');

const DuplicatedModuleSchema = z
  .object({
    id: z.string().uuid(),
    project_id: z.string().uuid(),
    parent_module_id: z.string().uuid().nullable(),
    path: z.string(),
    name: z.string(),
    position: z.number().int(),
    description: z.string().nullable(),
    created_at: z.string().datetime({ offset: true }),
  })
  .openapi('DuplicatedModule');

const CountsSchema = z
  .object({
    modules: z.number().int().describe('Modules created, the new top Module included.'),
    user_stories: z.number().int(),
    acceptance_criteria: z.number().int(),
    atcs: z.number().int(),
    atcs_skipped: z.number().int().describe('ATCs left out because they could not keep a valid User Story.'),
  })
  .openapi('ModuleDuplicateCounts');

function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorEnvelopeSchema } } };
}

registry.registerPath({
  method: 'post',
  path: '/api/v1/modules/{id}/duplicate',
  tags: ['Modules'],
  summary: 'Duplicate a module with its active structure',
  description: 'Bearer `atc:write` (or cookie session). Copies an active Module, its active sub-modules, User Stories, Acceptance Criteria and the ATCs placed in them, as the last sibling of the source. All or nothing. Copied Stories are `draft` with no Jira link; copied ATCs are `version` 1 and `unrun`. An ATC whose User Story sits above the source keeps that Story; one that cannot keep a valid Story is left out and counted. Archived rows, Tests, Runs, Bugs and history are never copied. Writes one `module.duplicated` event.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [
    {
      name: 'id',
      in: 'path',
      required: true,
      schema: { type: 'string', format: 'uuid' },
      description: 'The Module to duplicate.',
    },
    {
      name: 'Idempotency-Key',
      in: 'header',
      required: false,
      schema: { type: 'string', pattern: '^[\\w-]{8,128}$' },
      description: 'Optional. 8-128 chars, [a-zA-Z0-9_-]. A replay with the same key and payload returns the first result without a second copy; the same key with a different payload returns 409 `conflict`. Window: 24h. Without it, every call makes a new copy.',
    },
  ],
  request: { body: { required: false, content: { 'application/json': { schema: DuplicateBodySchema } } } },
  responses: {
    201: { description: 'Duplicated.', content: { 'application/json': { schema: z.object({ module: DuplicatedModuleSchema, counts: CountsSchema }) } } },
    400: errorResponse('Malformed id, JSON body or Idempotency-Key.'),
    401: errorResponse('Not authenticated.'),
    403: errorResponse('Missing atc:write scope, a token of another workspace, or a read-only member. A Viewer gets `details.reason = forbidden_role`.'),
    404: errorResponse('Module not found, archived, or out of reach.'),
    409: errorResponse(`Nothing written. \`details.reason\`: \`module_slug_duplicate\`, \`module_name_archived\` (with \`archived_module_id\`, \`archived_module_name\`) or \`concurrent_change\` (retry). Also: ${IDEMPOTENCY_409}`),
    422: errorResponse('Nothing written. `details.reason`: `name_too_short`, `name_too_long`, `name_no_alphanumeric`, `duplicate_limit_exceeded` (over 200 items), `source_atc_title_too_short` (with `atc_id`, `atc_slug`, `atc_title`) or `project_read_only`.'),
  },
});
