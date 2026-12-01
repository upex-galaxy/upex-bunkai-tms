import type { ApiError } from '@lib/api/error-envelope';
import { mapTestPlanTestsRpcError } from '@lib/test-plans/errors';
import { describe, expect, test } from 'bun:test';

function refusal(code: string): ApiError {
  try {
    mapTestPlanTestsRpcError({ code, message: 'raw' });
  }
  catch (err) {
    return err as ApiError;
  }
  throw new Error('expected a refusal');
}

describe('BK-2842: adding or removing plan tests', () => {
  test('42501 comes after the RPC membership check, so it names the role', () => {
    const err = refusal('42501');
    expect(err.status).toBe(403);
    expect(err.details).toEqual({ reason: 'forbidden_role' });
    expect(err.message).toBe('Adding or removing tests in a test plan requires the member role or higher.');
  });

  test('a non-member still gets the non-disclosing 404', () => {
    expect(refusal('P0002').status).toBe(404);
  });
});
