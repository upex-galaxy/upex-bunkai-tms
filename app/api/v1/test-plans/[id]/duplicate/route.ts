import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, withApiHandler } from '@lib/api/handler';
import { runIdempotentCreate } from '@lib/api/idempotent-create';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { duplicateTestPlan } from '@lib/supabase/rpc';
import { mapTestPlanDuplicateRpcError } from '@lib/test-plans/errors';
import { TestPlanDuplicateBodySchema } from '@lib/test-plans/validation';

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const testPlanId = extractTestPlanId(request);
  if (!isUuid(testPlanId)) {
    throw new ApiError('bad_request', 'Test plan id must be a UUID.');
  }

  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'test_plan', testPlanId);

  const payload: unknown = await request.json().catch(() => {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  });
  const body = TestPlanDuplicateBodySchema.parse(payload);

  return runIdempotentCreate({
    request,
    userId: principal.userId,
    endpoint: 'POST /api/v1/test-plans/{id}/duplicate',
    payload: { test_plan_id: testPlanId, name: body.name, description: body.description ?? null, goal: body.goal ?? null },
    execute: async () => {
      const { data, error } = await duplicateTestPlan(db, { testPlanId, ...body });
      if (error) {
        mapTestPlanDuplicateRpcError(error);
      }
      return data;
    },
  });
}, { auth: 'required', requires: ['atc:write'] });

function extractTestPlanId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/');
  const idx = segments.lastIndexOf('test-plans');
  return idx >= 0 ? (segments[idx + 1] ?? '') : '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
