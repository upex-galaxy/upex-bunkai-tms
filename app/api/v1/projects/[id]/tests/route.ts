import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { wantsArchivedRows } from '@lib/api/include-archived';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { loadProjectTests } from '@lib/tests/project-tests';

export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  const projectId = extractProjectId(request);
  if (!isUuid(projectId)) {
    throw new ApiError('bad_request', 'Project id must be a UUID.');
  }

  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'project', projectId);

  const { data: project, error } = await db
    .from('projects')
    .select('id, workspace_id')
    .eq('id', projectId)
    .maybeSingle();
  if (error) {
    throw new ApiError('internal_error', error.message);
  }
  if (!project) {
    throw new ApiError('not_found', 'Project not found.');
  }

  const tests = await loadProjectTests(
    db,
    { workspaceId: project.workspace_id, projectId: project.id },
    wantsArchivedRows(request),
  );
  return jsonResponse({ tests }, { status: 200 });
}, { auth: 'required', requires: ['atc:read'] });

function extractProjectId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/').filter(Boolean);
  return segments.at(-2) ?? '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
