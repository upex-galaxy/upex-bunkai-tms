import type { Principal } from '@lib/api/principal';
import type { Mock } from 'bun:test';
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));

const principalModule = await import('@lib/api/principal');
const adminModule = await import('@lib/supabase/admin');
const { POST } = await import('./route');

const WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const INVITE_ID = '55555555-5555-4555-8555-555555555555';
const INVITEE = 'invitee@example.test';

function callerDb(): Principal['db'] {
  return {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.insert = () => chain;
      chain.maybeSingle = async () => ({ data: table === 'workspace_members' ? { role: 'admin' } : null, error: null });
      chain.single = async () => ({
        data: { id: INVITE_ID, email: INVITEE, role: 'member', expires_at: '2026-12-11T00:00:00.000Z', created_at: '2026-12-04T00:00:00.000Z' },
        error: null,
      });
      return chain;
    },
  } as unknown as Principal['db'];
}

function adminDb(): ReturnType<typeof adminModule.createAdminClient> {
  return {
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'is', 'gt', 'limit']) {
        chain[method] = () => chain;
      }
      chain.maybeSingle = async () => ({ data: null, error: null });
      chain.insert = async () => (table === 'workspace_invite_secrets' ? { error: null } : { error: new Error('unexpected insert') });
      return chain;
    },
  } as unknown as ReturnType<typeof adminModule.createAdminClient>;
}

function inviteRequest(): NextRequest {
  return new NextRequest(`https://app.test/api/v1/workspaces/${WORKSPACE_ID}/invites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: INVITEE, role: 'member' }),
  });
}

const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'] as const;
let consoleSpies: Mock<(...args: never[]) => unknown>[] = [];
let restores: Mock<(...args: never[]) => unknown>[] = [];

beforeEach(() => {
  consoleSpies = consoleMethods.map(method => spyOn(console, method).mockImplementation(() => undefined) as never);
  restores = [
    spyOn(principalModule, 'resolveIdentity').mockImplementation(async () => ({
      userId: USER_ID,
      workspaceId: null,
      capabilities: ['workspace:admin'],
      via: 'cookie',
      tokenId: null,
      db: callerDb(),
    })) as never,
    spyOn(adminModule, 'createAdminClient').mockImplementation(adminDb) as never,
  ];
});

afterEach(() => {
  for (const spy of [...consoleSpies, ...restores]) {
    spy.mockRestore();
  }
});

function everythingLogged(): string {
  return consoleSpies.flatMap(spy => spy.mock.calls.map(call => (call as unknown[]).map(String).join(' '))).join('\n');
}

describe('POST /api/v1/workspaces/{id}/invites', () => {
  test('answers 201 and still returns the token and the accept url', async () => {
    const response = await POST(inviteRequest());
    expect(response.status).toBe(201);
    const body = await response.json() as { token: string, accept_url: string, invite: { email: string } };
    expect(body.token.startsWith('bk_inv_')).toBe(true);
    expect(body.accept_url).toContain('/invites/accept?token=');
    expect(body.accept_url).toContain(encodeURIComponent(body.token));
    expect(body.invite.email).toBe(INVITEE);
  });

  test('writes neither the token, the accept url nor the invitee email to the console', async () => {
    const response = await POST(inviteRequest());
    const body = await response.json() as { token: string };
    const logged = everythingLogged();
    expect(logged.length).toBeGreaterThan(0);
    expect(logged).not.toContain('bk_inv_');
    expect(logged).not.toContain('/invites/accept?token=');
    expect(logged).not.toContain(INVITEE);
    expect(logged).not.toContain(body.token);
  });
});
