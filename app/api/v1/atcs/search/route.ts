import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { fetchLatestResults, withLatestResults } from '@lib/atcs/latest-run-result';
import { atcSearchText, parseAtcSearchParams } from '@lib/atcs/search-validation';
import { createAdminClient } from '@lib/supabase/admin';
import { searchAtcs } from '@lib/supabase/rpc';

// GET /api/v1/atcs/search — project-scoped full-text search + autocomplete
// over ATCs (BK-20). Auth: Bearer `atc:read` (or a cookie session). The
// SECURITY DEFINER RPC restricts results to the actor's active workspace
// memberships AND to the single project the caller names — any caller-supplied
// workspace scope is ignored, and a project the actor can't reach returns an
// empty set. Ranks by relevance × recency. Zero matches return `{ items: [] }`,
// never a 404.
//
//   ?query=<text>       required, ≥1 char after trim (empty → 422 validation)
//   ?project_id=<uuid>  required — scopes the search to one project
//   ?module_id=<uuid>   optional — narrows to that module's subtree
//   ?layer=UI|API|Unit  optional
//   ?technique=<label>  optional — BK-399, exact display label, case-sensitive
//   ?priority=<label>   optional — BK-399, same strictness
//   ?limit=<1..50>      optional, default 20 (out of range → 422 validation)
//
// BK-399 — `query` and `project_id` stay REQUIRED. The two classification
// params narrow a search; they do not turn this into a list endpoint, and there
// is no null-sentinel for "unspecified" (that filter is client-side only).
//
// BK-2486 — each item's `status` is the ATC's latest Run result (`pass` | `fail`
// | `blocked` | `skipped` | `running` | `unrun`), never the stored column.

export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  const { principal } = getAuth(ctx);

  const query = parseAtcSearchParams(request.nextUrl.searchParams);

  const supabase = createAdminClient();
  const { data, error } = await searchAtcs(supabase, {
    actorUserId: principal.userId,
    query: atcSearchText(query.query),
    projectId: query.project_id,
    moduleId: query.module_id ?? null,
    layer: query.layer ?? null,
    technique: query.technique ?? null,
    priority: query.priority ?? null,
    limit: query.limit,
  });
  if (error) {
    throw new ApiError('internal_error', error.message);
  }

  // The RPC returns a jsonb array (already isolated, ranked, and capped). Its
  // `status` is the stored column, which has no writer (BK-2486): each hit takes
  // the latest Run result instead, read for exactly the ids that came back.
  const items = (data ?? []) as unknown as { id: string, status: string }[];
  if (items.length === 0) {
    return jsonResponse({ items }, { status: 200 });
  }
  let results;
  try {
    results = await fetchLatestResults(supabase, {
      actorUserId: principal.userId,
      projectId: query.project_id,
      atcIds: items.map(item => item.id),
    });
  }
  catch (readError) {
    throw new ApiError('internal_error', (readError as Error).message);
  }
  return jsonResponse({ items: withLatestResults(items, results) }, { status: 200 });
}, { auth: 'required', requires: ['atc:read'] });
