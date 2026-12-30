import type { Principal } from '@lib/api/principal';
import { describe, expect, it, mock } from 'bun:test';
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

const rpcCalls: string[] = [];
const admin = {
  rpc: async (name: string) => {
    rpcCalls.push(name);
    return { data: { id: 'run' }, error: null };
  },
};
void mock.module('@lib/supabase/admin', () => ({ createAdminClient: () => admin }));

const principal: Principal = {
  userId: '00000000-0000-4000-8000-000000000001',
  workspaceId: null,
  capabilities: ['run:execute'],
  via: 'bearer',
  tokenId: null,
  db: {} as Principal['db'],
};
const realPrincipal = await import('@lib/api/principal');
void mock.module('@lib/api/principal', () => ({ ...realPrincipal, resolveIdentity: async () => principal }));

const { POST } = await import('./route');

const RUN = '00000000-0000-4000-8000-000000000002';
const STEP = '00000000-0000-4000-8000-000000000003';

interface Refusal { error: { code: string, message: string, details: { path: string[], values?: string[] }[] } }

async function mark(body: unknown) {
  rpcCalls.length = 0;
  const response = await POST(new NextRequest(`https://app.test/api/v1/runs/${RUN}/steps/${STEP}/mark`, {
    method: 'POST',
    body: JSON.stringify(body),
  }));
  return { status: response.status, json: await response.json() as Refusal };
}

describe('BK-3623: reporting a step with an invalid status', () => {
  for (const body of [
    { status: 'pending' },
    { status: 'success' },
    { status: 'skipped' },
    { status: 'PASSED' },
    { status: '' },
    { status: null },
    {},
    { status: 'success', note: 'x'.repeat(2001) },
  ]) {
    it(`names the accepted values in the message and keeps the details: ${JSON.stringify(body).slice(0, 40)}`, async () => {
      const { status, json } = await mark(body);
      expect(status).toBe(422);
      expect(json.error.code).toBe('validation_failed');
      expect(json.error.message).toBe('Status must be one of passed, failed, or blocked.');
      expect(json.error.details).toContainEqual(expect.objectContaining({ path: ['status'], values: ['passed', 'failed', 'blocked'] }));
      expect(rpcCalls).toEqual([]);
    });
  }

  it('keeps the general message when only another field is invalid', async () => {
    const { status, json } = await mark({ status: 'passed', evidence_url: 'ftp://example.com/a.png' });
    expect(status).toBe(422);
    expect(json.error.message).toBe('Request body failed validation.');
    expect(json.error.details[0].path).toEqual(['evidence_url']);
  });

  it('still records the three accepted values', async () => {
    for (const status of ['passed', 'failed', 'blocked']) {
      expect((await mark({ status })).status).toBe(200);
      expect(rpcCalls).toEqual(['bunkai_mark_run_step']);
    }
  });
});
