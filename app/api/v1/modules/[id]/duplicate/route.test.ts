import type { Principal } from '@lib/api/principal';
import { ApiError } from '@lib/api/error-envelope';
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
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

const realIdempotency = { ...(await import('@lib/api/idempotency')) };
let fakeActive = false;
beforeAll(() => { fakeActive = true; });
afterAll(() => { fakeActive = false; });

type BeginArgs = Parameters<typeof realIdempotency.beginIdempotentRequest>;
type BeginResult = Awaited<ReturnType<typeof realIdempotency.beginIdempotentRequest>>;

const lifecycle: string[] = [];
const begun: BeginArgs[0][] = [];
const begin: { result: BeginResult | ApiError } = { result: { isReplay: false, token: { key: 'k', userId: 'u-1', endpoint: 'e', rowId: 'r' } } };
void mock.module('@lib/api/idempotency', () => ({
  ...realIdempotency,
  beginIdempotentRequest: async (...args: BeginArgs) => {
    if (!fakeActive) { return realIdempotency.beginIdempotentRequest(...args); }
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

const MODULE = '00000000-0000-4000-8000-000000000001';
const PARENT = '00000000-0000-4000-8000-000000000002';
const WORKSPACE = '00000000-0000-4000-8000-0000000000aa';
const OTHER_WORKSPACE = '00000000-0000-4000-8000-0000000000bb';
const RESULT = {
  module: { id: 'new', name: 'whatever' },
  counts: { modules: 2, user_stories: 1, acceptance_criteria: 2, atcs: 2, atcs_skipped: 0 },
};

interface Rpc { data: unknown, error: { code?: string, message: string, details?: string } | null }
const OK: Rpc = { data: RESULT, error: null };
const LOST_RACE: Rpc = { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "modules_project_id_path_key"' } };

const rpcCalls: { name: string, args: Record<string, unknown> }[] = [];

interface FakeOptions {
  visible?: boolean
  archived?: boolean
  source?: { name?: string, path?: string, parent_module_id?: string | null }
  siblings?: { name: string, path: string }[]
  archivedAtPath?: { id: string, name: string } | null
  rpc?: Rpc[]
}

function taken(details?: Record<string, unknown>): Rpc {
  return { data: null, error: { code: '23505', message: 'module_name_taken', ...(details ? { details: JSON.stringify(details) } : {}) } };
}

function fakeDb(options: FakeOptions = {}) {
  const { visible = true, archived = false, siblings = [], archivedAtPath = null } = options;
  const answers = [...(options.rpc ?? [OK])];
  const source = { id: MODULE, project_id: 'p-1', parent_module_id: PARENT as string | null, path: 'store/billing', name: 'Billing', ...options.source };
  return {
    from: () => {
      let columns = '';
      let activeOnly = false;
      const chain = {
        select: (value: string) => { columns = value; return chain; },
        eq: () => chain,
        is: (column: string) => { activeOnly ||= column === 'archived_at'; return chain; },
        maybeSingle: async () => {
          if (columns.includes('archived_at')) {
            return { data: archivedAtPath && { ...archivedAtPath, archived_at: '2026-12-01T00:00:00Z' }, error: null };
          }
          const hidden = !visible || (activeOnly && archived);
          return { data: hidden ? null : { ...source, projects: { workspace_id: WORKSPACE } }, error: null };
        },
        then: (resolve: (value: unknown) => unknown) => resolve({ data: siblings, error: null }),
      };
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return answers.length > 1 ? answers.shift()! : answers[0];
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

async function duplicate(body?: unknown, options: { id?: string, key?: string } = {}) {
  return POST(new NextRequest(`https://app.test/api/v1/modules/${options.id ?? MODULE}/duplicate`, {
    method: 'POST',
    headers: { [MARKER]: '1', ...(options.key ? { 'Idempotency-Key': options.key } : {}) },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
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
  begin.result = { isReplay: false, token: { key: 'k', userId: 'u-1', endpoint: 'e', rowId: 'r' } };
});

describe('POST /api/v1/modules/{id}/duplicate (BK-3318)', () => {
  it('answers 201 with the module and the counts, from one call that names no actor', async () => {
    signIn(fakeDb());
    const response = await duplicate();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(RESULT);
    expect(rpcCalls).toEqual([{
      name: 'bunkai_duplicate_module',
      args: { p_module_id: MODULE, p_name: 'Billing (copy)', p_segment: 'billing-copy' },
    }]);
  });

  it('takes the next free suffix when a sibling holds the first one', async () => {
    signIn(fakeDb({ siblings: [{ name: 'Billing', path: 'store/billing' }, { name: 'Billing (copy)', path: 'store/billing-copy' }] }));
    expect((await duplicate({})).status).toBe(201);
    expect(rpcCalls[0].args).toMatchObject({ p_name: 'Billing (copy 2)', p_segment: 'billing-copy-2' });
  });

  it('tries the next suffix when another duplicate took the name first', async () => {
    signIn(fakeDb({ rpc: [taken({ archived: false }), LOST_RACE, OK] }));
    expect((await duplicate()).status).toBe(201);
    expect(rpcCalls.map(call => call.args.p_name)).toEqual(['Billing (copy)', 'Billing (copy 2)', 'Billing (copy 3)']);
  });

  it('stops retrying and says so when every suffix is taken', async () => {
    signIn(fakeDb({ rpc: [taken()] }));
    const response = await duplicate();
    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ reason: 'concurrent_change' });
    expect(rpcCalls).toHaveLength(10);
  });

  it('duplicates a long and a non Latin name', async () => {
    for (const name of ['x'.repeat(80), '日本語モジュール']) {
      rpcCalls.length = 0;
      signIn(fakeDb({ source: { name, parent_module_id: null, path: 'any' } }));
      expect((await duplicate()).status).toBe(201);
      expect(String(rpcCalls[0].args.p_name)).toEndWith(' (copy)');
      expect(String(rpcCalls[0].args.p_name).length).toBeLessThanOrEqual(80);
      expect(String(rpcCalls[0].args.p_segment)).toMatch(/^[a-z0-9-]{1,35}-copy$/);
    }
  });

  it('takes a chosen name literally, without its HTML tags, and never retries it', async () => {
    signIn(fakeDb());
    expect((await duplicate({ new_name: ' <b>Refunds</b> 2 ' })).status).toBe(201);
    expect(rpcCalls[0].args).toMatchObject({ p_name: 'Refunds 2', p_segment: 'refunds-2' });

    signIn(fakeDb({ rpc: [taken({ archived: false, module_id: 'm', module_name: 'Billing (copy)' })] }));
    rpcCalls.length = 0;
    const clash = await duplicate({ new_name: 'Billing (copy)' });
    expect(clash.status).toBe(409);
    expect((await errorOf(clash)).details).toEqual({ reason: 'module_slug_duplicate' });
    expect(rpcCalls).toHaveLength(1);

    signIn(fakeDb({ rpc: [LOST_RACE] }));
    const raced = await duplicate({ new_name: 'Billing (copy)' });
    expect(raced.status).toBe(409);
    expect((await errorOf(raced)).details).toEqual({ reason: 'module_slug_duplicate' });
  });

  it('names the archived Module a chosen name clashes with, also after a race', async () => {
    const details = { reason: 'module_name_archived', archived_module_id: 'm-9', archived_module_name: 'Billing (copy)' };
    signIn(fakeDb({ rpc: [taken({ archived: true, module_id: 'm-9', module_name: 'Billing (copy)' })] }));
    const named = await duplicate({ new_name: 'Billing (copy)' });
    expect(named.status).toBe(409);
    expect((await errorOf(named)).details).toEqual(details);

    signIn(fakeDb({ archivedAtPath: { id: 'm-9', name: 'Billing (copy)' }, rpc: [taken()] }));
    expect((await errorOf(await duplicate({ new_name: 'Billing (copy)' }))).details).toEqual(details);
  });

  it('refuses a bad chosen name with the reasons of Module create', async () => {
    const cases: [string, string][] = [
      ['', 'name_too_short'],
      ['a', 'name_too_short'],
      ['<b></b>', 'name_too_short'],
      ['a'.repeat(81), 'name_too_long'],
      ['---', 'name_no_alphanumeric'],
    ];
    for (const [name, reason] of cases) {
      signIn(fakeDb());
      const response = await duplicate({ new_name: name });
      expect(response.status).toBe(422);
      expect((await errorOf(response)).details?.reason).toBe(reason);
    }
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a body that is not the expected JSON', async () => {
    signIn(fakeDb());
    expect((await duplicate('{nope')).status).toBe(400);
    expect((await duplicate({ new_name: 7 })).status).toBe(422);
    expect(rpcCalls).toEqual([]);
  });

  it('maps every refusal of the function', async () => {
    const cases: [Rpc['error'], number, string | undefined][] = [
      [{ code: '42501', message: 'forbidden' }, 403, 'forbidden_role'],
      [{ code: 'P0002', message: 'module_not_found' }, 404, undefined],
      [{ code: '45810', message: 'duplicate_limit_exceeded', details: '{"limit":200,"items":201}' }, 422, 'duplicate_limit_exceeded'],
      [{ code: '45811', message: 'source_atc_title_too_short', details: '{"atc_id":"a","atc_slug":"billing/atc-1","atc_title":"ab"}' }, 422, 'source_atc_title_too_short'],
      [{ code: '40001', message: 'concurrent_change' }, 409, 'concurrent_change'],
      [{ code: '40P01', message: 'deadlock detected' }, 409, 'concurrent_change'],
      [{ code: '23505', message: 'violates unique constraint "atcs_project_id_slug_key"' }, 409, 'concurrent_change'],
    ];
    for (const [error, status, reason] of cases) {
      signIn(fakeDb({ rpc: [{ data: null, error }] }));
      const response = await duplicate();
      expect(`${error?.code} ${response.status}`).toBe(`${error?.code} ${status}`);
      expect((await errorOf(response)).details?.reason).toBe(reason);
    }
  });

  it('names the short ATC and the item count in the message', async () => {
    signIn(fakeDb({ rpc: [{ data: null, error: { code: '45811', message: 'x', details: '{"atc_id":"a","atc_slug":"billing/atc-1","atc_title":"ab"}' } }] }));
    expect((await errorOf(await duplicate())).message).toContain('billing/atc-1');
    signIn(fakeDb({ rpc: [{ data: null, error: { code: '45810', message: 'x', details: '{"limit":200,"items":201}' } }] }));
    expect((await errorOf(await duplicate())).message).toContain('201 items');
  });

  it('answers 422 project_read_only on a project over the plan limit', async () => {
    signIn(fakeDb({ rpc: [{ data: null, error: { code: '45701', message: 'project_read_only' } }] }));
    const response = await duplicate();
    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.reason).toBe('project_read_only');
  });

  it('answers 404 to a non-member and for an archived Module, without calling the function', async () => {
    signIn(fakeDb({ visible: false }));
    expect((await duplicate()).status).toBe(404);
    signIn(fakeDb({ archived: true }));
    expect((await duplicate()).status).toBe(404);
    expect(rpcCalls).toEqual([]);
  });

  it('answers 400 to a malformed id and 401 without credentials', async () => {
    expect((await duplicate()).status).toBe(401);
    signIn(fakeDb());
    expect((await duplicate(undefined, { id: 'not-a-uuid' })).status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a token without atc:write or bound to another workspace', async () => {
    signIn(fakeDb(), { via: 'bearer', workspaceId: WORKSPACE, capabilities: ['atc:read'] });
    const scopeless = await duplicate();
    expect(scopeless.status).toBe(403);
    expect((await errorOf(scopeless)).details?.reason).toBe('missing_capability');

    signIn(fakeDb(), { via: 'bearer', workspaceId: OTHER_WORKSPACE });
    const foreign = await duplicate();
    expect(foreign.status).toBe(403);
    expect((await errorOf(foreign)).details?.reason).toBe('token_workspace_mismatch');
    expect(rpcCalls).toEqual([]);
  });
});

describe('Idempotency-Key on a Module duplicate (BK-3318)', () => {
  it('is optional: without it nothing is stored', async () => {
    signIn(fakeDb());
    expect((await duplicate()).status).toBe(201);
    expect(begun).toEqual([]);
  });

  it('identifies the request by the Module and the raw name, not by the suffix it resolved', async () => {
    signIn(fakeDb());
    expect((await duplicate(undefined, { key: 'key-12345' })).status).toBe(201);
    await duplicate({ new_name: ' Refunds ' }, { key: 'key-12345' });
    expect(begun.map(args => args.requestPayload)).toEqual([
      { module_id: MODULE, new_name: null },
      { module_id: MODULE, new_name: ' Refunds ' },
    ]);
    expect(lifecycle).toEqual(['record', 'record']);
  });

  it('replays the first result without a second copy, even once the source is archived', async () => {
    begin.result = { isReplay: true, snapshot: RESULT, status: 201, token: { key: 'k', userId: 'u-1', endpoint: 'e', rowId: 'r' } };
    signIn(fakeDb({ archived: true }));
    const response = await duplicate(undefined, { key: 'key-12345' });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(RESULT);
    expect(rpcCalls).toEqual([]);
  });

  it('answers 409 for the same key with another payload, and frees the key after a refusal', async () => {
    begin.result = new ApiError('conflict', 'Idempotency-Key reused.');
    signIn(fakeDb());
    expect((await duplicate(undefined, { key: 'key-12345' })).status).toBe(409);
    expect(rpcCalls).toEqual([]);

    begin.result = { isReplay: false, token: { key: 'k', userId: 'u-1', endpoint: 'e', rowId: 'r' } };
    signIn(fakeDb({ rpc: [{ data: null, error: { code: '45810', message: 'duplicate_limit_exceeded' } }] }));
    expect((await duplicate(undefined, { key: 'key-12345' })).status).toBe(422);
    expect(lifecycle).toEqual(['discard']);
  });
});
