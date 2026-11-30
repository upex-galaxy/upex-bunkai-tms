import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { describe, expect, it } from 'bun:test';
import { INVITE_ALREADY_ACCEPTED_MESSAGE, INVITE_NOT_FOUND_MESSAGE, rotateUnacceptedInvite } from './response';

const WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
const INVITE_ID = '11111111-1111-4111-8111-111111111111';
const EXPIRES_AT = '2026-12-07T00:00:00.000Z';

interface InviteRow {
  id: string
  workspace_id: string
  email: string
  role: string
  expires_at: string
  created_at: string
  accepted_at: string | null
  accepted_by_user_id: string | null
  revoked_at: string | null
}

function row(overrides: Partial<InviteRow> = {}): InviteRow {
  return {
    id: INVITE_ID,
    workspace_id: WORKSPACE_ID,
    email: 'invitee@example.test',
    role: 'member',
    expires_at: '2026-11-01T00:00:00.000Z',
    created_at: '2026-10-25T00:00:00.000Z',
    accepted_at: null,
    accepted_by_user_id: null,
    revoked_at: null,
    ...overrides,
  };
}

// Honours eq / is like PostgREST, so dropping the accepted_at filter updates the row.
function fakeDb(table: InviteRow[], updateError: { code: string, message: string } | null = null) {
  const updates: Array<Record<string, unknown>> = [];
  const db = {
    from: () => {
      const filters: Array<(r: InviteRow) => boolean> = [];
      let patch: Record<string, unknown> | null = null;
      const chain = {
        update: (values: Record<string, unknown>) => {
          patch = values;
          return chain;
        },
        select: () => chain,
        eq: (column: keyof InviteRow, value: unknown) => {
          filters.push(r => r[column] === value);
          return chain;
        },
        is: (column: keyof InviteRow, value: null) => {
          filters.push(r => r[column] === value);
          return chain;
        },
        maybeSingle: async () => {
          const match = table.find(r => filters.every(f => f(r))) ?? null;
          if (patch) {
            if (updateError) {
              return { data: null, error: updateError };
            }
            updates.push(patch);
            if (match) {
              Object.assign(match, patch);
            }
          }
          return { data: match, error: null };
        },
      };
      return chain;
    },
  } as unknown as SupabaseClient<Database>;
  return { db, updates };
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

const params = { workspaceId: WORKSPACE_ID, inviteId: INVITE_ID, expiresAt: EXPIRES_AT };

describe('rotateUnacceptedInvite (BK-2844)', () => {
  it('should refuse an accepted invitation with 409 invite_already_accepted and leave it accepted', async () => {
    const accepted = row({ accepted_at: '2026-10-26T00:00:00.000Z', accepted_by_user_id: 'u-1' });
    const { db } = fakeDb([accepted]);

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('conflict');
    expect(error.message).toBe(INVITE_ALREADY_ACCEPTED_MESSAGE);
    expect(error.details).toEqual({ reason: 'invite_already_accepted' });
    expect(accepted.accepted_at).toBe('2026-10-26T00:00:00.000Z');
    expect(accepted.accepted_by_user_id).toBe('u-1');
    expect(accepted.expires_at).toBe('2026-11-01T00:00:00.000Z');
  });

  it('should rotate a pending invitation and extend its expiry', async () => {
    const pending = row();
    const { db, updates } = fakeDb([pending]);

    const rotated = await rotateUnacceptedInvite(db, params);

    expect(rotated.id).toBe(INVITE_ID);
    expect(pending.expires_at).toBe(EXPIRES_AT);
    expect(updates).toEqual([{ expires_at: EXPIRES_AT, revoked_at: null }]);
  });

  it('should still resend a revoked invitation as a fresh link', async () => {
    const revoked = row({ revoked_at: '2026-10-27T00:00:00.000Z' });
    const { db } = fakeDb([revoked]);

    await rotateUnacceptedInvite(db, params);

    expect(revoked.revoked_at).toBeNull();
    expect(revoked.expires_at).toBe(EXPIRES_AT);
  });

  it('should still resend an expired invitation with a new expiry', async () => {
    const expired = row({ expires_at: '2026-01-01T00:00:00.000Z' });
    const { db } = fakeDb([expired]);

    await rotateUnacceptedInvite(db, params);

    expect(expired.expires_at).toBe(EXPIRES_AT);
  });

  it('should refuse an invitation that was accepted and later revoked', async () => {
    const both = row({ accepted_at: '2026-10-26T00:00:00.000Z', revoked_at: '2026-10-28T00:00:00.000Z' });
    const { db } = fakeDb([both]);

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('conflict');
    expect(both.revoked_at).toBe('2026-10-28T00:00:00.000Z');
  });

  it('should never write accepted_at or accepted_by_user_id', async () => {
    const { db, updates } = fakeDb([row()]);

    await rotateUnacceptedInvite(db, params);

    expect(Object.keys(updates[0]).sort()).toEqual(['expires_at', 'revoked_at']);
  });

  it('should answer 404 when the invitation is not visible to the caller', async () => {
    const { db } = fakeDb([]);

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('not_found');
    expect(error.message).toBe(INVITE_NOT_FOUND_MESSAGE);
  });

  it('should answer 404 for an invitation of another workspace', async () => {
    const { db } = fakeDb([row({ workspace_id: '33333333-3333-4333-8333-333333333333', accepted_at: '2026-10-26T00:00:00.000Z' })]);

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('not_found');
  });

  it('should map a seat cap refusal to 422 seat_limit_reached', async () => {
    const { db } = fakeDb([row({ revoked_at: '2026-10-27T00:00:00.000Z' })], { code: '45702', message: 'seat_limit_reached' });

    const error = await refusal(rotateUnacceptedInvite(db, params));

    expect(error.code).toBe('seat_limit_reached');
  });
});
