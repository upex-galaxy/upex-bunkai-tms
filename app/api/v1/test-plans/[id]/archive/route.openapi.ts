import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

const ArchiveStateSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    archived_at: z.string().datetime({ offset: true }).nullable().describe('When the plan was archived. Null once it is active again.'),
    archived_by: z.string().uuid().nullable().describe('Who archived it. Null once it is active again.'),
    changed: z.boolean().describe('False when the plan was already in the state the call asks for.'),
  })
  .openapi('TestPlanArchiveState');

const ArchiveResponseSchema = z
  .object({ test_plan: ArchiveStateSchema })
  .openapi('TestPlanArchiveResponse');

function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorEnvelopeSchema } } };
}

const SHARED_ERRORS = {
  400: errorResponse('Malformed test plan id.'),
  401: errorResponse('Caller is not signed in.'),
  403: errorResponse('Missing atc:write scope, a token of another workspace, or a Viewer (`details.reason = forbidden_role`).'),
  404: errorResponse('Test plan not found, or not visible to the caller.'),
  422: errorResponse('The project is read-only (`project_read_only`).'),
};

function idParam(description: string) {
  return { name: 'id', in: 'path' as const, required: true, schema: { type: 'string' as const, format: 'uuid' as const }, description };
}

registry.registerPath({
  method: 'post',
  path: '/api/v1/test-plans/{id}/archive',
  tags: ['Test Plans'],
  summary: 'Archive a test plan',
  description: 'Member-only (role >= member), whoever created or closed the plan. Archives an Open or Closed plan: it leaves the default list (`include_archived=true` returns it) and becomes read-only, so editing, closing, reopening, adding or removing Tests and attaching it to a Milestone answer 409 `test_plan_archived` until it is restored. Its status, verdict, summary, progress, Tests and Milestones do not change, its name stays reserved, and it can still be duplicated or detached from a Milestone. Each real change adds one `test_plan.archived` entry to the Activity Stream. Archiving an archived plan answers 200 with `changed: false`, keeps the first archiver and time, and adds no entry.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [idParam('The test plan to archive.')],
  responses: {
    200: { description: 'Archived, or already archived.', content: { 'application/json': { schema: ArchiveResponseSchema } } },
    ...SHARED_ERRORS,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/test-plans/{id}/restore',
  tags: ['Test Plans'],
  summary: 'Restore an archived test plan',
  description: 'Member-only (role >= member). Returns an archived plan to the default list with the status and Tests it had. Each real change adds one `test_plan.restored` entry to the Activity Stream. Restoring an active plan answers 200 with `changed: false` and adds no entry.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [idParam('The test plan to restore.')],
  responses: {
    200: { description: 'Restored, or already active.', content: { 'application/json': { schema: ArchiveResponseSchema } } },
    ...SHARED_ERRORS,
  },
});
