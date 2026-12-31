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

const STORY = '00000000-0000-4000-8000-000000000001';
const MODULE = '00000000-0000-4000-8000-000000000002';
const WORKSPACE = '00000000-0000-4000-8000-0000000000aa';
const OTHER_WORKSPACE = '00000000-0000-4000-8000-0000000000bb';
const MOVED = {
  user_story: { id: STORY, module_id: MODULE, title: 'Pay by card', status: 'ready_to_test' },
  changed: true,
  atcs_moved: 3,
  atcs_archived: 1,
};

interface RpcFailure { code?: string, message: string, details?: string }

const rpcCalls: { name: string, args: unknown }[] = [];

function fakeDb(options: { visible?: boolean, archived?: boolean, data?: unknown, error?: RpcFailure } = {}) {
  const { visible = true, archived = false, data = { ...MOVED, dry_run: false }, error = null } = options;
  return {
    from: () => {
      let activeOnly = false;
      const chain = {
        select: () => chain,
        eq: () => chain,
        is: () => { activeOnly = true; return chain; },
        maybeSingle: async () => ({
          data: !visible || (activeOnly && archived) ? null : { id: STORY, modules: { projects: { workspace_id: WORKSPACE } } },
          error: null,
        }),
      };
      return chain;
    },
    rpc: async (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      return error === null ? { data, error } : { data: null, error };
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

async function move(body: unknown = { module_id: MODULE }, id = STORY) {
  return POST(new NextRequest(`https://app.test/api/v1/user-stories/${id}/move`, {
    method: 'POST',
    headers: { [MARKER]: '1', 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
}

async function refusedWith(error: RpcFailure) {
  signIn(fakeDb({ error }));
  const response = await move();
  const body = await response.json() as { error: { code: string, message: string, details?: Record<string, unknown> } };
  return { status: response.status, ...body.error };
}

beforeEach(() => {
  caller.current = null;
  rpcCalls.length = 0;
});

describe('POST /api/v1/user-stories/{id}/move', () => {
  it('moves the story in one call and returns the four fields of the contract', async () => {
    signIn(fakeDb());
    const response = await move();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(MOVED);
    expect(rpcCalls).toEqual([{ name: 'bunkai_move_user_story', args: { p_story_id: STORY, p_module_id: MODULE, p_dry_run: false } }]);
  });

  it('passes dry_run through', async () => {
    signIn(fakeDb());
    expect((await move({ module_id: MODULE, dry_run: true })).status).toBe(200);
    expect(rpcCalls[0]?.args).toEqual({ p_story_id: STORY, p_module_id: MODULE, p_dry_run: true });
  });

  it('answers 200 with changed false for the current Module', async () => {
    signIn(fakeDb({ data: { ...MOVED, dry_run: false, changed: false, atcs_moved: 0, atcs_archived: 0 } }));
    const response = await move();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ changed: false, atcs_moved: 0 });
  });

  it('refuses a destination that cannot be used, with its reason', async () => {
    const archived = await refusedWith({ code: '45820', message: 'destination_archived' });
    expect(archived).toMatchObject({ status: 422, code: 'validation_failed', details: { reason: 'destination_archived' } });
    expect(archived.message).toContain('module is archived');
    expect(await refusedWith({ code: '45821', message: 'destination_invalid' }))
      .toMatchObject({ status: 422, code: 'validation_failed', details: { reason: 'destination_invalid' } });
  });

  it('refuses an identifier clash and names the ATC', async () => {
    const clash = await refusedWith({
      code: '45822',
      message: 'atc_identifier_taken',
      details: JSON.stringify({ atc_id: 'a1', atc_slug: 'cart/atc-1a2b3c4d', atc_title: 'Pay', identifier: 'checkout/atc-1a2b3c4d', holder_atc_id: 'a2', holder_atc_title: 'Refund' }),
    });
    expect(clash).toMatchObject({ status: 409, code: 'conflict', details: { reason: 'atc_identifier_taken', atc_id: 'a1', atc_title: 'Pay', holder_atc_id: 'a2' } });
    expect(clash.message).toBe('"Pay" would take the identifier checkout/atc-1a2b3c4d, which "Refund" already uses. Nothing was moved.');
  });

  it('answers a clash seen by the unique index, a deadlock and an unknown failure', async () => {
    expect(await refusedWith({ code: '23505', message: 'duplicate key value violates unique constraint "atcs_project_id_slug_key"' }))
      .toMatchObject({ status: 409, details: { reason: 'atc_identifier_taken' } });
    expect(await refusedWith({ code: '40P01', message: 'deadlock detected' }))
      .toMatchObject({ status: 409, details: { reason: 'concurrent_change' } });
    expect((await refusedWith({ code: 'XX000', message: 'boom' })).status).toBe(500);
  });

  it('answers 403 to a Viewer and 422 on a read-only project', async () => {
    expect(await refusedWith({ code: '42501', message: 'forbidden' })).toMatchObject({ status: 403, details: { reason: 'forbidden_role' } });
    expect(await refusedWith({ code: '45701', message: 'project_read_only' })).toMatchObject({ status: 422, code: 'project_read_only' });
  });

  it('answers 404 to a non member and for an archived story, without calling the function', async () => {
    signIn(fakeDb({ visible: false }));
    expect((await move()).status).toBe(404);
    signIn(fakeDb({ archived: true }));
    expect((await move()).status).toBe(404);
    expect(rpcCalls).toEqual([]);
    expect((await refusedWith({ code: 'P0002', message: 'user_story_not_found' })).status).toBe(404);
  });

  it('answers 401, then 400 for malformed ids and JSON, then 422 for a missing field', async () => {
    expect((await move()).status).toBe(401);
    signIn(fakeDb());
    expect((await move({ module_id: MODULE }, 'nope')).status).toBe(400);
    expect((await move({ module_id: 'nope' })).status).toBe(400);
    expect((await move('{')).status).toBe(400);
    expect((await move({})).status).toBe(422);
    expect((await move({ module_id: MODULE, dry_run: 'yes' })).status).toBe(422);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a token without atc:write or bound to another workspace', async () => {
    signIn(fakeDb(), { via: 'bearer', workspaceId: WORKSPACE, capabilities: ['atc:read'] });
    const scopeless = await move();
    expect(scopeless.status).toBe(403);
    expect(await scopeless.json()).toMatchObject({ error: { details: { reason: 'missing_capability' } } });

    signIn(fakeDb(), { via: 'bearer', workspaceId: OTHER_WORKSPACE });
    const foreign = await move();
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ error: { details: { reason: 'token_workspace_mismatch' } } });
    expect(rpcCalls).toEqual([]);
  });
});
