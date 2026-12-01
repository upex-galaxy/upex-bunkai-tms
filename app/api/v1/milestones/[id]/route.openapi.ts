import { MilestoneSchema } from '@app/api/v1/projects/[id]/milestones/route.openapi';
import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

// BK-205 — Milestones: edit. No DELETE — deletion is out of scope for this
// story (out-of-scope.md); the milestone domain ships default-deny on
// removal, same precedent 0031_runs.sql set for project_environments.
// BK-1899 retires a Milestone with POST .../archive instead (reversible).

const UpdateBodySchema = z
  .object({
    name: z.string().describe('1–100 chars after normalize. Unique per project, case-insensitive.'),
    target_date: z.string().describe('Calendar date (YYYY-MM-DD). Bounds (today-or-later, within 5 years) apply ONLY when this differs from the milestone\'s current stored value.'),
    description: z.string().optional().describe('0–500 chars. DEFAULTS TO EMPTY WHEN OMITTED, and the empty value is written straight through — omitting this field CLEARS an existing description with no warning and no way to recover it. Always resend the current description on an edit that is not meant to erase it.'),
  })
  .openapi('MilestoneUpdateBody');

const UpdateResponseSchema = z
  .object({ milestone: MilestoneSchema })
  .openapi('MilestoneUpdateResponse');

const IdParam = {
  name: 'id',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const, format: 'uuid' as const },
};

registry.registerPath({
  method: 'patch',
  path: '/api/v1/milestones/{id}',
  tags: ['Milestones'],
  summary: 'Edit a milestone',
  description:
    'Member-only (role >= member). Same normalize/length rules as create. The target-date bounds (today-or-later, within 5 years) are enforced ONLY when the submitted date differs from the milestone\'s current stored value — an unchanged past-dated milestone stays editable (e.g. a description-only edit). Non-members receive a non-disclosing 404; a member with only the viewer role receives 403.\n\nThis is a FULL REPLACE, not a partial patch: `description` defaults to empty when omitted, so a body carrying only `name` and `target_date` silently CLEARS an existing description. Send all three fields on every edit.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [IdParam],
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateBodySchema } },
    },
  },
  responses: {
    200: {
      description: 'Milestone updated.',
      content: { 'application/json': { schema: UpdateResponseSchema } },
    },
    400: { description: 'Malformed milestone id or invalid JSON body.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Caller is not signed in.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:write scope or not a member. A Viewer gets `details.reason = forbidden_role`.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Milestone not found (or not visible to the caller).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    409: { description: 'The milestone is archived and read-only until restored (`milestone_archived`), a milestone with this name already exists in the project (`milestone_name_taken`), or an archived milestone holds it (`milestone_name_archived`, with `details.archived_name` naming it).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'Validation failed (name/description length, or target date out of bounds when changed).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
