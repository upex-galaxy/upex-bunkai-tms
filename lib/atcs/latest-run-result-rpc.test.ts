import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { fetchLatestResults } from './latest-run-result';
import { PARITY_CASES } from './latest-run-result.fixture';

// BK-2486 — DB-integration test for `bunkai_atc_latest_results` (migration
// 0148), the mandatory real-database proof of ADR-0012-rpc-authorization-invariant.
//
//   * parity: every case of the shared fixture (`latest-run-result.fixture.ts`)
//     is seeded as real Runs and positions, and the RPC returns the status the
//     TS rule returns for the same data;
//   * scope: a Run counts by ATC identity whatever its own Project; an ATC of
//     another Project is never returned; archived ATCs are read only when named;
//   * authorization: a non-member actor and a spoofed actor both get the
//     identical P0002, and `anon` has no EXECUTE;
//   * the TS wrapper returns the same map.
//
// Everything is created under a unique `bk2486-` prefix with a throwaway user
// and workspace, and deleted in `afterAll`, even when a case fails. Env-gated:
// without the Supabase service env the suite SKIPS; with the env but without
// migration 0148 applied it skips loudly through `skipReason`.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(url && serviceKey);
const describeOrSkip = hasEnv ? describe : describe.skip;

const RPC = 'bunkai_atc_latest_results';
const PREFIX = `bk2486-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function uuidFor(caseIndex: number, runIndex: number): string {
  return `20260000-0000-4000-8000-${String(caseIndex).padStart(4, '0')}${String(runIndex).padStart(8, '0')}`;
}

interface Fixture {
  userId: string
  workspaceId: string
  projectAId: string
  projectBId: string
  atcByCase: Map<number, string>
  archivedAtcId: string
  otherProjectAtcId: string
  crossProjectAtcId: string
}

let fixture: Fixture | null = null;
let skipReason: string | null = null;
let createdUserId: string | null = null;
let createdWorkspaceId: string | null = null;

function ready(): Fixture {
  if (skipReason) { throw new Error(`precondition not met: ${skipReason}`); }
  return fixture!;
}

async function ok<T>(promise: PromiseLike<{ data: T, error: { message: string } | null }>): Promise<NonNullable<T>> {
  const { data, error } = await promise;
  if (error) { throw new Error(error.message); }
  return data as NonNullable<T>;
}

describeOrSkip('BK-2486 — bunkai_atc_latest_results', () => {
  beforeAll(async () => {
    const db = service();
    const probe = await db.rpc(RPC, { p_actor_user_id: ZERO_UUID, p_project_id: ZERO_UUID });
    if (probe.error && probe.error.code !== 'P0002') {
      skipReason = `${RPC} is not deployed yet (${probe.error.code ?? 'unknown'}). Apply migration 0148_atc_latest_run_results.sql.`;
      return;
    }

    const password = crypto.randomUUID();
    const user = await db.auth.admin.createUser({
      email: `qa-bk2486-${PREFIX}@bunkai-qa.dev`,
      password,
      email_confirm: true,
    });
    if (user.error) { throw user.error; }
    const userId = user.data.user.id;
    createdUserId = userId;

    const workspace = await ok(db.from('workspaces').insert({ slug: `${PREFIX}-ws`, name: PREFIX, owner_user_id: userId }).select('id').single());
    const workspaceId = workspace.id as string;
    createdWorkspaceId = workspaceId;
    await ok(db.from('workspace_members').upsert({ workspace_id: workspaceId, user_id: userId, role: 'owner', status: 'active' }).select());

    const projects = await ok(db.from('projects').insert([
      { workspace_id: workspaceId, slug: `${PREFIX}-a`, name: `${PREFIX} A` },
      { workspace_id: workspaceId, slug: `${PREFIX}-b`, name: `${PREFIX} B` },
    ]).select('id, slug'));
    const projectAId = projects.find(p => (p.slug as string).endsWith('-a'))!.id as string;
    const projectBId = projects.find(p => (p.slug as string).endsWith('-b'))!.id as string;

    const modules = await ok(db.from('modules').insert([
      { project_id: projectAId, path: `${PREFIX}-ma`, name: `${PREFIX} MA` },
      { project_id: projectBId, path: `${PREFIX}-mb`, name: `${PREFIX} MB` },
    ]).select('id, project_id'));
    const moduleAId = modules.find(m => m.project_id === projectAId)!.id as string;
    const moduleBId = modules.find(m => m.project_id === projectBId)!.id as string;

    const stories = await ok(db.from('user_stories').insert([
      { module_id: moduleAId, title: `${PREFIX} story A` },
      { module_id: moduleBId, title: `${PREFIX} story B` },
    ]).select('id, module_id'));
    const storyAId = stories.find(s => s.module_id === moduleAId)!.id as string;
    const storyBId = stories.find(s => s.module_id === moduleBId)!.id as string;

    const envs = await ok(db.from('project_environments').insert([
      { project_id: projectAId, name: 'bk2486 env' },
      { project_id: projectBId, name: 'bk2486 env' },
    ]).select('id, project_id'));
    const envAId = envs.find(e => e.project_id === projectAId)!.id as string;
    const envBId = envs.find(e => e.project_id === projectBId)!.id as string;

    const test = await ok(db.from('tests').insert({ workspace_id: workspaceId, title: `${PREFIX} test`, created_by: userId }).select('id').single());
    const testId = test.id as string;

    const atcRows = PARITY_CASES.map((c, index) => ({
      project_id: projectAId,
      module_id: moduleAId,
      user_story_id: storyAId,
      slug: `${PREFIX}-case-${index}`,
      title: `${PREFIX} ${c.name}`.slice(0, 120),
      layer: 'UI',
    }));
    const extraAtcs = [
      { project_id: projectAId, module_id: moduleAId, user_story_id: storyAId, slug: `${PREFIX}-archived`, title: `${PREFIX} archived`, layer: 'UI', archived_at: new Date().toISOString() },
      { project_id: projectBId, module_id: moduleBId, user_story_id: storyBId, slug: `${PREFIX}-other`, title: `${PREFIX} other project`, layer: 'UI' },
      { project_id: projectAId, module_id: moduleAId, user_story_id: storyAId, slug: `${PREFIX}-cross`, title: `${PREFIX} cross project run`, layer: 'UI' },
    ];
    const atcs = await ok(db.from('atcs').insert([...atcRows, ...extraAtcs]).select('id, slug'));
    const idBySlug = new Map(atcs.map(a => [a.slug as string, a.id as string]));
    const atcByCase = new Map<number, string>();
    PARITY_CASES.forEach((_, index) => atcByCase.set(index, idBySlug.get(`${PREFIX}-case-${index}`)!));

    const runRows: Record<string, unknown>[] = [];
    const positionRows: Record<string, unknown>[] = [];
    let token = 0;
    const addRun = (id: string, projectId: string, envId: string, status: string, startedAt: string) => {
      token += 1;
      runRows.push({
        id,
        workspace_id: workspaceId,
        project_id: projectId,
        test_id: testId,
        environment_id: envId,
        status,
        executor_mode: 'human',
        executor_user_id: userId,
        start_token: `${PREFIX}-${token}`,
        test_title: `${PREFIX} test`,
        started_at: startedAt,
        finished_at: status === 'running' ? null : startedAt,
        abort_reason: status === 'aborted' ? 'aborted by the bk2486 fixture' : null,
      });
    };

    PARITY_CASES.forEach((c, caseIndex) => {
      const runIds = [...new Set(c.positions.map(p => p.runId))].sort();
      for (const runId of runIds) {
        const first = c.positions.find(p => p.runId === runId)!;
        addRun(uuidFor(caseIndex, runIds.indexOf(runId) + 1), projectAId, envAId, first.runStatus, first.runStartedAt);
      }
      for (const p of c.positions) {
        positionRows.push({
          run_id: uuidFor(caseIndex, runIds.indexOf(p.runId) + 1),
          atc_id: atcByCase.get(caseIndex),
          position: p.position,
          atc_title: `${PREFIX} ${c.name}`.slice(0, 120),
          status: p.positionStatus,
        });
      }
    });

    const crossAtcId = idBySlug.get(`${PREFIX}-cross`)!;
    const archivedAtcId = idBySlug.get(`${PREFIX}-archived`)!;
    const otherProjectAtcId = idBySlug.get(`${PREFIX}-other`)!;
    const crossRunId = uuidFor(9000, 1);
    addRun(crossRunId, projectBId, envBId, 'failed', '2026-11-24T10:00:00.000Z');
    positionRows.push({ run_id: crossRunId, atc_id: crossAtcId, position: 1, atc_title: `${PREFIX} cross`, status: 'failed' });
    const archivedRunId = uuidFor(9000, 2);
    addRun(archivedRunId, projectAId, envAId, 'failed', '2026-11-24T10:00:00.000Z');
    positionRows.push({ run_id: archivedRunId, atc_id: archivedAtcId, position: 1, atc_title: `${PREFIX} archived`, status: 'failed' });
    const otherRunId = uuidFor(9000, 3);
    addRun(otherRunId, projectBId, envBId, 'failed', '2026-11-24T10:00:00.000Z');
    positionRows.push({ run_id: otherRunId, atc_id: otherProjectAtcId, position: 1, atc_title: `${PREFIX} other`, status: 'failed' });

    await ok(db.from('runs').insert(runRows).select('id'));
    await ok(db.from('run_atcs').insert(positionRows).select('id'));

    fixture = { userId, workspaceId, projectAId, projectBId, atcByCase, archivedAtcId, otherProjectAtcId, crossProjectAtcId: crossAtcId };
  }, 120_000);

  afterAll(async () => {
    const db = service();
    if (createdWorkspaceId) { await db.from('workspaces').delete().eq('id', createdWorkspaceId); }
    if (createdUserId) { await db.auth.admin.deleteUser(createdUserId); }
  }, 60_000);

  it('returns, for every shared fixture case, the status the TS rule returns', async () => {
    const f = ready();
    const { data, error } = await service().rpc(RPC, { p_actor_user_id: f.userId, p_project_id: f.projectAId });
    expect(error).toBeNull();
    const byAtc = new Map((data as { atc_id: string, status: string }[]).map(r => [r.atc_id, r.status]));
    const mismatches = PARITY_CASES.flatMap((c, index) => {
      const got = byAtc.get(f.atcByCase.get(index)!) ?? 'unrun';
      return got === c.expected ? [] : [{ case: c.name, expected: c.expected, got }];
    });
    expect(mismatches).toEqual([]);
  });

  it('counts a Run stored under another Project by ATC identity', async () => {
    const f = ready();
    const results = await fetchLatestResults(service(), { actorUserId: f.userId, projectId: f.projectAId });
    expect(results.get(f.crossProjectAtcId)).toBe('fail');
  });

  it('never returns an ATC of another Project, even when named', async () => {
    const f = ready();
    const named = await fetchLatestResults(service(), { actorUserId: f.userId, projectId: f.projectAId, atcIds: [f.otherProjectAtcId] });
    expect(named.size).toBe(0);
    const all = await fetchLatestResults(service(), { actorUserId: f.userId, projectId: f.projectAId });
    expect(all.has(f.otherProjectAtcId)).toBe(false);
  });

  it('reads an archived ATC only when it is named, and skips it in the whole-Project read', async () => {
    const f = ready();
    const all = await fetchLatestResults(service(), { actorUserId: f.userId, projectId: f.projectAId });
    expect(all.has(f.archivedAtcId)).toBe(false);
    const named = await fetchLatestResults(service(), { actorUserId: f.userId, projectId: f.projectAId, atcIds: [f.archivedAtcId] });
    expect(named.get(f.archivedAtcId)).toBe('fail');
  });

  it('answers the same P0002 code for an actor outside the workspace and for an unknown Project', async () => {
    const f = ready();
    const stranger = await service().rpc(RPC, { p_actor_user_id: ZERO_UUID, p_project_id: f.projectAId });
    const missing = await service().rpc(RPC, { p_actor_user_id: f.userId, p_project_id: ZERO_UUID });
    expect(stranger.error?.code).toBe('P0002');
    expect(missing.error?.code).toBe('P0002');
  });

  it('refuses a spoofed actor for a signed-in caller and EXECUTE for anon', async () => {
    const f = ready();
    if (!anonKey) { throw new Error('precondition not met: NEXT_PUBLIC_SUPABASE_ANON_KEY is not set'); }
    const anon = createClient(url!, anonKey, { auth: { persistSession: false } });
    const denied = await anon.rpc(RPC, { p_actor_user_id: f.userId, p_project_id: f.projectAId });
    expect(denied.error).not.toBeNull();
    expect(denied.data).toBeNull();

    const email = process.env.QA_E2E_USER_EMAIL;
    const password = process.env.QA_E2E_USER_PASSWORD;
    if (!email || !password) { throw new Error('precondition not met: QA_E2E_USER_EMAIL / QA_E2E_USER_PASSWORD are not set'); }
    const signedIn = createClient(url!, anonKey, { auth: { persistSession: false } });
    const login = await signedIn.auth.signInWithPassword({ email, password });
    expect(login.error).toBeNull();
    const spoof = await signedIn.rpc(RPC, { p_actor_user_id: f.userId, p_project_id: f.projectAId });
    expect(spoof.error?.code).toBe('P0002');
    const ownButOutsider = await signedIn.rpc(RPC, { p_actor_user_id: login.data.user!.id, p_project_id: f.projectAId });
    expect(ownButOutsider.error?.code).toBe('P0002');
  });
});
