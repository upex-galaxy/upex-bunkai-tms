import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';

void mock.module('server-only', () => ({}));

let fakesActive = false;
beforeAll(() => { fakesActive = true; });
afterAll(() => { fakesActive = false; });

interface State {
  rows: Array<{ name: string, user_id: string }>
  error: { message: string } | null
  createThrows: boolean
  filters: string[]
}

const state: State = { rows: [], error: null, createThrows: false, filters: [] };

void mock.module('@lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (!fakesActive) {
      return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
    if (state.createThrows) {
      throw new Error('missing service role key');
    }
    return {
      from: (table: string) => {
        state.filters.push(`from:${table}`);
        return {
          select: (columns: string) => {
            state.filters.push(`select:${columns}`);
            return {
              eq: async (column: string, value: string) => {
                state.filters.push(`eq:${column}=${value}`);
                return state.error
                  ? { data: null, error: state.error }
                  : { data: state.rows.filter(row => row.user_id === value).map(row => ({ name: row.name })), error: null };
              },
            };
          },
        };
      },
    };
  },
}));

const { armedUserFailpoints } = await import('./test-failpoints');

describe('armedUserFailpoints', () => {
  beforeEach(() => {
    state.rows = [];
    state.error = null;
    state.createThrows = false;
    state.filters = [];
  });

  it('returns the names armed for the user', async () => {
    state.rows = [{ name: 'sign_out.revoke_pats', user_id: 'u1' }, { name: 'sign_out.end_sessions', user_id: 'u1' }];
    const armed = await armedUserFailpoints('u1');
    expect([...armed].sort()).toEqual(['sign_out.end_sessions', 'sign_out.revoke_pats']);
  });

  it('returns an empty set when nothing is armed', async () => {
    expect((await armedUserFailpoints('u1')).size).toBe(0);
  });

  it('filters by the given user id', async () => {
    state.rows = [{ name: 'sign_out.revoke_pats', user_id: 'u1' }, { name: 'sign_out.end_sessions', user_id: 'u2' }];
    const armed = await armedUserFailpoints('u2');
    expect([...armed]).toEqual(['sign_out.end_sessions']);
    expect(state.filters).toEqual(['from:bunkai_test_user_failpoints', 'select:name', 'eq:user_id=u2']);
  });

  it('fails open with an empty set when the query returns an error', async () => {
    state.rows = [{ name: 'sign_out.revoke_pats', user_id: 'u1' }];
    state.error = { message: 'relation does not exist' };
    expect((await armedUserFailpoints('u1')).size).toBe(0);
  });

  it('fails open with an empty set when the admin client cannot be created', async () => {
    state.createThrows = true;
    expect((await armedUserFailpoints('u1')).size).toBe(0);
  });
});
