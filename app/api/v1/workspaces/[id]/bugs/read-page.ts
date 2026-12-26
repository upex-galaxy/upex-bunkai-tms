import type { WorkspaceBugsPage } from '@lib/bugs/workspace-bugs-constants';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { decodeBugsCursor } from '@lib/bugs/list-cursor';
import { listWorkspaceBugs } from '@lib/bugs/workspace-bugs';
import { parseWorkspaceBugsParams } from '@lib/bugs/workspace-bugs-validation';

export async function readWorkspaceBugsPage(
  request: NextRequest,
  db: SupabaseClient<Database>,
  options: { archivedOnly: boolean },
): Promise<WorkspaceBugsPage> {
  const workspaceId = extractWorkspaceId(request);
  if (!isUuid(workspaceId)) {
    throw new ApiError('bad_request', 'Workspace id must be a UUID.');
  }

  const query = parseWorkspaceBugsParams(request.nextUrl.searchParams);

  let cursor = null;
  if (query.cursor !== undefined) {
    const decoded = decodeBugsCursor(query.cursor);
    if (!decoded.ok) {
      throw new ApiError('bad_request', 'The cursor is not a valid page token.');
    }
    cursor = decoded.cursor;
  }

  const result = await listWorkspaceBugs(db, {
    workspaceId,
    projectId: query.project_id ?? null,
    statuses: query.status ?? null,
    severities: query.severity ?? null,
    limit: query.limit,
    cursor,
    archivedOnly: options.archivedOnly,
  });
  // A failed read never leaves here as an empty list: that is the answer for
  // an empty workspace, and a client could not tell the two apart.
  if (!result.ok) {
    throw new ApiError('internal_error', 'The workspace\'s defects could not be read.');
  }

  return result.page;
}

function extractWorkspaceId(request: NextRequest): string {
  // `/api/v1/workspaces/{id}/bugs` -> the segment right after "workspaces".
  const segments = new URL(request.url).pathname.split('/');
  const idx = segments.lastIndexOf('workspaces');
  return idx >= 0 ? (segments[idx + 1] ?? '') : '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
