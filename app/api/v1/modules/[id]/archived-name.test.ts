import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, setDefaultTimeout } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));
const { PATCH } = await import('./route');
const { POST: CREATE } = await import('../../projects/[id]/modules/route');
const { mintPat } = await import('@lib/api/pat');

// BK-3307: an archived Module keeps its name under its parent. Create, rename and
// move refuse a clash with it as `module_name_archived`, naming the archived Module;
// a clash with an active sibling keeps the plain `module_slug_duplicate`. Real
// handlers, a real PAT and real RLS; fixtures sit in a throwaway workspace.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const qaEmail = process.env.QA_E2E_USER_EMAIL;
const qaPassword = process.env.QA_E2E_USER_PASSWORD;
const hasEnv = Boolean(url && serviceKey);
if (!hasEnv) {
  console.warn('[module archived name] SKIPPED ENTIRELY: no database environment.');
}
const describeOrSkip = hasEnv ? describe : describe.skip;
const PREFIX = `bk3307-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ARCHIVED_MESSAGE = '"Checkout" was archived in this parent. Restore it, rename it, or show archived rows to find it.';
const PLAIN_MESSAGE = 'A module with this name already exists under the same parent.';

setDefaultTimeout(30_000);

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`[module archived name] fixture seed failed at "${what}": ${result.error?.message ?? 'no row returned'}`);
  }
  return result.data;
}

interface Seed {
  workspaceId: string
  projectId: string
  parentId: string
  archivedId: string
  otherId: string
  outsiderId: string
  outsiderPaymentsId: string
  token: string
  tokenId: string
}

let seed: Seed | null = null;

function need(): Seed {
  if (!seed) { throw new Error('[module archived name] the fixture was not seeded; refusing to pass.'); }
  return seed;
}

function send(method: 'PATCH' | 'POST', path: string, token: string, body: unknown): NextRequest {
  return new NextRequest(`https://app.test/api/v1/${path}`, {
    method,
    headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

interface ErrorBody { error: { code: string, message: string, details: Record<string, unknown> } }

describeOrSkip('BK-3307: an archived Module keeps its name, and the refusal says so', () => {
  beforeEach(() => {
    expect.hasAssertions();
  });

  beforeAll(async () => {
    const db = service();
    if (!anonKey || !qaEmail || !qaPassword) {
      throw new Error('[module archived name] NEXT_PUBLIC_SUPABASE_ANON_KEY, QA_E2E_USER_EMAIL and QA_E2E_USER_PASSWORD are required when a database environment is present.');
    }
    const auth = createClient(url!, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: signIn, error: signInError } = await auth.auth.signInWithPassword({ email: qaEmail, password: qaPassword });
    if (signInError || !signIn.user) {
      throw new Error(`[module archived name] QA_E2E login failed (${signInError?.message ?? 'no user returned'}).`);
    }
    const userId = signIn.user.id;
    await auth.auth.signOut();

    const ws = must(await db.from('workspaces').insert({ slug: `${PREFIX}-w`, name: `${PREFIX} w`, owner_user_id: userId }).select('id').single(), 'workspace');
    must(await db.from('workspace_members').insert({ workspace_id: ws.id, user_id: userId, role: 'owner', status: 'active' }).select('user_id').single(), 'membership');
    const project = must(await db.from('projects').insert({ workspace_id: ws.id, slug: `${PREFIX}-p`, name: `${PREFIX} p` }).select('id').single(), 'project');

    const parent = must(await db.from('modules').insert({ project_id: project.id, path: 'p', name: 'P' }).select('id').single(), 'parent');
    const archived = must(await db.from('modules').insert({ project_id: project.id, parent_module_id: parent.id, path: 'p/checkout', name: 'Checkout', archived_at: new Date().toISOString() }).select('id').single(), 'archived child');
    must(await db.from('modules').insert({ project_id: project.id, parent_module_id: parent.id, path: 'p/payments', name: 'Payments' }).select('id').single(), 'active child');
    const other = must(await db.from('modules').insert({ project_id: project.id, parent_module_id: parent.id, path: 'p/other', name: 'Other' }).select('id').single(), 'other child');
    const outsiderParent = must(await db.from('modules').insert({ project_id: project.id, path: 'q', name: 'Q' }).select('id').single(), 'second parent');
    const outsider = must(await db.from('modules').insert({ project_id: project.id, parent_module_id: outsiderParent.id, path: 'q/checkout', name: 'Checkout' }).select('id').single(), 'module to move');
    const outsiderPayments = must(await db.from('modules').insert({ project_id: project.id, parent_module_id: outsiderParent.id, path: 'q/payments', name: 'Payments' }).select('id').single(), 'second module to move');

    const write = await mintPat({ admin: db, userId, workspaceId: ws.id as string, name: `${PREFIX}-write`, scopes: ['atc:read', 'atc:write'] });

    seed = {
      workspaceId: ws.id as string,
      projectId: project.id as string,
      parentId: parent.id as string,
      archivedId: archived.id as string,
      otherId: other.id as string,
      outsiderId: outsider.id as string,
      outsiderPaymentsId: outsiderPayments.id as string,
      token: write.token,
      tokenId: write.id,
    };
  });

  afterAll(async () => {
    const s = seed;
    if (!s) { return; }
    const db = service();
    await db.from('access_token_secrets').delete().eq('token_id', s.tokenId);
    await db.from('access_tokens').delete().eq('id', s.tokenId);
    await db.from('projects').delete().eq('workspace_id', s.workspaceId);
    await db.from('workspace_members').delete().eq('workspace_id', s.workspaceId);
    await db.from('workspaces').delete().eq('id', s.workspaceId);
    const { count } = await db.from('workspaces').select('id', { count: 'exact', head: true }).like('slug', `${PREFIX}%`);
    if (count !== 0) {
      throw new Error(`[module archived name] ${count} fixture workspace(s) survived the teardown.`);
    }
  });

  it('names the archived Module when a create reuses its name', async () => {
    const s = need();
    const response = await CREATE(send('POST', `projects/${s.projectId}/modules`, s.token, { name: 'Checkout', parent_module_id: s.parentId }));
    const body = await response.json() as ErrorBody;

    expect(response.status).toBe(409);
    expect(body.error.code).toBe('conflict');
    expect(body.error.message).toBe(ARCHIVED_MESSAGE);
    expect(body.error.details).toEqual({
      reason: 'module_name_archived',
      archived_module_id: s.archivedId,
      archived_module_name: 'Checkout',
    });
  });

  it('names the archived Module when a rename reuses its name', async () => {
    const s = need();
    const response = await PATCH(send('PATCH', `modules/${s.otherId}`, s.token, { name: 'Checkout' }));
    const body = await response.json() as ErrorBody;

    expect(response.status).toBe(409);
    expect(body.error.message).toBe(ARCHIVED_MESSAGE);
    expect(body.error.details.reason).toBe('module_name_archived');
    expect(body.error.details.archived_module_id).toBe(s.archivedId);
  });

  it('names the archived Module when a move lands on its name', async () => {
    const s = need();
    const response = await PATCH(send('PATCH', `modules/${s.outsiderId}`, s.token, { parent_module_id: s.parentId }));
    const body = await response.json() as ErrorBody;

    expect(response.status).toBe(409);
    expect(body.error.message).toBe(ARCHIVED_MESSAGE);
    expect(body.error.details.reason).toBe('module_name_archived');
    expect(body.error.details.archived_module_id).toBe(s.archivedId);
  });

  it('keeps the plain duplicate answer when the clash is with an active sibling', async () => {
    const s = need();
    const created = await CREATE(send('POST', `projects/${s.projectId}/modules`, s.token, { name: 'Payments', parent_module_id: s.parentId }));
    const renamed = await PATCH(send('PATCH', `modules/${s.otherId}`, s.token, { name: 'Payments' }));
    const moved = await PATCH(send('PATCH', `modules/${s.outsiderPaymentsId}`, s.token, { parent_module_id: s.parentId }));

    for (const response of [created, renamed, moved]) {
      const body = await response.json() as ErrorBody;
      expect(response.status).toBe(409);
      expect(body.error.message).toBe(PLAIN_MESSAGE);
      expect(body.error.details).toEqual({ reason: 'module_slug_duplicate' });
    }
  });
});
