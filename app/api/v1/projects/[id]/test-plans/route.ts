import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { wantsArchivedRows } from '@lib/api/include-archived';
import { throwIfMemberBelowWriteRole } from '@lib/api/role-refusal';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { createTestPlan } from '@lib/supabase/rpc';
import { StatusFilterSchema } from '@lib/test-plans/close-view';
import { mapTestPlanRpcError } from '@lib/test-plans/errors';
import { TestPlanCreateBodySchema } from '@lib/test-plans/validation';

// GET  /api/v1/projects/{id}/test-plans — list a project's test plans, newest
//      first (id tie-break for a stable order). Visible to any workspace
//      member via the SELECT RLS policy (a non-member's cookie-scoped read
//      returns []), viewers included — read access is role-agnostic among
//      members (business-rules.md). BK-207: `?status=open|closed` filters on the
//      server, default All, applied in the query itself (before any paging) — an
//      unknown value is a 400, never a silent All.
// POST /api/v1/projects/{id}/test-plans — create a test plan (member+). The
//      SECURITY DEFINER RPC holds the rulebook (write gate, normalize +
//      length, uniqueness); this handler does parsing and error mapping only.
//
// HYBRID error model (mirrors the milestones + environments + bugs routes): a
// body-rule failure keeps the house `code` but carries a granular
// `details.reason`.

export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  const projectId = extractProjectId(request);
  if (!isUuid(projectId)) {
    throw new ApiError('bad_request', 'Project id must be a UUID.');
  }

  const { db } = getAuth(ctx);

  const rawStatus = new URL(request.url).searchParams.get('status');
  const status = rawStatus === null ? null : StatusFilterSchema.safeParse(rawStatus);
  if (status && !status.success) {
    throw new ApiError('bad_request', 'status must be "open" or "closed".');
  }

  // RLS scopes the read to test plans the caller can see (workspace members).
  // `created_at desc, id desc` is the deterministic order the list renders in
  // — a plan has no date axis the way a milestone does, so newest cycle
  // first. Served by test_plans_project_created_at_id_idx (migration 0073)
  // scanned backwards.
  let query = db
    .from('test_plans')
    .select('id, project_id, name, description, goal, status, created_by, created_at, verdict, summary, closed_by, closed_at, archived_at, archived_by')
    .eq('project_id', projectId);
  if (status?.success) {
    query = query.eq('status', status.data);
  }
  if (!wantsArchivedRows(request)) {
    query = query.is('archived_at', null);
  }
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });

  if (error) {
    throw new ApiError('internal_error', error.message);
  }

  return jsonResponse({ test_plans: data ?? [] }, { status: 200 });
  // Capability posture is mandatory — `lib/api/handler.ts` defines no default,
  // and `requires: []` would type-check while checking nothing.
}, { auth: 'required', requires: ['atc:read'] });

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const projectId = extractProjectId(request);
  if (!isUuid(projectId)) {
    throw new ApiError('bad_request', 'Project id must be a UUID.');
  }

  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'project', projectId);

  const payload: unknown = await request.json().catch(() => {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  });
  const body = TestPlanCreateBodySchema.parse(payload);

  // `bunkai_create_test_plan` carries NO p_actor_user_id — auth.uid() is read
  // directly, so this MUST go through the caller's own RLS-scoped client
  // (never `createAdminClient()`; a PAT's user-scoped JWT still carries
  // auth.uid() through this same path — ADR-0001 Path B). The member+ gate
  // and the case-insensitive uniqueness check both live inside the RPC and
  // its unique index: this route deliberately performs NO pre-check of
  // either, since an app-level duplicate check would reopen the concurrent
  // -create race the DB index closes (AC 2.6).
  const { data, error } = await createTestPlan(db, {
    projectId,
    name: body.name,
    description: body.description,
    goal: body.goal,
  });
  if (error) {
    await throwIfMemberBelowWriteRole(db, { table: 'projects', id: projectId }, error, 'Creating test plans requires the member role or higher.');
    mapTestPlanRpcError(error);
  }

  return jsonResponse({ test_plan: data }, { status: 201 });
}, { auth: 'required', requires: ['atc:write'] });

function extractProjectId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/');
  const idx = segments.lastIndexOf('projects');
  return idx >= 0 ? (segments[idx + 1] ?? '') : '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
