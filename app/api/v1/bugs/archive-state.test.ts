import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, mock } from 'bun:test';

void mock.module('server-only', () => ({}));
const { performBugArchiveAction } = await import('./archive-state');
const { ApiError } = await import('@lib/api/error-envelope');

const BUG_ID = '11111111-1111-4111-8111-111111111111';

interface Rpc { data: unknown, error: { code?: string, message: string } | null }

function fakeDb(response: Rpc, options: { calls?: { fn: string, args: unknown }[], canRead?: boolean } = {}): SupabaseClient<Database> {
  return {
    rpc: async (fn: string, args: unknown) => {
      options.calls?.push({ fn, args });
      return response;
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: options.canRead ? { id: BUG_ID } : null, error: null }) }) }) }),
  } as unknown as SupabaseClient<Database>;
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(ApiError);
  return error as InstanceType<typeof ApiError>;
}

describe('performBugArchiveAction', () => {
  it.each([
    ['archive', 'bunkai_archive_bug'],
    ['restore', 'bunkai_restore_bug'],
  ] as const)('%s calls %s with the defect alone and returns the defect with changed', async (action, fn) => {
    const calls: { fn: string, args: unknown }[] = [];
    const payload = { bug: { id: BUG_ID }, changed: true };
    expect(await performBugArchiveAction(fakeDb({ data: payload, error: null }, { calls }), { bugId: BUG_ID, action })).toEqual(payload);
    expect(calls).toEqual([{ fn, args: { p_bug_id: BUG_ID } }]);
  });

  it('a repeated call is a success that changed nothing (AC-11, AC-17)', async () => {
    const payload = { bug: { id: BUG_ID }, changed: false };
    expect((await performBugArchiveAction(fakeDb({ data: payload, error: null }), { bugId: BUG_ID, action: 'archive' })).changed).toBe(false);
  });

  it('a Viewer gets 403 forbidden_role naming the role needed (AC-12)', async () => {
    const error = await refusal(performBugArchiveAction(fakeDb({ data: null, error: { code: '42501', message: 'forbidden' } }, { canRead: true }), { bugId: BUG_ID, action: 'restore' }));
    expect([error.status, error.details]).toEqual([403, { reason: 'forbidden_role' }]);
    expect(error.message).toBe('Restoring a defect requires the member role or higher.');
  });

  it('a non-member gets the non-disclosing 404 (AC-12)', async () => {
    const error = await refusal(performBugArchiveAction(fakeDb({ data: null, error: { code: 'P0002', message: 'bug_not_found' } }), { bugId: BUG_ID, action: 'archive' }));
    expect([error.status, error.message]).toEqual([404, 'Bug not found.']);
  });

  it('a read-only Project gets the existing read-only refusal (AC-12)', async () => {
    const error = await refusal(performBugArchiveAction(fakeDb({ data: null, error: { code: '45701', message: 'project_read_only' } }), { bugId: BUG_ID, action: 'archive' }));
    expect(error.code).toBe('project_read_only');
  });
});
