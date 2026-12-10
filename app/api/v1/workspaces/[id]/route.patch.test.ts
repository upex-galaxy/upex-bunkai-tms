import { describe, expect, it, mock } from 'bun:test';
import { NextRequest } from 'next/server';

// BK-1993 — PATCH /api/v1/workspaces/{id} through the real `withApiHandler`
// with a stubbed RLS client. The identity resolver is replaced only for
// requests that carry the marker header, so other files in the same process
// keep the real one. NOT live-DB evidence: RLS itself is not exercised here.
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
let stubDb: unknown;
void mock.module('@lib/api/principal', () => ({
  ...realPrincipal,
  resolveIdentity: async (request: NextRequest) => {
    if (request.headers.get(MARKER) === null) {
      return realPrincipal.resolveIdentity(request);
    }
    return { userId: 'u-1', workspaceId: null, capabilities: ['workspace:admin', 'atc:read'], via: 'cookie', tokenId: null, db: stubDb };
  },
}));

const { PATCH } = await import('./route');

const ID = '00000000-0000-4000-8000-000000000001';

interface UpdateCall { payload: unknown }

function fakeDb(row: unknown, calls: UpdateCall[]) {
  const chain = {
    update: (payload: unknown) => { calls.push({ payload }); return chain; },
    eq: () => chain,
    select: () => chain,
    maybeSingle: async () => ({ data: row, error: null }),
  };
  return { from: () => chain };
}

async function patch(body: unknown) {
  return PATCH(new NextRequest(`http://localhost/api/v1/workspaces/${ID}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', [MARKER]: '1' },
    body: JSON.stringify(body),
  }));
}

const ROW = { id: ID, slug: 'acme-qa', name: 'Acme Quality', owner_user_id: 'u-1', plan: 'cloud', created_at: '2026-01-01T00:00:00Z' };

describe('PATCH /api/v1/workspaces/{id} (BK-1993)', () => {
  it('answers 403 forbidden when RLS returns no row (not an active owner)', async () => {
    const calls: UpdateCall[] = [];
    stubDb = fakeDb(null, calls);
    const response = await patch({ name: 'Hacked' });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('forbidden');
  });

  it.each(['   ', 'a\nb', '​​', 'x'.repeat(81)])('answers 422 validation_failed for %j and never touches the db', async (name) => {
    const calls: UpdateCall[] = [];
    stubDb = fakeDb(ROW, calls);
    const response = await patch({ name });
    expect(response.status).toBe(422);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('validation_failed');
    expect(calls).toEqual([]);
  });

  it('ignores a slug key: only the trimmed name reaches the update', async () => {
    const calls: UpdateCall[] = [];
    stubDb = fakeDb(ROW, calls);
    const response = await patch({ name: '  Acme Quality  ', slug: 'other-slug' });
    expect(response.status).toBe(200);
    expect(calls).toEqual([{ payload: { name: 'Acme Quality' } }]);
    expect(((await response.json()) as { workspace: { slug: string } }).workspace.slug).toBe('acme-qa');
  });

  it('answers 400 bad_request for an empty body', async () => {
    stubDb = fakeDb(ROW, []);
    const response = await patch({});
    expect(response.status).toBe(400);
  });
});
