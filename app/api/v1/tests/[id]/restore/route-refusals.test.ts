import type { Principal } from '@lib/api/principal';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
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
const principalModule = await import('@lib/api/principal');
const adminModule = await import('@lib/supabase/admin');
const rpcModule = await import('@lib/supabase/rpc');
const { POST } = await import('./route');

const TEST_ID = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';

let spies: { mockRestore: () => void }[] = [];
afterEach(() => { for (const spy of spies) { spy.mockRestore(); } spies = []; });

async function restore(rpcError: { code: string, message: string }) {
  spies.push(
    spyOn(principalModule, 'resolveIdentity').mockImplementation(async () => ({ userId: USER, workspaceId: null, capabilities: ['atc:write'], via: 'cookie', tokenId: null, db: {} }) as unknown as Principal),
    spyOn(adminModule, 'createAdminClient').mockImplementation(() => ({}) as never),
    spyOn(rpcModule, 'restoreTest').mockImplementation(async () => ({ data: null, error: rpcError }) as never),
  );
  const response = await POST(new NextRequest(`https://app.test/api/v1/tests/${TEST_ID}/restore`, { method: 'POST' }));
  return { status: response.status, body: await response.json() as { error: { code: string } } };
}

describe('BK-3308 — restoring a Test of a read-only Project', () => {
  it('answers 422 project_read_only when the database lock refuses the write', async () => {
    const { status, body } = await restore({ code: '45701', message: 'project_read_only' });
    expect(status).toBe(422);
    expect(body.error.code).toBe('project_read_only');
  });

  it('the lock covers updates on tests, and restore is an update on tests', () => {
    const migrations = join(process.cwd(), 'supabase/migrations');
    const lock = readFileSync(join(migrations, '0140_billing_downgrade_cancel.sql'), 'utf8');
    const guarded = lock.slice(lock.indexOf('foreach v_table in array array['), lock.indexOf('v_table\n    );'));
    expect(guarded).toContain('\'tests\'');
    expect(guarded).toContain('before insert or update on public.%I');
    const archive = readFileSync(join(migrations, '0134_test_archive_restore.sql'), 'utf8');
    const body = archive.slice(archive.indexOf('function public.bunkai_restore_test('));
    expect(body.slice(0, body.indexOf('$$;'))).toMatch(/update public\.tests\s+set archived_at = null/);
  });
});
