import type { ApiError } from '@lib/api/error-envelope';
import { describe, expect, test } from 'bun:test';
import { mapBugEvidenceRpcError } from './evidence-errors';

function refusal(error: { code?: string, message: string }): ApiError {
  try {
    mapBugEvidenceRpcError(error);
  }
  catch (err) {
    return err as ApiError;
  }
  throw new Error('expected a refusal');
}

describe('BK-2842: bug evidence refusals', () => {
  test('42501 comes after the RPC membership check, so it names the role', () => {
    const err = refusal({ code: '42501', message: 'forbidden' });
    expect(err.status).toBe(403);
    expect(err.details).toEqual({ reason: 'forbidden_role' });
    expect(err.message).toBe('Attaching evidence to a defect requires the member role or higher.');
  });

  test('a non-member still gets the non-disclosing 404', () => {
    const err = refusal({ code: 'P0002', message: 'project_not_found' });
    expect(err.status).toBe(404);
    expect(err.message).toBe('Project not found.');
  });
});
