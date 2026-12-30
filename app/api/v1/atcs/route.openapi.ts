import { ATC_PRIORITIES, ATC_TECHNIQUES } from '@lib/atcs/validation';
import { IDEMPOTENCY_400, IDEMPOTENCY_409, IdempotencyKeyParam } from '@lib/openapi/idempotency';
import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

// BK-399 — the canonical value sets are declared once in `lib/atcs/validation`
// and re-used here so the published contract can never drift from the Zod
// schema the route actually enforces (or from the DB CHECKs in migration 0087).
const ATC_TECHNIQUES_ENUM = [...ATC_TECHNIQUES] as [string, ...string[]];
const ATC_PRIORITIES_ENUM = [...ATC_PRIORITIES] as [string, ...string[]];

// The omission-clears wording is shared verbatim with the PATCH body: on this
// PUT-style payload an omitted key is NOT "leave unchanged", it is "clear",
// exactly as `tags` already behaves. Matching is byte-exact and case-sensitive
// — a case-mismatched or whitespace-padded value is rejected 422, never coerced.
const CLEARS_ON_OMISSION_TECHNIQUE = 'Optional test-design technique. Omitted keys are cleared, not merged: sending `null` or omitting the key stores "not specified" (SQL NULL). Exact display label, case-sensitive, not trimmed.';
const CLEARS_ON_OMISSION_PRIORITY = 'Optional ATC priority (distinct from Bug severity). Omitted keys are cleared, not merged: sending `null` or omitting the key stores "not specified" (SQL NULL). Exact display label, case-sensitive, not trimmed.';

const AtcStepSchema = z
  .object({
    id: z.string().uuid(),
    position: z.number().int(),
    content: z.string(),
    input_data: z.string().nullable(),
    expected: z.string().nullable(),
  })
  .openapi('AtcStep');

const AtcAssertionSchema = z
  .object({
    id: z.string().uuid(),
    position: z.number().int(),
    content: z.string(),
  })
  .openapi('AtcAssertion');

const AtcSchema = z
  .object({
    id: z.string().uuid(),
    project_id: z.string().uuid(),
    module_id: z.string().uuid(),
    user_story_id: z.string().uuid(),
    slug: z.string().describe('`<module-slug>/atc-<8 hex>`. Computed once at creation, immutable across edits.'),
    title: z.string(),
    layer: z.enum(['UI', 'API', 'Unit']),
    technique: z.enum(ATC_TECHNIQUES_ENUM).nullable().describe('BK-399 — test-design technique that produced this ATC. `null` means "not specified"; it is never defaulted to a real value.'),
    priority: z.enum(ATC_PRIORITIES_ENUM).nullable().describe('BK-399 — ATC priority (distinct from Bug severity). `null` means "not specified".'),
    version: z.number().int().describe('Monotonic per ATC. Starts at 1, +1 per edit.'),
    status: z.enum(['pass', 'fail', 'blocked', 'skipped', 'running', 'unrun']).describe('The ATC\'s latest Run result, the value the workbench shows: `unrun` when no Run holds the ATC. Never the stored column, which has no writer.'),
    tags: z.array(z.string()),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    archived_at: z.string().datetime().nullable(),
    steps: z.array(AtcStepSchema),
    assertions: z.array(AtcAssertionSchema),
    acceptance_criterion_ids: z.array(z.string().uuid()),
  })
  .openapi('Atc');

const StepInput = z.object({
  position: z.number().int().describe('Integer, strictly increasing from 1.'),
  content: z.string().min(1).max(2048).describe('Up to 2 KB Markdown.'),
  input_data: z.string().max(2048).nullable().optional(),
  expected: z.string().max(2048).nullable().optional(),
});

const AssertionInput = z.object({
  content: z.string().min(1).max(2048),
});

const CreateBodySchema = z
  .object({
    title: z.string().min(3).max(200).describe('3-200 characters after trimming leading/trailing whitespace (BK-622).'),
    module_id: z.string().uuid(),
    user_story_id: z.string().uuid(),
    acceptance_criterion_ids: z.array(z.string().uuid()).min(1).describe('≥1; all must belong to user_story_id.'),
    layer: z.enum(['UI', 'API', 'Unit']),
    technique: z.enum(ATC_TECHNIQUES_ENUM).nullable().optional().describe(CLEARS_ON_OMISSION_TECHNIQUE),
    priority: z.enum(ATC_PRIORITIES_ENUM).nullable().optional().describe(CLEARS_ON_OMISSION_PRIORITY),
    tags: z.array(z.string()).max(10).optional(),
    steps: z.array(StepInput).min(1),
    assertions: z.array(AssertionInput).optional(),
  })
  .openapi('AtcCreateBody');

registry.registerPath({
  method: 'post',
  path: '/api/v1/atcs',
  tags: ['ATCs'],
  summary: 'Create an ATC with steps and assertions',
  description: 'Bearer `atc:write` (or cookie session). Transactional create across atcs + steps + assertions + AC links. Validates that every acceptance criterion belongs to the user story and the module is the user story\'s module or a descendant in the same project. Emits an `atc.created` event.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [IdempotencyKeyParam],
  request: { body: { required: true, content: { 'application/json': { schema: CreateBodySchema } } } },
  responses: {
    201: { description: 'ATC created.', content: { 'application/json': { schema: z.object({ atc: AtcSchema }) } } },
    400: { description: IDEMPOTENCY_400, content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:write scope or not a member. A Viewer gets `details.reason = forbidden_role`.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'User story or module not found.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    409: { description: `Slug collision (\`slug_collision\`), or the call crossed another change to the ATC's module (code \`conflict\`, \`details.reason: concurrent_change\`, nothing was created, retry), or: ${IDEMPOTENCY_409}`, content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'Validation failed (`steps_position_invalid`, `ac_outside_user_story`, `module_outside_project_subtree`, title/limits, unrecognized `technique` / `priority` — `validation_failed` with `details.reason` `technique_invalid` / `priority_invalid`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});

export { ATC_PRIORITIES_ENUM, ATC_TECHNIQUES_ENUM, AtcSchema, CLEARS_ON_OMISSION_PRIORITY, CLEARS_ON_OMISSION_TECHNIQUE };
