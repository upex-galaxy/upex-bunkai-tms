import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, withApiHandler } from '@lib/api/handler';
import { buildRunsExport, parseRunExportParams, runsExportResponse } from '@lib/runs/runs-export';

export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  const projectId = extractProjectId(request);
  if (!isUuid(projectId)) {
    throw new ApiError('bad_request', 'Project id must be a UUID.');
  }

  const { db } = getAuth(ctx);
  const query = parseRunExportParams(request.nextUrl.searchParams);
  const download = await buildRunsExport(db, { projectId, query, now: new Date() });
  return runsExportResponse(download);
}, { auth: 'required', requires: ['atc:read'] });

function extractProjectId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/').filter(Boolean);
  return segments.at(-3) ?? '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
