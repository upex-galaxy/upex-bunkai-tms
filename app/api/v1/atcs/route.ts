import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, withApiHandler } from '@lib/api/handler';
import { runIdempotentCreate } from '@lib/api/idempotent-create';
import { throwIfMemberBelowWriteRole } from '@lib/api/role-refusal';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { ATC_WRITE_ROLE_MESSAGE, mapAtcRpcError } from '@lib/atcs/errors';
import { sanitizeAtcAssertions, sanitizeAtcSteps } from '@lib/atcs/sanitize';
import { AtcCreateBodySchema, stepPositionsError } from '@lib/atcs/validation';
import { createAdminClient } from '@lib/supabase/admin';
import { createAtc } from '@lib/supabase/rpc';

// POST /api/v1/atcs — create an ATC with its steps and assertions in one
// transactional call (BK-18). Auth: Bearer `atc:write` (or a cookie session).
// The SECURITY DEFINER RPC derives the project from the user story, validates
// the cross-entity rules (AC ∈ US, module ∈ US's project subtree), computes the
// immutable slug, writes atcs + children, and emits atc.created.

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const { principal, db } = getAuth(ctx);

  const payload: unknown = await request.json().catch(() => {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  });
  const body = AtcCreateBodySchema.parse(payload);

  // Step positions: integers, strictly increasing, starting at 1 — list offenders.
  const positionError = stepPositionsError(body.steps);
  if (positionError) {
    throw new ApiError('steps_position_invalid', 'Step positions must be integers, strictly increasing from 1.', {
      details: positionError,
    });
  }

  await assertResourceTokenWorkspace(principal, 'user_story', body.user_story_id);

  return runIdempotentCreate({
    request,
    userId: principal.userId,
    endpoint: 'POST /api/v1/atcs',
    payload: body,
    execute: async () => {
      const supabase = createAdminClient();
      const { data, error } = await createAtc(supabase, {
        actorUserId: principal.userId,
        moduleId: body.module_id,
        userStoryId: body.user_story_id,
        title: body.title.trim(),
        layer: body.layer,
        // BK-399 — optional classification. The schema defaults both to null, so an
        // omitted key creates the ATC "not specified" rather than dropping the field
        // silently between the parsed body and the RPC.
        technique: body.technique,
        priority: body.priority,
        tags: body.tags,
        steps: sanitizeAtcSteps(body.steps),
        assertions: sanitizeAtcAssertions(body.assertions),
        acIds: body.acceptance_criterion_ids,
      });
      if (error) {
        await throwIfMemberBelowWriteRole(db, { table: 'user_stories', id: body.user_story_id }, error, ATC_WRITE_ROLE_MESSAGE);
        mapAtcRpcError(error);
      }

      return { atc: data };
    },
  });
}, { auth: 'required', requires: ['atc:write'] });
