import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';
import { UserStorySchema } from '../../../modules/[id]/user-stories/route.openapi';

const MoveBodySchema = z
  .object({
    module_id: z.string().uuid().describe('The destination: an active Module of the same project.'),
    dry_run: z.boolean().optional().describe('With `true`, answers the same counts or the same refusal the move would give, and writes nothing.'),
  })
  .openapi('UserStoryMoveBody');

const MovedUserStorySchema = z
  .object({
    user_story: UserStorySchema.describe('The story after the move, or as it is now on a dry run.'),
    changed: z.boolean().describe('False when the story is already in that Module. On a dry run, whether the move would change it.'),
    atcs_moved: z.number().int().describe('ATCs that change Module, archived ones included.'),
    atcs_archived: z.number().int().describe('How many of `atcs_moved` are archived.'),
  })
  .openapi('MovedUserStory');

function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorEnvelopeSchema } } };
}

registry.registerPath({
  method: 'post',
  path: '/api/v1/user-stories/{id}/move',
  tags: ['User Stories'],
  summary: 'Move a user story to another module',
  description: 'Bearer `atc:write` (or cookie session). Moves an active story with its acceptance criteria and ATCs to another active Module of the same project. An ATC already inside the destination branch keeps its Module. Every other ATC of the story, archived ones included, moves to the destination itself: its slug takes the new Module, and a live one gets a new `version`. Tests keep the same ATCs in the same order; existing Runs and Bugs keep what they recorded. All or nothing, with one `user_story.moved` event and one `atc.updated` event per live ATC that moved. Moving to the current Module is a 200 with `changed: false` and no event.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [{
    name: 'id',
    in: 'path',
    required: true,
    schema: { type: 'string', format: 'uuid' },
    description: 'The user story to move.',
  }],
  request: { body: { required: true, content: { 'application/json': { schema: MoveBodySchema } } } },
  responses: {
    200: { description: 'Moved, already there, or the result of a dry run.', content: { 'application/json': { schema: MovedUserStorySchema } } },
    400: errorResponse('Malformed story id, module id or JSON body.'),
    401: errorResponse('Not authenticated.'),
    403: errorResponse('Missing atc:write scope, a token of another workspace, or a read-only member. A Viewer gets `details.reason = forbidden_role`.'),
    404: errorResponse('Story not found, archived, or out of reach.'),
    409: errorResponse('Nothing written. `details.reason`: `atc_identifier_taken` (with `atc_id`, `atc_slug`, `atc_title`, `identifier`, `holder_atc_id`, `holder_atc_title`) or `concurrent_change` (retry).'),
    422: errorResponse('Nothing written. A missing `module_id`, or `details.reason`: `destination_archived`, `destination_invalid` (unknown, or in another project) or `project_read_only`.'),
  },
});
