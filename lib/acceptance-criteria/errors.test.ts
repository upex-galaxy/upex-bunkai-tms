import type { ApiError } from '@lib/api/error-envelope';
import { describe, expect, test } from 'bun:test';
import { mapCriterionRpcError, mapCriterionWriteError } from './errors';

function refusal(run: () => never): ApiError {
  try {
    run();
  }
  catch (err) {
    return err as ApiError;
  }
  throw new Error('expected a refusal');
}

describe('BK-2094: a Viewer is told its role, not that it is no member', () => {
  test('the role gate of the insert, move and archive RPCs answers forbidden_role', () => {
    const err = refusal(() => mapCriterionRpcError({ code: '42501', message: 'forbidden' }));
    expect(err.status).toBe(403);
    expect(err.details).toEqual({ reason: 'forbidden_role' });
    expect(err.message).toBe('Changing acceptance criteria requires the member role or higher.');
  });

  test('an RLS denial on the title edit answers forbidden_role', () => {
    expect(refusal(() => mapCriterionWriteError({ code: '42501', message: 'permission denied' })).details).toEqual({ reason: 'forbidden_role' });
    expect(refusal(() => mapCriterionWriteError({ message: 'new row violates row-level security policy' })).details).toEqual({ reason: 'forbidden_role' });
  });

  test('a missing parent still answers 404', () => {
    const err = refusal(() => mapCriterionRpcError({ code: 'P0002', message: 'not_found' }, 'User story not found.'));
    expect(err.status).toBe(404);
    expect(err.message).toBe('User story not found.');
  });
});
