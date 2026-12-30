import type { Principal } from '@lib/api/principal';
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
let caller: Principal;
void mock.module('@lib/api/principal', () => ({
  ...realPrincipal,
  resolveIdentity: async (request: NextRequest) =>
    request.headers.get(MARKER) === null ? realPrincipal.resolveIdentity(request) : caller,
}));

const { DELETE, PATCH } = await import('./route');

const MODULE = '00000000-0000-4000-8000-000000000001';
const PARENT = '00000000-0000-4000-8000-000000000002';

interface Rpc { data: unknown, error: { code: string, message: string, details?: string } | null }
let answer: Rpc;
let calls: { name: string, args: unknown }[] = [];

const db = {
  from: () => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      is: () => chain,
      maybeSingle: async () => ({ data: { id: MODULE, project_id: 'p-1', path: 'old/child', archived_at: null }, error: null }),
    };
    return chain;
  },
  rpc: async (name: string, args: unknown) => {
    calls.push({ name, args });
    return answer;
  },
};

async function move() {
  const response = await PATCH(new NextRequest(`http://localhost:3000/api/v1/modules/${MODULE}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', [MARKER]: '1' },
    body: JSON.stringify({ parent_module_id: PARENT }),
  }));
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  calls = [];
  answer = { data: { id: MODULE }, error: null };
  caller = {
    userId: 'u-1',
    workspaceId: null,
    capabilities: ['atc:read', 'atc:write'],
    via: 'cookie',
    tokenId: null,
    db: db as unknown as Principal['db'],
  };
});

describe('PATCH /api/v1/modules/{id}: move', () => {
  it('moves through the database function', async () => {
    const { status, body } = await move();
    expect(status).toBe(200);
    expect(body).toEqual({ module: { id: MODULE } });
    expect(calls).toEqual([{ name: 'bunkai_move_module', args: { p_module_id: MODULE, p_new_parent_id: PARENT } }]);
  });

  it('answers 422 with the ATCs that block the move', async () => {
    const atcs = [{ id: 'a1', slug: 'child/atc-1', title: 'Rejects an expired card', archived: false, user_story_id: 's1', user_story_title: 'Pay by card' }];
    answer = { data: null, error: { code: '45003', message: 'atc_outside_user_story_branch', details: JSON.stringify({ atc_count: 1, atcs }) } };
    const { status, body } = await move();
    expect(status).toBe(422);
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.details).toEqual({ reason: 'atc_outside_user_story_branch', atc_count: 1, atcs });
    expect(body.error.message).toContain('"Rejects an expired card"');
  });

  it('keeps the invalid parent answer that shares the SQLSTATE', async () => {
    answer = { data: null, error: { code: '45003', message: 'parent_invalid' } };
    const { status, body } = await move();
    expect(status).toBe(422);
    expect(body.error.details).toEqual({ reason: 'parent_invalid' });
  });

  it('names a crossed transaction as retryable, not a 500', async () => {
    answer = { data: null, error: { code: '40P01', message: 'deadlock detected' } };
    const { status, body } = await move();
    expect(status).toBe(409);
    expect(body.error.details).toEqual({ reason: 'concurrent_change' });
  });
});

describe('DELETE /api/v1/modules/{id}', () => {
  it('names a crossed transaction as retryable, not a 500', async () => {
    answer = { data: null, error: { code: '40P01', message: 'deadlock detected' } };
    const response = await DELETE(new NextRequest(`http://localhost:3000/api/v1/modules/${MODULE}`, { method: 'DELETE', headers: { [MARKER]: '1' } }));
    expect(response.status).toBe(409);
    expect((await response.json()).error.details).toEqual({ reason: 'concurrent_change' });
    expect(calls.map(call => call.name)).toEqual(['bunkai_archive_module_subtree']);
  });
});
