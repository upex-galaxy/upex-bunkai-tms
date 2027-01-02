import { ApiError } from '@lib/api/error-envelope';
import { mapMilestonePlanRpcError } from '@lib/milestones/errors';
import { describe, expect, it } from 'bun:test';
import {
  mapTestPlanArchiveRpcError,
  mapTestPlanCloseRpcError,
  mapTestPlanDuplicateRpcError,
  mapTestPlanRpcError,
  mapTestPlanTestsRpcError,
} from './errors';

interface RpcError { code?: string, message: string, details?: string | null }

function caught(map: (error: RpcError) => never, error: RpcError): ApiError {
  try {
    map(error);
  }
  catch (thrown) {
    if (thrown instanceof ApiError) {
      return thrown;
    }
  }
  throw new Error('expected an ApiError');
}

describe('errors of an archived test plan', () => {
  const writes: [string, (error: RpcError) => never][] = [
    ['edit', mapTestPlanRpcError],
    ['close and reopen', mapTestPlanCloseRpcError],
    ['add and remove Tests', mapTestPlanTestsRpcError],
    ['attach to a milestone', mapMilestonePlanRpcError],
  ];
  for (const [name, map] of writes) {
    it(`refuses ${name} with 409 test_plan_archived`, () => {
      const error = caught(map, { code: '45607', message: 'test_plan_archived' });
      expect(error.status).toBe(409);
      expect(error.details).toEqual({ reason: 'test_plan_archived' });
    });
  }

  for (const [name, map] of [['create and rename', mapTestPlanRpcError], ['duplicate', mapTestPlanDuplicateRpcError]] as const) {
    it(`names the archived plan that holds the name on ${name}`, () => {
      const error = caught(map, { code: '45608', message: 'test_plan_name_archived', details: 'Release 1' });
      expect(error.status).toBe(409);
      expect(error.message).toBe('An archived test plan “Release 1” already has this name. Restore it or choose another name.');
      expect(error.details).toEqual({ reason: 'test_plan_name_archived', archived_name: 'Release 1' });
    });
  }

  it('keeps the generic message for a clash with an active plan', () => {
    const error = caught(mapTestPlanRpcError, { code: '45604', message: 'test_plan_name_taken' });
    expect(error.message).not.toContain('archived');
  });

  it('tells a Viewer which role the action needs', () => {
    const error = caught(mapTestPlanArchiveRpcError, { code: '42501', message: 'forbidden' });
    expect(error.status).toBe(403);
    expect(error.message).toBe('Archiving or restoring test plans requires the member role or higher.');
  });
});
