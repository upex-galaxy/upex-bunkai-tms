import { TestPlanSchema } from '@app/api/v1/projects/[id]/test-plans/route.openapi';
import { IDEMPOTENCY_409, IdempotencyKeyParam } from '@lib/openapi/idempotency';
import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

const DuplicateBodySchema = z
  .object({
    name: z.string().describe('Required. 1–100 chars after normalize. Unique per project, case-insensitive.'),
    description: z.string().optional().describe('0–500 chars. Leave it out to keep the source\'s; send an empty string to clear it.'),
    goal: z.string().optional().describe('0–100 chars after normalize. Leave it out to keep the source\'s; send an empty string to clear it.'),
  })
  .openapi('TestPlanDuplicateBody');

const DuplicateResponseSchema = z
  .object({
    test_plan: TestPlanSchema,
    copied_count: z.number().int().describe('Tests copied into the new plan.'),
    left_out_count: z.number().int().describe('Archived Tests of the source that were not copied.'),
  })
  .openapi('TestPlanDuplicateResponse');

function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorEnvelopeSchema } } };
}

registry.registerPath({
  method: 'post',
  path: '/api/v1/test-plans/{id}/duplicate',
  tags: ['Test Plans'],
  summary: 'Duplicate a test plan with its active tests',
  description: 'Member-only (role >= member), whoever created the source. Copies an Open or Closed plan, archived or not, of the caller\'s workspace into a new Open plan of the same project, all or nothing. Every Test of the source that is not archived is copied in the source order and attributed to the caller, who becomes the creator of the new plan. The verdict, summary, closure and frozen progress of the source and its Milestones are never copied, and the source does not change.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [
    {
      name: 'id',
      in: 'path',
      required: true,
      schema: { type: 'string', format: 'uuid' },
      description: 'The test plan to duplicate.',
    },
    IdempotencyKeyParam,
  ],
  request: { body: { required: true, content: { 'application/json': { schema: DuplicateBodySchema } } } },
  responses: {
    201: { description: 'Duplicated.', content: { 'application/json': { schema: DuplicateResponseSchema } } },
    400: errorResponse('Malformed test plan id or JSON body, or missing/invalid Idempotency-Key (`idempotency_key_required`, `idempotency_key_invalid`).'),
    401: errorResponse('Caller is not signed in.'),
    403: errorResponse('Missing atc:write scope, a token of another workspace, or a Viewer (`details.reason = forbidden_role`).'),
    404: errorResponse('Test plan not found, or not visible to the caller.'),
    409: errorResponse(`A test plan with this name already exists in the project (\`details.reason = test_plan_name_taken\`), or an archived one holds it (\`test_plan_name_archived\`, with \`details.archived_name\`). Also: ${IDEMPOTENCY_409}`),
    422: errorResponse('Name, description or goal length, or a read-only project (`project_read_only`).'),
  },
});
