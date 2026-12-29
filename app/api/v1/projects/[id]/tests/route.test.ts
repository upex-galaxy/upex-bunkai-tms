import type { Principal } from '@lib/api/principal';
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
const { GET } = await import('./route');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE = '22222222-2222-4222-8222-222222222222';
const PROJECT = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const ARCHIVED_AT = '2026-12-01T00:00:00+00:00';

const ROWS = [
  { id: 'live', title: 'Pay by card', archived_at: null, archived_by: null },
  { id: 'archived', title: 'Smoke - guest checkout', archived_at: ARCHIVED_AT, archived_by: USER },
].map(r => ({ ...r, created_at: '2026-11-01T00:00:00+00:00', tags: [], automation_status: 'manual-only', test_steps: [{ atcs: { project_id: PROJECT } }] }));

function fakeDb(project: { id: string, workspace_id: string } | null) {
  const tables: string[] = [];
  const db = {
    from: (table: string) => {
      tables.push(table);
      let liveOnly = false;
      const builder = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        is: () => { liveOnly = true; return builder; },
        maybeSingle: async () => ({ data: project, error: null }),
        range: async () => ({ data: ROWS.filter(r => !liveOnly || r.archived_at === null), error: null }),
      };
      return builder;
    },
  };
  return { tables, db: db as unknown as Principal['db'] };
}

let identity: ReturnType<typeof spyOn> | null = null;

async function get(options: { project?: { id: string, workspace_id: string } | null, query?: string, scopes?: string[], tokenWorkspace?: string, id?: string } = {}) {
  const { tables, db } = fakeDb(options.project === undefined ? { id: PROJECT, workspace_id: WORKSPACE } : options.project);
  identity = spyOn(principalModule, 'resolveIdentity').mockImplementation(async () => ({
    userId: USER,
    workspaceId: options.tokenWorkspace ?? WORKSPACE,
    capabilities: options.scopes ?? ['atc:read'],
    via: 'bearer',
    tokenId: 'tok_test',
    db,
  }) as Principal);
  const response = await GET(new NextRequest(`https://app.test/api/v1/projects/${options.id ?? PROJECT}/tests${options.query ?? ''}`, {
    headers: { authorization: 'Bearer test' },
  }));
  const body = await response.json() as { tests: Record<string, unknown>[], error: { code: string, details?: { reason?: string } } };
  return { status: response.status, body, tables };
}

afterEach(() => { identity?.mockRestore(); identity = null; });

describe('BK-3308 — GET /api/v1/projects/{id}/tests', () => {
  it('returns active Tests without either archive field by default', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.tests.map(t => t.id)).toEqual(['live']);
    expect(Object.keys(body.tests[0]).sort()).toEqual(['automation_status', 'created_at', 'id', 'step_count', 'tags', 'title']);
  });

  it('adds archived Tests with archived_at and archived_by on include_archived=true', async () => {
    const { body } = await get({ query: '?include_archived=true' });
    expect(body.tests.map(t => [t.id, t.archived_at, t.archived_by])).toEqual([['live', null, null], ['archived', ARCHIVED_AT, USER]]);
  });

  it.each(['TRUE', '1', 'yes', ''])('treats include_archived=%p as not set', async (value) => {
    const { body } = await get({ query: `?include_archived=${value}` });
    expect(body.tests.map(t => t.id)).toEqual(['live']);
    expect(body.tests[0]).not.toHaveProperty('archived_at');
  });

  it('answers 404 to a caller who cannot see the Project, and reads no Test', async () => {
    const { status, body, tables } = await get({ project: null, query: '?include_archived=true' });
    expect(status).toBe(404);
    expect(body.error.code).toBe('not_found');
    expect(tables).not.toContain('tests');
  });

  it('refuses a token bound to another workspace, and reads no Test', async () => {
    const { status, body, tables } = await get({ tokenWorkspace: OTHER_WORKSPACE, query: '?include_archived=true' });
    expect(status).toBe(403);
    expect(body.error.details?.reason).toBe('token_workspace_mismatch');
    expect(tables).not.toContain('tests');
  });

  it('refuses a token without atc:read', async () => {
    const { status, tables } = await get({ scopes: ['runs:write'] });
    expect(status).toBe(403);
    expect(tables).toEqual([]);
  });

  it('refuses a malformed Project id', async () => {
    expect((await get({ id: 'checkout' })).status).toBe(400);
  });
});
