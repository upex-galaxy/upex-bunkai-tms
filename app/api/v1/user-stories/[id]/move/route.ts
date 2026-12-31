import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { storyMoveErrorFrom } from '@lib/user-stories/move-errors';
import { z } from 'zod';

const BodySchema = z.object({
  module_id: z.string(),
  dry_run: z.boolean().optional(),
});

interface MoveResult {
  user_story: Record<string, unknown>
  changed: boolean
  atcs_moved: number
  atcs_archived: number
}

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const storyId = extractStoryId(request);
  if (!isUuid(storyId)) {
    throw new ApiError('bad_request', 'Story id must be a UUID.');
  }

  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'user_story', storyId);

  const payload: unknown = await request.json().catch(() => {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  });
  const body = BodySchema.parse(payload);
  if (!isUuid(body.module_id)) {
    throw new ApiError('bad_request', 'Module id must be a UUID.');
  }

  const { data: existing, error: selError } = await db
    .from('user_stories')
    .select('id')
    .eq('id', storyId)
    .is('archived_at', null)
    .maybeSingle();
  if (selError) {
    throw new ApiError('internal_error', selError.message);
  }
  if (!existing) {
    throw new ApiError('not_found', 'Story not found.');
  }

  const { data, error } = await db.rpc('bunkai_move_user_story', {
    p_story_id: storyId,
    p_module_id: body.module_id,
    p_dry_run: body.dry_run ?? false,
  });
  if (error) {
    throw storyMoveErrorFrom(error);
  }

  const { user_story, changed, atcs_moved, atcs_archived } = data as unknown as MoveResult;
  return jsonResponse({ user_story, changed, atcs_moved, atcs_archived }, { status: 200 });
}, { auth: 'required', requires: ['atc:write'] });

function extractStoryId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/').filter(Boolean);
  return segments.at(-2) ?? '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
