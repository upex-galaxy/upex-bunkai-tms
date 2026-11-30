import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, withApiHandler } from '@lib/api/handler';
import { createAdminClient } from '@lib/supabase/admin';
import { buildJunitDownload, extractJunitRunId, isUuid, junitResponse } from './response';

export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  const runId = extractJunitRunId(new URL(request.url).pathname);
  if (!isUuid(runId)) {
    throw new ApiError('bad_request', 'Run id must be a UUID.');
  }

  const { principal } = getAuth(ctx);
  const download = await buildJunitDownload(createAdminClient(), { actorUserId: principal.userId, runId });
  return junitResponse(download);
}, { auth: 'required', requires: ['atc:read'] });
