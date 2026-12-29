import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { storyRestoreErrorFrom } from '@lib/user-stories/restore-errors';

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const storyId = extractStoryId(request);
  if (!isUuid(storyId)) {
    throw new ApiError('bad_request', 'Story id must be a UUID.');
  }

  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'user_story', storyId);

  const { data: existing, error: selError } = await db
    .from('user_stories')
    .select('id')
    .eq('id', storyId)
    .maybeSingle();
  if (selError) {
    throw new ApiError('internal_error', selError.message);
  }
  if (!existing) {
    throw new ApiError('not_found', 'Story not found.');
  }

  const { data, error } = await db.rpc('bunkai_restore_user_story', { p_story_id: storyId });
  if (error) {
    throw storyRestoreErrorFrom(error);
  }

  return jsonResponse({ restored: data }, { status: 200 });
}, { auth: 'required', requires: ['atc:write'] });

function extractStoryId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/').filter(Boolean);
  return segments.at(-2) ?? '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
