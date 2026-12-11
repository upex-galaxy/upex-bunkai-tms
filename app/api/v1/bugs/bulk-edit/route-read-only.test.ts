import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';

void mock.module('server-only', () => ({}));
const { performBugBulkEdit } = await import('./route');

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const qaEmail = process.env.QA_E2E_USER_EMAIL;
const qaPassword = process.env.QA_E2E_USER_PASSWORD;
const hasEnv = Boolean(url && anonKey && serviceKey && qaEmail && qaPassword);
if (!hasEnv) {
  console.warn('[bug bulk-edit read-only] SKIPPED ENTIRELY: no database environment.');
}
const describeOrSkip = hasEnv ? describe : describe.skip;
const PREFIX = `bk-3303-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const MISSING_BUG = '22222222-2222-4222-8222-222222222222';

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`[bug bulk-edit read-only] fixture seed failed at "${what}": ${result.error?.message ?? 'no row returned'}`);
  }
  return result.data;
}

interface Fixture {
  userId: string
  userDb: ReturnType<typeof createClient>
  workspaceId: string
  readOnlyProjectId: string
  writableProjectId: string
}

let fixture: Fixture | null = null;

function need(): Fixture {
  if (!fixture) {
    throw new Error('[bug bulk-edit read-only] the fixture was not seeded; refusing to pass.');
  }
  return fixture;
}

async function attempt(projectId: string, dryRun: boolean) {
  const { userId, userDb } = need();
  try {
    await performBugBulkEdit(
      { userId, workspaceId: null, via: 'cookie', db: userDb } as never,
      { project_id: projectId, field: 'status', change: { status: 'in_progress' }, items: [{ id: MISSING_BUG, version: null }], dry_run: dryRun } as never,
      service() as never,
    );
    return { status: 200, code: 'ok' };
  }
  catch (error) {
    const failure = error as { status?: number, code?: string };
    return { status: failure.status, code: failure.code };
  }
}

describeOrSkip('POST /api/v1/bugs/bulk-edit: read-only Project', () => {
  beforeAll(async () => {
    const db = service();
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const signIn = await anon.auth.signInWithPassword({ email: qaEmail!, password: qaPassword! });
    if (signIn.error || !signIn.data.session) {
      throw new Error('[bug bulk-edit read-only] the QA sign-in failed; refusing to pass.');
    }
    const signedIn = signIn.data;
    const userId = signedIn.user.id;
    const workspace = must(await db.from('workspaces').insert({ slug: `${PREFIX}-ws`, name: PREFIX, owner_user_id: userId, plan: 'cloud' }).select('id').single(), 'workspace');
    fixture = { userId, userDb: createClient(url!, anonKey!, { global: { headers: { Authorization: `Bearer ${signedIn.session.access_token}` } }, auth: { persistSession: false } }), workspaceId: workspace.id as string, readOnlyProjectId: '', writableProjectId: '' };
    must(await db.from('workspace_members').insert({ workspace_id: workspace.id, user_id: userId, role: 'owner', status: 'active' }).select('user_id'), 'membership');
    const projectIds: string[] = [];
    for (const i of [1, 2, 3, 4]) {
      const project = must(await db.from('projects').insert({ workspace_id: workspace.id, slug: `${PREFIX}-p${i}`, name: `${PREFIX} p${i}`, created_at: new Date(Date.UTC(2026, 0, i)).toISOString() }).select('id').single(), `project ${i}`);
      projectIds.push(project.id as string);
    }
    must(await db.from('workspaces').update({ plan: 'community' }).eq('id', workspace.id).select('id').single(), 'downgrade');
    const locked = must(await db.rpc('bunkai_read_only_project_ids', { p_workspace_id: workspace.id }), 'read-only lookup') as string[];
    if (!locked.includes(projectIds[0])) {
      throw new Error('[bug bulk-edit read-only] the oldest Project is not read-only: the fixture does not model the lock.');
    }
    fixture.readOnlyProjectId = projectIds[0];
    fixture.writableProjectId = projectIds[3];
  }, 60_000);

  afterAll(async () => {
    if (fixture) {
      await service().from('workspaces').delete().eq('id', fixture.workspaceId);
    }
  }, 60_000);

  it('answers 422 project_read_only for a write and for a dry run (AC16)', async () => {
    for (const dryRun of [false, true]) {
      expect(await attempt(need().readOnlyProjectId, dryRun)).toEqual({ status: 422, code: 'project_read_only' });
    }
  });

  it('a writable Project of the same workspace passes the gate', async () => {
    for (const dryRun of [false, true]) {
      expect(await attempt(need().writableProjectId, dryRun)).toEqual({ status: 200, code: 'ok' });
    }
  });

  it('answers 404 not_found once the workspace is soft-deleted, never 422', async () => {
    const db = service();
    must(await db.from('workspaces').update({ deleted_at: new Date().toISOString() }).eq('id', need().workspaceId).select('id').single(), 'soft delete');
    for (const dryRun of [false, true]) {
      expect(await attempt(need().readOnlyProjectId, dryRun)).toEqual({ status: 404, code: 'not_found' });
    }
  });
});
