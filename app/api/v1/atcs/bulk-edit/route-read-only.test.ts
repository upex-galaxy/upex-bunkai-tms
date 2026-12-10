import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));
const { POST } = await import('./route');
const { mintPat } = await import('@lib/api/pat');

// A read-only Project (0140) must be refused by the route, never previewed as "will change".

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const qaEmail = process.env.QA_E2E_USER_EMAIL;
const qaPassword = process.env.QA_E2E_USER_PASSWORD;
const hasEnv = Boolean(url && serviceKey);
if (!hasEnv) {
  console.warn('[atc bulk-edit read-only] SKIPPED ENTIRELY: no database environment.');
}
const describeOrSkip = hasEnv ? describe : describe.skip;
const PREFIX = `bulkro-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`[atc bulk-edit read-only] fixture seed failed at "${what}": ${result.error?.message ?? 'no row returned'}`);
  }
  return result.data;
}

interface Locked {
  workspaceId: string
  projectIds: string[]
  readOnly: { projectId: string, atcIds: string[] }
  writable: { projectId: string, atcIds: string[] }
  token: string
  tokenId: string
}

let owned: Locked | null = null;
let viewed: Locked | null = null;

function need(seed: Locked | null): Locked {
  if (!seed) { throw new Error('[atc bulk-edit read-only] the fixture was not seeded; refusing to pass.'); }
  return seed;
}

function call(token: string, body: unknown): NextRequest {
  return new NextRequest('https://app.test/api/v1/atcs/bulk-edit', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

async function layerOf(atcId: string): Promise<string> {
  return must(await service().from('atcs').select('layer').eq('id', atcId).single(), 'atc read').layer as string;
}

async function seedAtcs(projectId: string, label: string): Promise<string[]> {
  const db = service();
  const moduleRow = must(await db.from('modules').insert({ project_id: projectId, path: `${PREFIX}-${label}`, name: label }).select('id').single(), 'module');
  const story = must(await db.from('user_stories').insert({ module_id: moduleRow.id, title: `${PREFIX} ${label}` }).select('id').single(), 'story');
  const ids: string[] = [];
  for (const i of [1, 2]) {
    const atc = must(await db.from('atcs').insert({
      project_id: projectId,
      module_id: moduleRow.id,
      user_story_id: story.id,
      slug: `${PREFIX}-${label}/atc-0000000${i}`,
      title: `${PREFIX} ${label} atc ${i}`,
      layer: 'UI',
    }).select('id').single(), `atc ${label}-${i}`);
    ids.push(atc.id as string);
  }
  return ids;
}

describeOrSkip('POST /api/v1/atcs/bulk-edit on a read-only Project', () => {
  beforeEach(() => {
    expect.hasAssertions();
  });

  async function lockedWorkspace(userId: string, role: 'owner' | 'viewer', suffix: string): Promise<Locked> {
    const db = service();
    const ws = must(await db.from('workspaces').insert({ slug: `${PREFIX}-${suffix}`, name: `${PREFIX} ${suffix}`, owner_user_id: userId, plan: 'cloud' }).select('id').single(), 'workspace');
    must(await db.from('workspace_members').insert({ workspace_id: ws.id, user_id: userId, role, status: 'active' }).select('user_id').single(), 'membership');
    const projectIds: string[] = [];
    for (const i of [1, 2, 3, 4]) {
      const project = must(await db.from('projects').insert({ workspace_id: ws.id, slug: `${PREFIX}-${suffix}-p${i}`, name: `${PREFIX} ${suffix} p${i}` }).select('id').single(), `project ${i}`);
      projectIds.push(project.id as string);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const readOnlyAtcs = await seedAtcs(projectIds[0], `${suffix}-ro`);
    const writableAtcs = await seedAtcs(projectIds[3], `${suffix}-rw`);
    must(await db.from('workspaces').update({ plan: 'community' }).eq('id', ws.id).select('id').single(), 'downgrade');
    const locked = must(await db.rpc('bunkai_read_only_project_ids', { p_workspace_id: ws.id }), 'read-only lookup');
    if (!(locked as string[]).includes(projectIds[0])) {
      throw new Error('[atc bulk-edit read-only] the oldest Project is not read-only: the fixture does not model the lock.');
    }
    const pat = await mintPat({ admin: db, userId, workspaceId: ws.id as string, name: `${PREFIX}-${suffix}`, scopes: ['atc:read', 'atc:write'] });
    return {
      workspaceId: ws.id as string,
      projectIds,
      readOnly: { projectId: projectIds[0], atcIds: readOnlyAtcs },
      writable: { projectId: projectIds[3], atcIds: writableAtcs },
      token: pat.token,
      tokenId: pat.id,
    };
  }

  beforeAll(async () => {
    if (!anonKey || !qaEmail || !qaPassword) {
      throw new Error('[atc bulk-edit read-only] NEXT_PUBLIC_SUPABASE_ANON_KEY, QA_E2E_USER_EMAIL and QA_E2E_USER_PASSWORD are required when a database environment is present.');
    }
    const auth = createClient(url!, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: signIn, error: signInError } = await auth.auth.signInWithPassword({ email: qaEmail, password: qaPassword });
    if (signInError || !signIn.user) {
      throw new Error(`[atc bulk-edit read-only] QA_E2E login failed (${signInError?.message ?? 'no user returned'}).`);
    }
    const userId = signIn.user.id;
    await auth.auth.signOut();
    owned = await lockedWorkspace(userId, 'owner', 'own');
    viewed = await lockedWorkspace(userId, 'viewer', 'view');
  });

  afterAll(async () => {
    const db = service();
    for (const s of [owned, viewed]) {
      if (!s) { continue; }
      await db.from('access_token_secrets').delete().eq('token_id', s.tokenId);
      await db.from('access_tokens').delete().eq('id', s.tokenId);
      await db.from('workspaces').update({ plan: 'cloud' }).eq('id', s.workspaceId);
      await db.from('atcs').delete().in('project_id', s.projectIds);
      await db.from('modules').delete().in('project_id', s.projectIds);
      await db.from('projects').delete().in('id', s.projectIds);
      await db.from('workspace_members').delete().eq('workspace_id', s.workspaceId);
      await db.from('workspaces').delete().eq('id', s.workspaceId);
    }
    const { count } = await db.from('workspaces').select('id', { count: 'exact', head: true }).like('slug', `${PREFIX}%`);
    if (count !== 0) {
      throw new Error(`[atc bulk-edit read-only] ${count} fixture workspace(s) survived the teardown.`);
    }
  });

  it.each([true, false])('refuses a read-only Project with 422 project_read_only and writes nothing (dry_run %p)', async (dryRun) => {
    const s = need(owned);
    const response = await POST(call(s.token, {
      project_id: s.readOnly.projectId,
      field: 'layer',
      change: { layer: 'API' },
      items: s.readOnly.atcIds.map(id => ({ id, version: 1 })),
      dry_run: dryRun,
    }));
    const body = await response.json();
    expect(response.status).toBe(422);
    expect(body.error.code).toBe('project_read_only');
    expect(body.error.details.reason).toBe('project_read_only');
    for (const id of s.readOnly.atcIds) {
      expect(await layerOf(id)).toBe('UI');
    }
  });

  it('still edits a writable Project of the same workspace', async () => {
    const s = need(owned);
    const items = s.writable.atcIds.map(id => ({ id, version: 1 }));
    const preview = await POST(call(s.token, { project_id: s.writable.projectId, field: 'layer', change: { layer: 'API' }, items, dry_run: true }));
    expect(preview.status).toBe(200);
    expect((await preview.json()).changed).toBe(2);
    const applied = await POST(call(s.token, { project_id: s.writable.projectId, field: 'layer', change: { layer: 'API' }, items, dry_run: false }));
    expect(applied.status).toBe(200);
    expect((await applied.json()).changed).toBe(2);
    expect(await layerOf(s.writable.atcIds[0])).toBe('API');
  });

  it('answers a Viewer on a read-only Project with 403 forbidden_role, the role check coming first', async () => {
    const s = need(viewed);
    const response = await POST(call(s.token, {
      project_id: s.readOnly.projectId,
      field: 'layer',
      change: { layer: 'API' },
      items: s.readOnly.atcIds.map(id => ({ id, version: 1 })),
      dry_run: true,
    }));
    const body = await response.json();
    expect(response.status).toBe(403);
    expect(body.error.details.reason).toBe('forbidden_role');
  });

  it('never previews ATCs of a read-only Project sent under a writable project_id', async () => {
    const s = need(owned);
    const response = await POST(call(s.token, {
      project_id: s.writable.projectId,
      field: 'layer',
      change: { layer: 'API' },
      items: s.readOnly.atcIds.map(id => ({ id, version: 1 })),
      dry_run: true,
    }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.changed).toBe(0);
    expect(body.outcomes.map((o: { reason: string }) => o.reason)).toEqual(['not_found', 'not_found']);
  });
});
