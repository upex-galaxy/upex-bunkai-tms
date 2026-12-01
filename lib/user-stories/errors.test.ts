import type { ApiError } from '@lib/api/error-envelope';
import { fakeSupabase } from '@lib/billing/test-doubles';
import { describe, expect, test } from 'bun:test';
import { mapStoryWriteError, zeroRowStoryUpdateError } from './errors';

function refusal(run: () => never): ApiError {
  try {
    run();
  }
  catch (err) {
    return err as ApiError;
  }
  throw new Error('expected a refusal');
}

describe('BK-2842: a Viewer editing a user story is told its role', () => {
  test('an RLS denial on the write answers forbidden_role', () => {
    const err = refusal(() => mapStoryWriteError({ code: '42501', message: 'permission denied' }));
    expect(err.status).toBe(403);
    expect(err.details).toEqual({ reason: 'forbidden_role' });
    expect(err.message).toBe('Changing user stories requires the member role or higher.');
    expect(refusal(() => mapStoryWriteError({ message: 'new row violates row-level security policy' })).details).toEqual({ reason: 'forbidden_role' });
  });

  test('a duplicate Jira key is still a 409', () => {
    expect(refusal(() => mapStoryWriteError({ code: '23505', message: 'duplicate' })).status).toBe(409);
  });
});

describe('BK-2842: a story edit that touched no row', () => {
  function dbWith(row: { id: string } | null) {
    return fakeSupabase(call => (call.table === 'user_stories' ? { data: row, error: null } : undefined));
  }

  test('the story is still live: forbidden_role', async () => {
    const fake = dbWith({ id: 's-1' });
    const err = await zeroRowStoryUpdateError(fake.client, 's-1');
    expect(err.status).toBe(403);
    expect(err.details).toEqual({ reason: 'forbidden_role' });
    expect(fake.calls[0]?.filters).toEqual([['id', 'eq', 's-1'], ['archived_at', 'is', null]]);
  });

  test('the re-read fails: internal_error, never a 404 for a live story', async () => {
    const fake = fakeSupabase(() => ({ data: null, error: { message: 'boom' } }));
    const err = await zeroRowStoryUpdateError(fake.client, 's-1');
    expect(err.status).toBe(500);
  });

  test('archived or gone in between: 404', async () => {
    const err = await zeroRowStoryUpdateError(dbWith(null).client, 's-1');
    expect(err.status).toBe(404);
  });
});
