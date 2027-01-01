import type { Principal } from '@lib/api/principal';
import { ApiError } from '@lib/api/error-envelope';
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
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

const realIdempotency = { ...(await import('@lib/api/idempotency')) };
let fakeActive = false;
beforeAll(() => { fakeActive = true; });
afterAll(() => { fakeActive = false; });

type BeginArgs = Parameters<typeof realIdempotency.beginIdempotentRequest>;
type BeginResult = Awaited<ReturnType<typeof realIdempotency.beginIdempotentRequest>>;

const FRESH: BeginResult = { isReplay: false, token: { key: 'k', userId: 'u-1', endpoint: 'e', rowId: 'r' } };
const lifecycle: string[] = [];
const begun: BeginArgs[0][] = [];
const begin: { result: BeginResult | ApiError } = { result: FRESH };
void mock.module('@lib/api/idempotency', () => ({
  ...realIdempotency,
  beginIdempotentRequest: async (...args: BeginArgs) => {
    if (!fakeActive || args[0].headers.get('idempotency-key') === null) { return realIdempotency.beginIdempotentRequest(...args); }
    begun.push(args[0]);
    if (begin.result instanceof ApiError) { throw begin.result; }
    return begin.result;
  },
  recordIdempotencyResult: async (...args: Parameters<typeof realIdempotency.recordIdempotencyResult>) => {
    if (!fakeActive) { return realIdempotency.recordIdempotencyResult(...args); }
    lifecycle.push('record');
  },
  discardIdempotencyResult: async (...args: Parameters<typeof realIdempotency.discardIdempotencyResult>) => {
    if (!fakeActive) { return realIdempotency.discardIdempotencyResult(...args); }
    lifecycle.push('discard');
  },
}));

const { POST } = await import('./route');

const PLAN = '00000000-0000-4000-8000-000000000001';
const WORKSPACE = '00000000-0000-4000-8000-0000000000aa';
const OTHER_WORKSPACE = '00000000-0000-4000-8000-0000000000bb';
const RESULT = { test_plan: { id: 'new', name: 'Release 2', status: 'open' }, copied_count: 3, left_out_count: 1 };

interface Rpc { data: unknown, error: { code?: string, message: string } | null }

const rpcCalls: { name: string, args: Record<string, unknown> }[] = [];

function signIn(options: { rpc?: Rpc, visible?: boolean } = {}, over: Partial<Principal> = {}) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: options.visible === false ? null : { workspace_id: WORKSPACE }, error: null }),
  };
  const db = {
    from: () => chain,
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return options.rpc ?? { data: RESULT, error: null };
    },
  };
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

async function duplicate(body: unknown, options: { id?: string, key?: string | null } = {}) {
  const key = options.key === undefined ? 'key-12345678' : options.key;
  return POST(new NextRequest(`https://app.test/api/v1/test-plans/${options.id ?? PLAN}/duplicate`, {
    method: 'POST',
    headers: { [MARKER]: '1', ...(key === null ? {} : { 'Idempotency-Key': key }) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
}

async function errorOf(response: Response) {
  return (await response.json() as { error: { code: string, message: string, details?: Record<string, unknown> } }).error;
}

beforeEach(() => {
  caller.current = null;
  rpcCalls.length = 0;
  lifecycle.length = 0;
  begun.length = 0;
  begin.result = FRESH;
});

describe('POST /api/v1/test-plans/{id}/duplicate (BK-3350)', () => {
  it('answers 201 with the new plan and both counts, from one call that names no actor', async () => {
    signIn();
    const response = await duplicate({ name: '  Release   2 ', description: 'd', goal: ' R2 ' });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(RESULT);
    expect(rpcCalls).toEqual([{
      name: 'bunkai_duplicate_test_plan',
      args: { p_test_plan_id: PLAN, p_name: 'Release 2', p_description: 'd', p_goal: 'R2' },
    }]);
    expect(lifecycle).toEqual(['record']);
  });

  it('tells a field left out from a cleared one', async () => {
    signIn();
    await duplicate({ name: 'A' });
    await duplicate({ name: 'A', description: '', goal: '' });
    expect(rpcCalls.map(call => [call.args.p_description, call.args.p_goal])).toEqual([[undefined, undefined], ['', '']]);
    expect(begun.map(args => args.requestPayload)).toEqual([
      { test_plan_id: PLAN, name: 'A', description: null, goal: null },
      { test_plan_id: PLAN, name: 'A', description: '', goal: '' },
    ]);
  });

  it('returns the stored answer for a repeated submit without a second copy', async () => {
    signIn();
    begin.result = { ...FRESH, isReplay: true, snapshot: RESULT, status: 201 };
    const response = await duplicate({ name: 'Release 2' });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(RESULT);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a used key with a different body', async () => {
    signIn();
    begin.result = new ApiError('conflict', 'Idempotency-Key reused with a different request payload.');
    expect((await duplicate({ name: 'Release 2' })).status).toBe(409);
    expect(rpcCalls).toEqual([]);
  });

  it('requires an Idempotency-Key', async () => {
    signIn();
    const response = await duplicate({ name: 'Release 2' }, { key: null });
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('idempotency_key_required');
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a malformed request before it claims the key', async () => {
    signIn();
    expect((await duplicate({ name: 'A' }, { id: 'nope' })).status).toBe(400);
    expect((await duplicate('{nope')).status).toBe(400);
    const bodies = [{}, { name: '  ' }, { name: 'n'.repeat(101) }, { name: 'A', description: 'd'.repeat(501) }, { name: 'A', goal: 'g'.repeat(101) }];
    for (const body of bodies) {
      expect((await duplicate(body)).status).toBe(422);
    }
    expect(begun).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });

  it('accepts every field at its limit', async () => {
    signIn();
    expect((await duplicate({ name: 'n'.repeat(100), description: 'd'.repeat(500), goal: 'g'.repeat(100) })).status).toBe(201);
  });

  it('maps every refusal of the function and frees the key', async () => {
    const cases: [string, string, number, string][] = [
      ['42501', 'forbidden', 403, 'forbidden_role'],
      ['P0002', 'test_plan_not_found', 404, 'not_found'],
      ['23505', 'duplicate key value', 409, 'test_plan_name_taken'],
      ['45701', 'project_read_only', 422, 'project_read_only'],
      ['45600', 'test_plan_name_length', 422, 'test_plan_name_length'],
    ];
    for (const [code, message, status, reason] of cases) {
      lifecycle.length = 0;
      signIn({ rpc: { data: null, error: { code, message } } });
      const response = await duplicate({ name: 'Release 2' });
      expect(response.status).toBe(status);
      expect((await errorOf(response)).details?.reason).toBe(reason);
      expect(lifecycle).toEqual(['discard']);
    }
  });

  it('refuses a token of another workspace, one that cannot see the plan and one without write access', async () => {
    const token = { via: 'bearer', tokenId: 't-1' } as const;
    signIn({}, { ...token, workspaceId: OTHER_WORKSPACE });
    expect((await duplicate({ name: 'A' })).status).toBe(403);
    signIn({ visible: false }, { ...token, workspaceId: OTHER_WORKSPACE });
    expect((await duplicate({ name: 'A' })).status).toBe(404);
    signIn({}, { ...token, workspaceId: WORKSPACE, capabilities: ['atc:read'] });
    expect((await duplicate({ name: 'A' })).status).toBe(403);
    expect(rpcCalls).toEqual([]);

    signIn({}, { ...token, workspaceId: WORKSPACE });
    expect((await duplicate({ name: 'A' })).status).toBe(201);
  });
});
