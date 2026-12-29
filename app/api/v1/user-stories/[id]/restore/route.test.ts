import type { Principal } from '@lib/api/principal';
import { ApiError } from '@lib/api/error-envelope';
import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));
void mock.module('@lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://localhost:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? 'anon',
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? 'service',
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000',
    CRON_SECRET: process.env.CRON_SECRET ?? 'cron',
    RESEND_DIGEST_FROM_EMAIL: 'Bunkai <onboarding@resend.dev>',
  },
}));

const realPrincipal = await import('@lib/api/principal');
const MARKER = 'x-test-principal';
const caller: { current: Principal | null } = { current: null };
void mock.module('@lib/api/principal', () => ({
  ...realPrincipal,
  resolveIdentity: async (request: NextRequest) => {
    if (request.headers.get(MARKER) === null) {
      return realPrincipal.resolveIdentity(request);
    }
    if (caller.current === null) {
      throw new ApiError('unauthorized', 'Authentication required.');
    }
    return caller.current;
  },
}));

const { POST } = await import('./route');
const { GET } = await import('../route');

const STORY = '00000000-0000-4000-8000-000000000001';
const WORKSPACE = '00000000-0000-4000-8000-0000000000aa';
const OTHER_WORKSPACE = '00000000-0000-4000-8000-0000000000bb';
const ARCHIVED_AT = '2026-12-29T10:00:00.000Z';

interface Rpc { data: unknown, error: { code?: string, message: string, details?: string } | null }

const rpcCalls: { name: string, args: unknown }[] = [];

function fakeDb(options: { visible?: boolean, archivedAt?: string | null, rpc?: Rpc }) {
  const { visible = true, archivedAt = ARCHIVED_AT, rpc = { data: null, error: null } } = options;
  return {
    from: () => {
      let activeOnly = false;
      const chain = {
        select: () => chain,
        eq: () => chain,
        is: () => { activeOnly = true; return chain; },
        maybeSingle: async () => {
          const hidden = !visible || (activeOnly && archivedAt !== null);
          return {
            data: hidden ? null : { id: STORY, title: 'Checkout', archived_at: archivedAt, modules: { projects: { workspace_id: WORKSPACE } } },
            error: null,
          };
        },
      };
      return chain;
    },
    rpc: async (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      return rpc;
    },
  };
}

function signIn(db: ReturnType<typeof fakeDb>, over: Partial<Principal> = {}) {
  caller.current = {
    userId: 'u-1',
    workspaceId: null,
    capabilities: ['atc:read', 'atc:write'],
    via: 'cookie',
    tokenId: null,
    db: db as unknown as Principal['db'],
    ...over,
  };
}

async function restore(id = STORY) {
  return POST(new NextRequest(`https://app.test/api/v1/user-stories/${id}/restore`, { method: 'POST', headers: { [MARKER]: '1' } }));
}

async function read(query = '') {
  return GET(new NextRequest(`https://app.test/api/v1/user-stories/${STORY}${query}`, { headers: { [MARKER]: '1' } }));
}

interface ErrorBody { error: { code: string, message: string, details?: Record<string, unknown> } }

async function errorOf(response: Response) {
  return (await response.json() as ErrorBody).error;
}

beforeEach(() => {
  caller.current = null;
  rpcCalls.length = 0;
});

describe('POST /api/v1/user-stories/{id}/restore (BK-3317)', () => {
  it('returns what came back, from one call to the function', async () => {
    const restored = { id: STORY, title: 'Checkout', changed: true, user_stories: 1, acceptance_criteria: 2, atcs: 2 };
    signIn(fakeDb({ rpc: { data: restored, error: null } }));
    const response = await restore();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored });
    expect(rpcCalls).toEqual([{ name: 'bunkai_restore_user_story', args: { p_story_id: STORY } }]);
  });

  it('answers 200 with changed false for an active story', async () => {
    const restored = { id: STORY, title: 'Checkout', changed: false, user_stories: 0, acceptance_criteria: 0, atcs: 0 };
    signIn(fakeDb({ archivedAt: null, rpc: { data: restored, error: null } }));
    const response = await restore();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored });
  });

  it('refuses under an archived Module, naming it', async () => {
    signIn(fakeDb({ rpc: { data: null, error: { code: '45004', message: 'ancestor_archived', details: '{"ancestor_id":"m1","ancestor_name":"Payments"}' } } }));
    const response = await restore();
    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ reason: 'ancestor_archived', ancestor_id: 'm1', ancestor_name: 'Payments' });
  });

  it('refuses a taken Jira key, naming it', async () => {
    signIn(fakeDb({ rpc: { data: null, error: { code: '45006', message: 'story_key_collision', details: '{"external_id":"BK-999"}' } } }));
    const response = await restore();
    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ reason: 'story_key_collision', external_id: 'BK-999' });
  });

  it('answers 422 project_read_only on a project over the plan limit', async () => {
    signIn(fakeDb({ rpc: { data: null, error: { code: '45701', message: 'project_read_only' } } }));
    const response = await restore();
    expect(response.status).toBe(422);
    expect(JSON.stringify(await errorOf(response))).toContain('project_read_only');
  });

  it('answers 403 forbidden_role to a Viewer', async () => {
    signIn(fakeDb({ rpc: { data: null, error: { code: '42501', message: 'forbidden' } } }));
    const response = await restore();
    expect(response.status).toBe(403);
    expect((await errorOf(response)).details).toEqual({ reason: 'forbidden_role' });
  });

  it('answers 404 to a non-member without calling the function', async () => {
    signIn(fakeDb({ visible: false }));
    expect((await restore()).status).toBe(404);
    expect(rpcCalls).toEqual([]);
  });

  it('answers 400 to a malformed id and 401 without credentials', async () => {
    expect((await restore()).status).toBe(401);
    signIn(fakeDb({}));
    expect((await restore('not-a-uuid')).status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a token without atc:write or bound to another workspace', async () => {
    signIn(fakeDb({}), { via: 'bearer', workspaceId: WORKSPACE, capabilities: ['atc:read'] });
    const scopeless = await restore();
    expect(scopeless.status).toBe(403);
    expect((await errorOf(scopeless)).details?.reason).toBe('missing_capability');

    signIn(fakeDb({}), { via: 'bearer', workspaceId: OTHER_WORKSPACE });
    const foreign = await restore();
    expect(foreign.status).toBe(403);
    expect((await errorOf(foreign)).details?.reason).toBe('token_workspace_mismatch');
    expect(rpcCalls).toEqual([]);
  });
});

describe('GET /api/v1/user-stories/{id} with include_archived (BK-3317)', () => {
  it('reads an archived story only with include_archived=true', async () => {
    signIn(fakeDb({}));
    const response = await read('?include_archived=true');
    expect(response.status).toBe(200);
    const body = await response.json() as { user_story: { archived_at: string | null } };
    expect(body.user_story.archived_at).toBe(ARCHIVED_AT);

    for (const query of ['', '?include_archived=1', '?include_archived=false', '?include_archived=', '?include_archived=TRUE']) {
      expect(`${query} ${(await read(query)).status}`).toBe(`${query} 404`);
    }
  });

  it('reads an active story with or without it, and never leaks to a non-member', async () => {
    signIn(fakeDb({ archivedAt: null }));
    expect((await read()).status).toBe(200);
    expect((await read('?include_archived=true')).status).toBe(200);
    signIn(fakeDb({ visible: false }));
    expect((await read('?include_archived=true')).status).toBe(404);
  });
});
