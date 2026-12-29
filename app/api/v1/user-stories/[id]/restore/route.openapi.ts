import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

const RestoredUserStorySchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    changed: z.boolean().describe('False when the call changed nothing: the story was already active.'),
    user_stories: z.number().int().describe('One when the story came back, zero when nothing changed.'),
    acceptance_criteria: z.number().int(),
    atcs: z.number().int().describe('ATCs back. One whose Module is archived passes to that Module and is not counted.'),
  })
  .openapi('RestoredUserStory');

registry.registerPath({
  method: 'post',
  path: '/api/v1/user-stories/{id}/restore',
  tags: ['User Stories'],
  summary: 'Restore an archived user story',
  description: 'Bearer `atc:write` (or cookie session). Brings back the story with the acceptance criteria and ATCs its own removal took. Rows archived on their own before it stay archived, and an ATC whose Module is still archived stays with that Module. The story keeps its status and its criteria keep their positions. All or nothing, with one `user_story.restored` event per real change. Idempotent: restoring an active story is a 200 with `changed: false` and no event.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [{
    name: 'id',
    in: 'path',
    required: true,
    schema: { type: 'string', format: 'uuid' },
    description: 'The user story to restore.',
  }],
  responses: {
    200: { description: 'Restored, or already active.', content: { 'application/json': { schema: z.object({ restored: RestoredUserStorySchema }) } } },
    400: { description: 'Malformed id.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:write scope, a token bound to another workspace, or a read-only member of the workspace. A Viewer gets `details.reason = forbidden_role`.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Story not found, or out of reach.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    409: { description: 'Refused, nothing written. `details.reason`: `ancestor_archived` (with `ancestor_id`, `ancestor_name` of the nearest archived Module), `story_key_collision` (with `external_id`) or `concurrent_change` (retry).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'The project is read-only: it is over the workspace plan limit (`project_read_only`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
