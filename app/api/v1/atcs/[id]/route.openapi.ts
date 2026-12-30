import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';
import {
  ATC_PRIORITIES_ENUM,
  ATC_TECHNIQUES_ENUM,
  AtcSchema,
  CLEARS_ON_OMISSION_PRIORITY,
  CLEARS_ON_OMISSION_TECHNIQUE,
} from '../route.openapi';

const StepInput = z.object({
  position: z.number().int().describe('Integer, strictly increasing from 1.'),
  content: z.string().min(1).max(2048),
  input_data: z.string().max(2048).nullable().optional(),
  expected: z.string().max(2048).nullable().optional(),
});

const AssertionInput = z.object({
  content: z.string().min(1).max(2048),
});

const UpdateBodySchema = z
  .object({
    title: z.string().min(3).max(200).describe('3-200 characters after trimming leading/trailing whitespace (BK-622).'),
    layer: z.enum(['UI', 'API', 'Unit']),
    technique: z.enum(ATC_TECHNIQUES_ENUM).nullable().optional().describe(CLEARS_ON_OMISSION_TECHNIQUE),
    priority: z.enum(ATC_PRIORITIES_ENUM).nullable().optional().describe(CLEARS_ON_OMISSION_PRIORITY),
    tags: z.array(z.string()).max(10).optional(),
    steps: z.array(StepInput).min(1),
    assertions: z.array(AssertionInput).optional(),
    acceptance_criterion_ids: z.array(z.string().uuid()).min(1),
  })
  .openapi('AtcUpdateBody');

const IdParam = {
  name: 'id',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const, format: 'uuid' as const },
};

const VersionParam = {
  name: 'X-If-Match',
  in: 'header' as const,
  required: false,
  schema: { type: 'string' as const },
  description:
    'Current version for optimistic locking. A mismatch returns 409. Uses a custom header instead of RFC 7232 `If-Match` because the Vercel edge intercepts `If-Match` and rewrites the response to 412 (BK-96); `If-Match` is still accepted as a fallback on non-Vercel deployments.',
};

registry.registerPath({
  method: 'patch',
  path: '/api/v1/atcs/{id}',
  tags: ['ATCs'],
  summary: 'Edit an ATC (full replace of steps and assertions)',
  description: 'Bearer `atc:write` (or cookie session). PUT-style full replace — omitted children are cleared, and so are omitted `technique` / `priority` (BK-399: an omitted key stores `null` = not specified, it does not preserve the previous value). An empty body is a 200 no-op (no version bump, no event). `user_story_id`, `module_id`, and `slug` are immutable. BK-21: edits propagate automatically to every Test that chains the ATC (Tests reference it by id, never copy its content), visible on the Test\'s next read. The response reports `affected_test_count` (DISTINCT chaining Tests — a Test that chains the ATC at multiple positions counts once; 0 for a no-op). Emits an `atc.updated` event carrying the in-transaction `affected_test_ids`.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [IdParam, VersionParam],
  request: { body: { required: false, content: { 'application/json': { schema: UpdateBodySchema } } } },
  responses: {
    200: {
      description: 'ATC updated (or no-op for an empty body).',
      content: {
        'application/json': {
          schema: z.object({
            atc: AtcSchema,
            version: z.number().int().describe('The ATC version after the edit (unchanged on a no-op).'),
            affected_test_count: z.number().int().describe('DISTINCT Tests that chain this ATC and now reflect the edit, archived ones included. 0 for a no-op.'),
            affected_archived_test_count: z.number().int().optional().describe('BK-596: how many of those Tests are archived (they run the edit once restored). Absent on a no-op.'),
          }),
        },
      },
    },
    400: { description: 'Malformed id, body, or X-If-Match.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:write scope or not a member. A Viewer gets `details.reason = forbidden_role`.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'ATC not found.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    409: { description: 'Version conflict (code `conflict`, `details.reason: version_conflict`), or the ATC is archived and must be restored first (`details.reason: atc_archived`), or the call crossed another change to the ATC or its module (`details.reason: concurrent_change`, nothing changed, retry).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'Validation failed (`steps_position_invalid`, `ac_outside_user_story`, title/limits, unrecognized `technique` / `priority` — `validation_failed` with `details.reason` `technique_invalid` / `priority_invalid`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/atcs/{id}',
  tags: ['ATCs'],
  summary: 'Read one ATC by id (expandable)',
  description: 'Bearer `atc:read` (or cookie session). Lean by default: the header fields only (no steps, assertions or acceptance criteria). `expand` is a comma-separated, case-insensitive list of `steps`, `assertions`, `acceptance_criteria`, `used_in` (repeated params are merged, duplicates and empty segments ignored); an unrecognised value is a 400 naming it. `acceptance_criteria` adds the anchored criteria rows; `used_in` adds the chaining Tests (empty array when none). A nonexistent, archived, or inaccessible ATC returns the same 404 (no existence leak). Read-only: no version bump, no event. Responses are `Cache-Control: private, no-store`.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [
    IdParam,
    {
      name: 'expand',
      in: 'query' as const,
      required: false,
      schema: { type: 'string' as const },
      description: 'Comma-separated: `steps,assertions,acceptance_criteria,used_in`.',
    },
  ],
  responses: {
    200: {
      description: 'The ATC (header only unless expanded).',
      content: { 'application/json': { schema: z.object({ atc: AtcSchema.partial({ steps: true, assertions: true, acceptance_criterion_ids: true }) }) } },
    },
    400: { description: 'Malformed id or unrecognised `expand` value.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Token lacks the `atc:read` scope.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'ATC not found (or archived, or not visible to the caller).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});

// BK-571 — the published "Soft-delete an ATC" operation. The restore half lives
// at /api/v1/atcs/{id}/restore.
registry.registerPath({
  method: 'delete',
  path: '/api/v1/atcs/{id}',
  tags: ['ATCs'],
  summary: 'Archive an ATC',
  description: 'Bearer `atc:write` (or cookie session). Archives one ATC: it leaves every surface that offers ATCs for reuse (lists, search, command palette, the Test chain picker), freezes until restored, and stays evidence in past Runs, Traceability and Defects. No Test chain is edited and nothing is destroyed. Idempotent: archiving an archived ATC is the same 204, with the first actor and timestamp kept and no new event. Emits one `atc.archived` event per real change.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [IdParam],
  responses: {
    204: { description: 'Archived.' },
    400: { description: 'Malformed id.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing `atc:write` scope, or not a writer of the owning workspace. A Viewer gets `details.reason = forbidden_role`.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'ATC not found.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    409: { description: 'The call crossed another change to the ATC or its module (code `conflict`, `details.reason: concurrent_change`). Nothing changed. Retry.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
