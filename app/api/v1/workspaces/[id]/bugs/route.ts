import type { NextRequest } from 'next/server';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { readWorkspaceBugsPage } from './read-page';

// GET /api/v1/workspaces/{id}/bugs — every defect of the workspace across its
// Projects, most severe first then most recently filed, keyset paginated on
// (severity asc, created_at desc, id desc), with severity and status counts
// over the whole filtered set (BK-555). Defects on archived modules and
// archived defects (BK-3309) are not listed and not counted. Filters AND-compose and travel with the cursor;
// paging never stops before the last defect (no artificial cap).
//
//   ?project_id=<uuid>                     optional, one Project
//   ?status=<open,in_progress,...>         optional comma list, OR within
//   ?severity=<P1,P2,...>                  optional comma list, OR within
//   ?limit=<1..50>                         optional, default 50; out of range -> 422
//   ?cursor=<opaque>                       optional; malformed -> 400, never a
//                                          silent first page
//
// `workspace_bug_count` is the unfiltered count the sidebar badge shows, from
// the same helper, so AC-02 is checkable by API.
//
// Auth: cookie session or Bearer PAT holding `atc:read`, the floor every
// workspace read and the Project defect list use. Every read runs through the
// caller's own RLS-scoped client and the function is SECURITY INVOKER (0132),
// so a foreign, nonexistent or lost-membership workspace id returns the SAME
// empty `200` an empty workspace does, never an existence echo.

export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  return jsonResponse(await readWorkspaceBugsPage(request, getAuth(ctx).db, { archivedOnly: false }), { status: 200 });
}, { auth: 'required', requires: ['atc:read'] });
