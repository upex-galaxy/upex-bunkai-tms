import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(url && serviceKey);

const describeOrSkip = hasEnv ? describe : describe.skip;

const PREFIX = `bk2789-close-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const WRITER_ROLES = new Set(['member', 'admin', 'owner']);

interface MemberRow { user_id: string, workspace_id: string, status: string, role: string }
interface Anchor { workspaceId: string, userId: string, projectId: string, environmentId: string }
interface Position { runAtcId: string, stepIds: string[] }

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

type Db = ReturnType<typeof service>;

let anchor: Anchor | null = null;
let testId: string | null = null;
let skipReason: string | null = null;
const runIds: string[] = [];
const stepIds: string[] = [];

function findAnchor(
  writers: MemberRow[],
  projects: Array<{ id: string, workspace_id: string }>,
  environments: Array<{ id: string, project_id: string }>,
): Anchor | undefined {
  const envByProject = new Map<string, string>();
  for (const e of environments) {
    if (!envByProject.has(e.project_id)) { envByProject.set(e.project_id, e.id); }
  }
  for (const m of writers) {
    for (const p of projects) {
      const environmentId = envByProject.get(p.id);
      if (p.workspace_id === m.workspace_id && environmentId) {
        return { workspaceId: m.workspace_id, userId: m.user_id, projectId: p.id, environmentId };
      }
    }
  }
  return undefined;
}

async function seedRun(db: Db, stepsPerPosition: number[]) {
  const runId = crypto.randomUUID();
  const { error: runErr } = await db.from('runs').insert({
    id: runId,
    workspace_id: anchor!.workspaceId,
    project_id: anchor!.projectId,
    test_id: testId!,
    environment_id: anchor!.environmentId,
    status: 'running',
    executor_mode: 'human',
    executor_user_id: anchor!.userId,
    start_token: `${PREFIX}-${runId}`,
    test_title: `${PREFIX} fixture`,
  });
  if (runErr) { throw runErr; }
  runIds.push(runId);

  const positions: Position[] = [];
  for (const [index, count] of stepsPerPosition.entries()) {
    const { data: atc, error: atcErr } = await db
      .from('run_atcs')
      .insert({ run_id: runId, atc_id: null, position: index + 1, atc_title: `${PREFIX} atc ${index + 1}`, status: 'pending' })
      .select('id')
      .single();
    if (atcErr) { throw atcErr; }
    const runAtcId = (atc as { id: string }).id;
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const { data: step, error: stepErr } = await db
        .from('run_steps')
        .insert({ run_atc_id: runAtcId, atc_step_id: null, position: i, content: `${PREFIX} step ${i}`, status: 'pending' })
        .select('id')
        .single();
      if (stepErr) { throw stepErr; }
      ids.push((step as { id: string }).id);
    }
    stepIds.push(...ids);
    positions.push({ runAtcId, stepIds: ids });
  }
  return { runId, positions };
}

async function mark(db: Db, runId: string, stepId: string, status: string) {
  const { error } = await db.rpc('bunkai_mark_run_step', {
    p_actor_user_id: anchor!.userId,
    p_run_id: runId,
    p_run_step_id: stepId,
    p_status: status,
    p_note: null,
    p_evidence_url: null,
    p_via: 'cookie',
  });
  if (error) { throw error; }
}

async function seedPartlyExecutedRun(db: Db) {
  const { runId, positions } = await seedRun(db, [2, 2, 2, 1]);
  const [failedAtc, blockedAtc, passedAtc] = positions;
  await mark(db, runId, failedAtc.stepIds[0], 'failed');
  await mark(db, runId, blockedAtc.stepIds[0], 'blocked');
  await mark(db, runId, passedAtc.stepIds[0], 'passed');
  return { runId, positions };
}

async function positionStatuses(db: Db, positions: Position[]) {
  const { data, error } = await db
    .from('run_atcs')
    .select('id, status')
    .in('id', positions.map(p => p.runAtcId));
  if (error) { throw error; }
  const byId = new Map((data as Array<{ id: string, status: string }>).map(r => [r.id, r.status]));
  return positions.map(p => byId.get(p.runAtcId));
}

async function stepStatuses(db: Db, ids: string[]) {
  const { data, error } = await db.from('run_steps').select('id, status').in('id', ids);
  if (error) { throw error; }
  const byId = new Map((data as Array<{ id: string, status: string }>).map(r => [r.id, r.status]));
  return ids.map(id => byId.get(id));
}

function warn() {
  console.warn(`[close-run-positions] skipped: ${skipReason ?? 'fixture unavailable.'}`);
}

describeOrSkip('BK-2789 — closing a Run settles still-pending positions from their steps', () => {
  beforeAll(async () => {
    const db = service();
    const { data: liveWorkspaces, error: workspacesError } = await db
      .from('workspaces')
      .select('id')
      .is('deleted_at', null);
    if (workspacesError) { throw workspacesError; }
    const liveWorkspaceIds = new Set((liveWorkspaces ?? []).map(w => (w as { id: string }).id));
    const { data: members, error: membersError } = await db
      .from('workspace_members')
      .select('user_id, workspace_id, status, role');
    if (membersError) { throw membersError; }
    const { data: projects, error: projectsError } = await db.from('projects').select('id, workspace_id');
    if (projectsError) { throw projectsError; }
    const { data: environments, error: environmentsError } = await db
      .from('project_environments')
      .select('id, project_id');
    if (environmentsError) { throw environmentsError; }

    const found = findAnchor(
      ((members ?? []) as MemberRow[]).filter(m => m.status === 'active' && WRITER_ROLES.has(m.role) && liveWorkspaceIds.has(m.workspace_id)),
      (projects ?? []) as Array<{ id: string, workspace_id: string }>,
      (environments ?? []) as Array<{ id: string, project_id: string }>,
    );
    if (!found) {
      skipReason = 'need an active member+ whose workspace has a project with at least one environment (seed state).';
      return;
    }
    anchor = found;

    const { data: createdTest, error: testErr } = await db
      .from('tests')
      .insert({ workspace_id: anchor.workspaceId, title: `${PREFIX} fixture`, created_by: anchor.userId })
      .select('id')
      .single();
    if (testErr) { throw testErr; }
    testId = (createdTest as { id: string }).id;
  });

  afterAll(async () => {
    const db = service();
    const failures: string[] = [];
    const check = (label: string, result: { error: { message: string } | null }) => {
      if (result.error) { failures.push(`${label}: ${result.error.message}`); }
    };
    if (stepIds.length > 0) {
      check('step activity', await db.from('activity_log').delete().in('entity_id', stepIds));
    }
    if (runIds.length > 0) {
      check('run activity', await db.from('activity_log').delete().in('entity_id', runIds));
      check('notifications', await db.from('notifications').delete().in('entity_id', runIds));
      check('runs', await db.from('runs').delete().in('id', runIds));
    }
    if (testId) {
      check('test', await db.from('tests').delete().eq('id', testId));
    }
    if (failures.length > 0) { throw new Error(`fixture cleanup left rows behind: ${failures.join('; ')}`); }
  });

  it('finish: an ATC with a failed step reads failed, a blocked one blocked, the rest skipped', async () => {
    if (!anchor) { return warn(); }
    const db = service();
    const { runId, positions } = await seedPartlyExecutedRun(db);
    expect(await positionStatuses(db, positions)).toEqual(['pending', 'pending', 'pending', 'pending']);

    const { error } = await db.rpc('bunkai_finish_run', {
      p_actor_user_id: anchor.userId,
      p_run_id: runId,
      p_verdict: 'failed',
      p_via: 'cookie',
    });
    expect(error).toBeNull();

    expect(await positionStatuses(db, positions)).toEqual(['failed', 'blocked', 'skipped', 'skipped']);
    expect(await stepStatuses(db, positions.flatMap(p => p.stepIds)))
      .toEqual(['failed', 'skipped', 'blocked', 'skipped', 'passed', 'skipped', 'skipped']);
  });

  it('abort: an ATC with a failed step reads failed, a blocked one blocked, the rest skipped', async () => {
    if (!anchor) { return warn(); }
    const db = service();
    const { runId, positions } = await seedPartlyExecutedRun(db);

    const { error } = await db.rpc('bunkai_abort_run', {
      p_actor_user_id: anchor.userId,
      p_run_id: runId,
      p_reason: 'Environment went down',
      p_via: 'cookie',
    });
    expect(error).toBeNull();

    expect(await positionStatuses(db, positions)).toEqual(['failed', 'blocked', 'skipped', 'skipped']);
  });

  it('a failed step outranks a blocked one in the same ATC', async () => {
    if (!anchor) { return warn(); }
    const db = service();
    const { runId, positions } = await seedRun(db, [3]);
    await mark(db, runId, positions[0].stepIds[0], 'blocked');
    await mark(db, runId, positions[0].stepIds[1], 'failed');

    const { error } = await db.rpc('bunkai_finish_run', {
      p_actor_user_id: anchor.userId,
      p_run_id: runId,
      p_verdict: 'failed',
      p_via: 'cookie',
    });
    expect(error).toBeNull();

    expect(await positionStatuses(db, positions)).toEqual(['failed']);
  });
});
