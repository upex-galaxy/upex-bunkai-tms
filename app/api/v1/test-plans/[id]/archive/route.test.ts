import type { Principal } from '@lib/api/principal';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));
void mock.module('@lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
    SUPABASE_SERVICE_ROLE_KEY: 'service',
    NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
    CRON_SECRET: 'cron',
    RESEND_DIGEST_FROM_EMAIL: 'Bunkai <onboarding@resend.dev>',
  },
}));
const principalModule = await import('@lib/api/principal');
const adminModule = await import('@lib/supabase/admin');
const rpcModule = await import('@lib/supabase/rpc');
const archiveRoute = await import('./route');
const restoreRoute = await import('../restore/route');
const listRoute = await import('@app/api/v1/projects/[id]/test-plans/route');

const PLAN_ID = '33333333-3333-4333-8333-333333333333';
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';
const HOME = '66666666-6666-4666-8666-666666666666';
const OTHER = '77777777-7777-4777-8777-777777777777';

interface RpcAnswer { data: unknown, error: { code: string, message: string } | null }

let spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies) {
    spy.mockRestore();
  }
  spies = [];
});

function signIn(principal: Partial<Principal> = {}, planWorkspace = HOME) {
  const lookup = {
    select: () => lookup,
    eq: () => lookup,
    maybeSingle: async () => ({ data: { workspace_id: planWorkspace }, error: null }),
  };
  spies.push(
    spyOn(principalModule, 'resolveIdentity').mockImplementation(async () => ({ userId: USER, workspaceId: null, capabilities: ['atc:read', 'atc:write'], via: 'cookie', tokenId: null, db: { from: () => lookup }, ...principal }) as unknown as Principal),
    spyOn(adminModule, 'createAdminClient').mockImplementation(() => ({}) as never),
  );
}

const actions = [
  { action: 'archive', rpc: 'archiveTestPlan', post: archiveRoute.POST },
  { action: 'restore', rpc: 'restoreTestPlan', post: restoreRoute.POST },
] as const;

for (const { action, rpc, post } of actions) {
  const call = (answer: RpcAnswer, id = PLAN_ID) => {
    const spy = spyOn(rpcModule, rpc).mockImplementation(async () => answer as never);
    spies.push(spy);
    return { spy, response: post(new NextRequest(`https://app.test/api/v1/test-plans/${id}/${action}`, { method: 'POST' })) };
  };

  describe(`POST /api/v1/test-plans/{id}/${action}`, () => {
    it('answers the plan state with changed', async () => {
      signIn();
      const state = { id: PLAN_ID, name: 'Sprint 12', archived_at: null, archived_by: null, changed: false };
      const { spy, response } = call({ data: state, error: null });
      const settled = await response;
      expect(settled.status).toBe(200);
      expect(await settled.json()).toEqual({ test_plan: state });
      expect(spy.mock.calls[0]?.[1]).toEqual({ testPlanId: PLAN_ID });
    });

    it('refuses an id that is not a UUID before calling the database', async () => {
      signIn();
      const { spy, response } = call({ data: null, error: null }, 'nope');
      expect((await response).status).toBe(400);
      expect(spy).not.toHaveBeenCalled();
    });

    for (const [name, code, status] of [
      ['a Viewer', '42501', 403],
      ['a plan the caller cannot see', 'P0002', 404],
      ['a read-only Project', '45701', 422],
    ] as const) {
      it(`answers ${status} for ${name}`, async () => {
        signIn();
        expect((await call({ data: null, error: { code, message: code === '45701' ? 'project_read_only' : 'refused' } }).response).status).toBe(status);
      });
    }

    it('refuses a token without atc:write', async () => {
      signIn({ capabilities: ['atc:read'] });
      const { spy, response } = call({ data: null, error: null });
      expect((await response).status).toBe(403);
      expect(spy).not.toHaveBeenCalled();
    });

    it('refuses a token of another workspace', async () => {
      signIn({ workspaceId: HOME, via: 'bearer' }, OTHER);
      const { spy, response } = call({ data: null, error: null });
      const { status } = await response;
      expect([403, 404]).toContain(status);
      expect(spy).not.toHaveBeenCalled();
    });
  });
}

describe('GET /api/v1/projects/{id}/test-plans', () => {
  async function filtersOf(query: string) {
    const filters: unknown[] = [];
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push([column, value]);
        return builder;
      },
      is: (column: string, value: unknown) => {
        filters.push([column, value]);
        return builder;
      },
      order: () => builder,
      then: (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null }),
    };
    signIn({ db: { from: () => builder } } as unknown as Partial<Principal>);
    const response = await listRoute.GET(new NextRequest(`https://app.test/api/v1/projects/${PROJECT_ID}/test-plans${query}`));
    expect(response.status).toBe(200);
    return filters;
  }

  it('leaves archived plans out by default', async () => {
    expect(await filtersOf('')).toEqual([['project_id', PROJECT_ID], ['archived_at', null]]);
  });

  it('adds them with include_archived=true', async () => {
    expect(await filtersOf('?include_archived=true')).toEqual([['project_id', PROJECT_ID]]);
  });

  it('combines include_archived with the status filter', async () => {
    expect(await filtersOf('?include_archived=true&status=closed')).toEqual([['project_id', PROJECT_ID], ['status', 'closed']]);
    expect(await filtersOf('?status=closed')).toEqual([['project_id', PROJECT_ID], ['status', 'closed'], ['archived_at', null]]);
  });
});
