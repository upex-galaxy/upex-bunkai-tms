import type { getAuth } from '@lib/api/handler';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { archivedNameConflict, archivedNameMessage } from './archived-name-conflict';

// BK-3307: the lookup behind the `module_name_archived` refusal. The first block
// uses a query double; the second reads real rows through PostgREST.

type Db = ReturnType<typeof getAuth>['db'];

function fakeDb(result: { data: unknown, error: { message: string } | null }): Db {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => result,
  };
  return { from: () => chain } as unknown as Db;
}

const target = { projectId: 'p1', path: 'p/checkout' };

describe('archivedNameConflict (query double)', () => {
  it('answers a 409 naming the archived Module', async () => {
    const error = await archivedNameConflict(
      fakeDb({ data: { id: 'm1', name: 'Checkout', archived_at: '2026-12-01T00:00:00Z' }, error: null }),
      target,
    );

    expect(error?.status).toBe(409);
    expect(error?.code).toBe('conflict');
    expect(error?.message).toBe(archivedNameMessage('Checkout'));
    expect(error?.details).toEqual({ reason: 'module_name_archived', archived_module_id: 'm1', archived_module_name: 'Checkout' });
  });

  it('returns null for an active sibling, a missing row and a failed read', async () => {
    const active = await archivedNameConflict(fakeDb({ data: { id: 'm1', name: 'Checkout', archived_at: null }, error: null }), target);
    const missing = await archivedNameConflict(fakeDb({ data: null, error: null }), target);
    const failed = await archivedNameConflict(fakeDb({ data: null, error: { message: 'boom' } }), target);

    expect([active, missing, failed]).toEqual([null, null, null]);
  });
});

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const qaEmail = process.env.QA_E2E_USER_EMAIL;
const qaPassword = process.env.QA_E2E_USER_PASSWORD;
const hasEnv = Boolean(url && serviceKey && anonKey && qaEmail && qaPassword);
const describeOrSkip = hasEnv ? describe : describe.skip;
const PREFIX = `bk3307l-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

setDefaultTimeout(30_000);

describeOrSkip('archivedNameConflict (database)', () => {
  const db = hasEnv ? createClient(url!, serviceKey!, { auth: { persistSession: false } }) : null;
  let workspaceId = '';
  let projectId = '';
  let archivedId = '';

  beforeAll(async () => {
    const auth = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: signIn, error: signInError } = await auth.auth.signInWithPassword({ email: qaEmail!, password: qaPassword! });
    if (signInError || !signIn.user) {
      throw new Error(`[archived name lookup] QA_E2E login failed (${signInError?.message ?? 'no user returned'}).`);
    }
    await auth.auth.signOut();
    const ws = await db!.from('workspaces').insert({ slug: `${PREFIX}-w`, name: `${PREFIX} w`, owner_user_id: signIn.user.id }).select('id').single();
    workspaceId = ws.data!.id as string;
    const project = await db!.from('projects').insert({ workspace_id: workspaceId, slug: `${PREFIX}-p`, name: `${PREFIX} p` }).select('id').single();
    projectId = project.data!.id as string;
    const archived = await db!.from('modules').insert({ project_id: projectId, path: 'p/checkout', name: 'Checkout', archived_at: new Date().toISOString() }).select('id').single();
    archivedId = archived.data!.id as string;
    await db!.from('modules').insert({ project_id: projectId, path: 'p/payments', name: 'Payments' });
  });

  afterAll(async () => {
    if (!db) { return; }
    await db.from('projects').delete().eq('workspace_id', workspaceId);
    await db.from('workspaces').delete().eq('id', workspaceId);
    const { count } = await db.from('workspaces').select('id', { count: 'exact', head: true }).like('slug', `${PREFIX}%`);
    if (count !== 0) {
      throw new Error(`[archived name lookup] ${count} fixture workspace(s) survived the teardown.`);
    }
  });

  it('finds the archived holder of a path, and only that', async () => {
    const archived = await archivedNameConflict(db as unknown as Db, { projectId, path: 'p/checkout' });
    const active = await archivedNameConflict(db as unknown as Db, { projectId, path: 'p/payments' });
    const free = await archivedNameConflict(db as unknown as Db, { projectId, path: 'p/nothing' });

    expect(archived?.details).toEqual({ reason: 'module_name_archived', archived_module_id: archivedId, archived_module_name: 'Checkout' });
    expect(active).toBeNull();
    expect(free).toBeNull();
  });
});
