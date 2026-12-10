import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { describe, expect, it } from 'bun:test';
import { INVITE_ALREADY_ACCEPTED_MESSAGE, INVITE_NOT_FOUND_MESSAGE, rotateUnacceptedInvite } from './response';

const WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
const INVITE_ID = '11111111-1111-4111-8111-111111111111';
const EXPIRES_AT = '2026-12-07T00:00:00.000Z';
const TOKEN_HASH = 'a'.repeat(64);

const ROTATED = {
  id: INVITE_ID,
  email: 'invitee@example.test',
  role: 'member',
  expires_at: EXPIRES_AT,
  created_at: '2026-10-25T00:00:00.000Z',
};

interface RpcAnswer {
  data: unknown
  error: { code: string, message: string } | null
}

function fakeDb(answer: RpcAnswer) {
  const calls: Array<{ fn: string, args: Record<string, unknown> }> = [];
  const db = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return answer;
    },
    from: () => {
      throw new Error('resend must not touch tables directly');
    },
  } as unknown as SupabaseClient<Database>;
  return { db, calls };
}

async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  }
  catch (error) {
    if (error instanceof ApiError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

const params = { workspaceId: WORKSPACE_ID, inviteId: INVITE_ID, tokenHash: TOKEN_HASH, expiresAt: EXPIRES_AT };

describe('rotateUnacceptedInvite (BK-2844, migration 0157)', () => {
  it('should resend through the one-transaction function with the new secret and expiry', async () => {
    const { db, calls } = fakeDb({ data: ROTATED, error: null });

    const rotated = await rotateUnacceptedInvite(db, params);

    expect(rotated).toEqual(ROTATED);
    expect(calls).toEqual([{
      fn: 'bunkai_resend_workspace_invite',
      args: { p_workspace_id: WORKSPACE_ID, p_invite_id: INVITE_ID, p_token_hash: TOKEN_HASH, p_expires_at: EXPIRES_AT },
    }]);
  });

  it('should refuse an accepted invitation with 409 invite_already_accepted', async () => {
    const { db } = fakeDb({ data: null, error: { code: '45224', message: 'invite_already_accepted' } });

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('conflict');
    expect(error.message).toBe(INVITE_ALREADY_ACCEPTED_MESSAGE);
    expect(error.details).toEqual({ reason: 'invite_already_accepted' });
  });

  it('should answer 404 when the invitation is missing or the caller is not an admin', async () => {
    const { db } = fakeDb({ data: null, error: { code: 'P0002', message: 'invite_not_found' } });

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('not_found');
    expect(error.message).toBe(INVITE_NOT_FOUND_MESSAGE);
  });

  it('should map a seat cap refusal to seat_limit_reached', async () => {
    const { db } = fakeDb({ data: null, error: { code: '45702', message: 'seat_limit_reached' } });

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('seat_limit_reached');
  });

  it('should turn any other database error into internal_error', async () => {
    const { db } = fakeDb({ data: null, error: { code: 'XX000', message: 'boom' } });

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('internal_error');
  });
});
