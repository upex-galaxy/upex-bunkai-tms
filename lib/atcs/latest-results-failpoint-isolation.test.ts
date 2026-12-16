import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

// BK-3348: the latest Run results read can be forced to fail for one workspace
// (migration 0160, ADR-0022 point 5), so the workbench "could not load" state can
// be tested. Against the real database: a mocked rpc proves nothing about a
// DEFINER function. Fixtures are throwaway and carry PREFIX; afterAll fails the
// file if any workspace, failpoint or user with it remains. Shared-DB test: run it
// alone, after migration 0160 is applied.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(url && serviceKey);
const describeOrSkip = hasEnv ? describe : describe.skip;

const RPC = 'bunkai_atc_latest_results';
const FAILPOINT = 'atc_latest_results.read';
const PREFIX = `bk3348-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const STRANGER_ID = '00000000-0000-0000-0000-000000000000';

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

async function ok<T>(promise: PromiseLike<{ data: T, error: { message: string } | null }>): Promise<NonNullable<T>> {
  const { data, error } = await promise;
  if (error) { throw new Error(error.message); }
  return data as NonNullable<T>;
}

interface Side { workspaceId: string, projectId: string }

let userId = '';
let sideA: Side | null = null;
let sideB: Side | null = null;
let skipReason: string | null = null;
const workspaceIds: string[] = [];

function ready(): { a: Side, b: Side } {
  if (skipReason) { throw new Error(`precondition not met: ${skipReason}`); }
  return { a: sideA!, b: sideB! };
}

async function seedSide(db: ReturnType<typeof service>, tag: string): Promise<Side> {
  const workspace = await ok(db.from('workspaces').insert({ slug: `${PREFIX}-${tag}`, name: `${PREFIX} ${tag}`, owner_user_id: userId }).select('id').single());
  const workspaceId = workspace.id as string;
  workspaceIds.push(workspaceId);
  await ok(db.from('workspace_members').upsert({ workspace_id: workspaceId, user_id: userId, role: 'owner', status: 'active' }).select());
  const project = await ok(db.from('projects').insert({ workspace_id: workspaceId, slug: `${PREFIX}-${tag}-p`, name: `${PREFIX} ${tag} project` }).select('id').single());
  const projectId = project.id as string;
  const moduleRow = await ok(db.from('modules').insert({ project_id: projectId, path: `${PREFIX}-${tag}-m`, name: `${PREFIX} ${tag} module` }).select('id').single());
  const story = await ok(db.from('user_stories').insert({ module_id: moduleRow.id, title: `${PREFIX} ${tag} story` }).select('id').single());
  await ok(db.from('atcs').insert({ project_id: projectId, module_id: moduleRow.id, user_story_id: story.id, slug: `${PREFIX}-${tag}-atc`, title: `${PREFIX} ${tag} atc`, layer: 'UI' }).select('id').single());
  return { workspaceId, projectId };
}

async function arm(workspaceId: string) {
  await ok(service().from('bunkai_test_failpoints').insert({ name: FAILPOINT, workspace_id: workspaceId }).select());
}

async function clear(workspaceId: string) {
  await ok(service().from('bunkai_test_failpoints').delete().eq('name', FAILPOINT).eq('workspace_id', workspaceId).select());
}

describeOrSkip('BK-3348 — atc_latest_results.read failpoint', () => {
  beforeAll(async () => {
    const db = service();
    const user = await db.auth.admin.createUser({ email: `qa-${PREFIX}@bunkai-qa.dev`, password: crypto.randomUUID(), email_confirm: true });
    if (user.error) { throw user.error; }
    userId = user.data.user.id;
    sideA = await seedSide(db, 'a');
    sideB = await seedSide(db, 'b');
    const reader = await db.rpc(RPC, { p_actor_user_id: userId, p_project_id: sideA.projectId });
    if (reader.error) {
      skipReason = `${RPC} is not readable on a clean workspace (${reader.error.code ?? 'unknown'}: ${reader.error.message}).`;
    }
  }, 60_000);

  afterAll(async () => {
    const db = service();
    const failures: string[] = [];
    if (workspaceIds.length > 0) {
      const { count: failpointsLeft } = await db.from('bunkai_test_failpoints').select('name', { count: 'exact', head: true }).in('workspace_id', workspaceIds);
      if ((failpointsLeft ?? 0) !== 0) {
        failures.push(`${failpointsLeft} failpoints were left armed by the tests`);
      }
      await db.from('bunkai_test_failpoints').delete().in('workspace_id', workspaceIds);
      const { error } = await db.from('workspaces').delete().in('id', workspaceIds);
      if (error) { failures.push(`workspaces: ${error.message}`); }
    }
    if (userId) {
      const { error } = await db.auth.admin.deleteUser(userId);
      if (error) { failures.push(`user: ${error.message}`); }
    }
    const { count: wsLeft } = await db.from('workspaces').select('id', { count: 'exact', head: true }).like('slug', `${PREFIX}%`);
    const { count: fpLeft } = workspaceIds.length > 0
      ? await db.from('bunkai_test_failpoints').select('name', { count: 'exact', head: true }).in('workspace_id', workspaceIds)
      : { count: 0 };
    const userLeft = userId ? Boolean((await db.auth.admin.getUserById(userId)).data?.user) : false;
    console.log(`[bk3348] cleanup: ${wsLeft ?? 'unknown'} workspaces, ${fpLeft ?? 'unknown'} failpoints, ${userLeft ? 1 : 0} users left`);
    if ((wsLeft ?? 0) !== 0) { failures.push(`${wsLeft} ${PREFIX} workspaces remain`); }
    if ((fpLeft ?? 0) !== 0) { failures.push(`${fpLeft} failpoints remain`); }
    if (userLeft) { failures.push('the throwaway user remains'); }
    if (failures.length > 0) {
      throw new Error(`BK-3348 cleanup left rows behind: ${failures.join('; ')}`);
    }
  }, 60_000);

  it('raises test_failpoint for the armed workspace only, and reads normally again once cleared', async () => {
    const { a, b } = ready();
    await arm(a.workspaceId);
    try {
      const armed = await service().rpc(RPC, { p_actor_user_id: userId, p_project_id: a.projectId });
      expect(armed.error?.code).toBe('P0001');
      expect(armed.error?.message).toBe('test_failpoint');

      const neighbour = await service().rpc(RPC, { p_actor_user_id: userId, p_project_id: b.projectId });
      expect(neighbour.error).toBeNull();
      expect(Array.isArray(neighbour.data)).toBe(true);
    }
    finally {
      await clear(a.workspaceId);
    }

    const cleared = await service().rpc(RPC, { p_actor_user_id: userId, p_project_id: a.projectId });
    expect(cleared.error).toBeNull();
    expect(Array.isArray(cleared.data)).toBe(true);
  }, 30_000);

  it('answers a non-member P0002, never the failpoint, while the workspace is armed', async () => {
    const { a } = ready();
    await arm(a.workspaceId);
    try {
      const stranger = await service().rpc(RPC, { p_actor_user_id: STRANGER_ID, p_project_id: a.projectId });
      expect(stranger.error?.code).toBe('P0002');
    }
    finally {
      await clear(a.workspaceId);
    }
  }, 30_000);
});
