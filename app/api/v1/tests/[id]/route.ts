import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { throwIfMemberBelowWriteRole } from '@lib/api/role-refusal';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { fetchChainLatestResults, withLatestResults } from '@lib/atcs/latest-run-result';
import { readVersionPrecondition } from '@lib/atcs/optimistic-lock';
import { createAdminClient } from '@lib/supabase/admin';
import { archiveTest, getTestExpanded, renameTest } from '@lib/supabase/rpc';
import { readChainLatestResults } from '@lib/tests/chain-latest-results';
import { mapTestRpcError, TEST_WRITE_ROLE_MESSAGE } from '@lib/tests/errors';
import { fetchTestChainProjectIds } from '@lib/tests/project-scope';
import { TEST_TITLE_MAX, TestRenameBodySchema, testTitleFault } from '@lib/tests/validation';

// GET /api/v1/tests/{id}?expand=atcs.steps,atcs.assertions — read-only expanded
// Test view (BK-32). Returns the Test header + the ordered chain of ATCs, each
// expanded inline with its ordered steps and assertions. Read auth only: viewer
// role suffices and the read-level membership re-check is enforced inside the
// SECURITY DEFINER RPC (`bunkai_get_test_expanded`). Non-disclosure (INV-3):
// missing, not-visible, and foreign-workspace Tests all collapse into one
// identical 404 (`not_found`) — never 403, never an existence echo. The
// `expand` query param is accepted for forward-compatibility and IGNORED; the
// response is always fully expanded in the MVP. BK-596: an archived Test keeps
// resolving, with `archived_at` set.

export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  const testId = extractTestId(request);
  if (!isUuid(testId)) {
    throw new ApiError('bad_request', 'Test id must be a UUID.');
  }

  const { principal } = getAuth(ctx);

  const supabase = createAdminClient();
  const { data, error } = await getTestExpanded(supabase, { actorUserId: principal.userId, testId });
  if (error) {
    mapTestRpcError(error);
  }

  const test = data as unknown as { atcs: { id: string, status: string }[] };
  let results;
  try {
    results = await fetchChainLatestResults(supabase, {
      actorUserId: principal.userId,
      projectIds: await fetchTestChainProjectIds(supabase, testId),
      atcIds: test.atcs.map(atc => atc.id),
    });
  }
  catch (readError) {
    throw new ApiError('internal_error', (readError as Error).message);
  }
  return jsonResponse({ test: { ...test, atcs: withLatestResults(test.atcs, results) } }, { status: 200 });
}, { auth: 'required', requires: ['atc:read'] });

// PATCH /api/v1/tests/{id} — rename a Test (BK-596, the published "update a
// Test" contract; the title is the only field a Test has to update). Same name
// rule as create. The version token rides `X-If-Match` (BK-96); a stale one is a
// 409 with `current_version`. An identical name after trimming is a 200 with
// `changed: false`, no version bump and no event. An archived Test answers 409
// `test_archived`. Auth: Bearer `atc:write` (or cookie).
export const PATCH = withApiHandler(async (request: NextRequest, ctx) => {
  const testId = extractTestId(request);
  if (!isUuid(testId)) {
    throw new ApiError('bad_request', 'Test id must be a UUID.');
  }
  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'test', testId);

  const raw = (await request.text()).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw === '' ? '{}' : raw);
  }
  catch {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  }
  const body = TestRenameBodySchema.parse(parsed);

  const fault = testTitleFault(body.title);
  if (fault === 'title_required') {
    throw new ApiError('validation_failed', 'A Test needs a name.', { details: { reason: 'title_required' } });
  }
  if (fault === 'title_too_long') {
    throw new ApiError('validation_failed', `Title must be ${TEST_TITLE_MAX} characters or fewer.`, { details: { reason: 'title_too_long' } });
  }

  const precondition = readVersionPrecondition(request.headers);
  if (!precondition.ok) {
    throw new ApiError('bad_request', 'X-If-Match must be a decimal integer version.');
  }

  const supabase = createAdminClient();
  const before = await readChainLatestResults(supabase, { actorUserId: principal.userId, testId }).catch(() => null);
  const { data, error } = await renameTest(supabase, {
    actorUserId: principal.userId,
    testId,
    title: body.title.trim(),
    ifMatch: precondition.version,
  });
  if (error) {
    await throwIfMemberBelowWriteRole(db, { table: 'tests', id: testId }, error, TEST_WRITE_ROLE_MESSAGE);
    mapTestRpcError(error);
  }
  const { changed, ...test } = data as unknown as { changed: boolean, atcs: { id: string, status: string }[] };
  const results = before ?? await readChainLatestResults(supabase, { actorUserId: principal.userId, testId }).catch((readError: Error) => {
    throw new ApiError('internal_error', readError.message);
  });
  return jsonResponse({ test: { ...test, atcs: withLatestResults(test.atcs, results) }, changed }, { status: 200 });
}, { auth: 'required', requires: ['atc:write'] });

// DELETE /api/v1/tests/{id} — archive one Test (BK-596, the published
// "Soft-delete a Test → 204 Archived" contract, BK-571's vocabulary). Recoverable
// through POST .../restore; nothing is destroyed, no Run, chain or Test Plan is
// edited. Idempotent: archiving an archived Test is the same 204, with the first
// actor and timestamp kept and no new event. Auth: Bearer `atc:write` (or cookie).
export const DELETE = withApiHandler(async (request: NextRequest, ctx) => {
  const testId = extractTestId(request);
  if (!isUuid(testId)) {
    throw new ApiError('bad_request', 'Test id must be a UUID.');
  }
  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'test', testId);
  const { error } = await archiveTest(createAdminClient(), { actorUserId: principal.userId, testId });
  if (error) {
    await throwIfMemberBelowWriteRole(db, { table: 'tests', id: testId }, error, TEST_WRITE_ROLE_MESSAGE);
    mapTestRpcError(error);
  }
  return new Response(null, { status: 204 });
}, { auth: 'required', requires: ['atc:write'] });

function extractTestId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/').filter(Boolean);
  return segments.at(-1) ?? '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
