import type { DuplicatedTestPlan } from '@lib/test-plans/duplicate';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const qaEmail = process.env.QA_E2E_USER_EMAIL;
const qaPassword = process.env.QA_E2E_USER_PASSWORD;

const hasDbEnv = Boolean(url && anonKey && serviceKey);
if (!hasDbEnv) {
  console.warn('[duplicate-test-plan-isolation] SKIPPED ENTIRELY: no database environment (needs NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY).');
}
const describeOrSkip = hasDbEnv ? describe : describe.skip;
const PREFIX = `bk3350-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

setDefaultTimeout(30_000);

function service(): SupabaseClient {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`[duplicate-test-plan-isolation] fixture step failed at "${what}": ${result.error?.message ?? 'no row returned'}`);
  }
  return result.data;
}

interface Home { workspaceId: string, projectId: string }
interface Member { test_id: string, added_by: string | null, created_at: string }

let qa: SupabaseClient;
let qaUserId: string;
let home: Home;
const workspaceIds: string[] = [];
let counter = 0;

function nextLabel(): string {
  counter += 1;
  return `${PREFIX}-${counter}`;
}

async function seedHome(role: 'member' | 'viewer' | null): Promise<Home> {
  const db = service();
  const label = nextLabel();
  const workspace = must(await db.from('workspaces').insert({ slug: label, name: label, owner_user_id: qaUserId }).select('id').single(), 'workspace');
  workspaceIds.push(workspace.id as string);
  if (role !== null) {
    must(await db.from('workspace_members').insert({ workspace_id: workspace.id, user_id: qaUserId, role, status: 'active' }).select('user_id').single(), 'membership');
  }
  const project = must(await db.from('projects').insert({ workspace_id: workspace.id, slug: label, name: label }).select('id').single(), 'project');
  return { workspaceId: workspace.id as string, projectId: project.id as string };
}

async function seedPlan(at: Home, tests: { archived: boolean }[], over: Record<string, unknown> = {}): Promise<{ id: string, testIds: string[] }> {
  const db = service();
  const plan = must(await db.from('test_plans').insert({
    workspace_id: at.workspaceId,
    project_id: at.projectId,
    name: nextLabel(),
    goal: 'R1',
    description: 'Regression of R1',
    ...over,
  }).select('id').single(), 'plan');
  const testIds: string[] = [];
  for (const test of tests) {
    const row = must(await db.from('tests').insert({
      workspace_id: at.workspaceId,
      title: nextLabel(),
      created_by: qaUserId,
      archived_at: test.archived ? new Date().toISOString() : null,
    }).select('id').single(), 'test');
    testIds.push(row.id as string);
  }
  if (testIds.length > 0) {
    must(await db.from('test_plan_tests').insert(testIds.map(id => ({ test_plan_id: plan.id, test_id: id }))).select('id'), 'members');
  }
  return { id: plan.id as string, testIds };
}

async function duplicate(planId: string, name: string, over: Record<string, unknown> = {}) {
  return qa.rpc('bunkai_duplicate_test_plan', { p_test_plan_id: planId, p_name: name, ...over });
}

async function planRow(id: string) {
  return must(await service().from('test_plans').select('*').eq('id', id).single(), 'plan read');
}

async function members(planId: string): Promise<Member[]> {
  return must(await service().from('test_plan_tests').select('test_id, added_by, created_at').eq('test_plan_id', planId).order('created_at').order('id'), 'members read');
}

async function planCount(projectId: string): Promise<number> {
  const { count } = await service().from('test_plans').select('id', { count: 'exact', head: true }).eq('project_id', projectId);
  return count ?? 0;
}

describeOrSkip('BK-3350: duplicating a Test Plan against a real database', () => {
  beforeEach(() => {
    expect.hasAssertions();
  });

  beforeAll(async () => {
    if (!qaEmail || !qaPassword) {
      throw new Error('[duplicate-test-plan-isolation] QA_E2E_USER_EMAIL and QA_E2E_USER_PASSWORD are required when a database environment is present.');
    }
    qa = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await qa.auth.signInWithPassword({ email: qaEmail, password: qaPassword });
    if (error || !data.user) {
      throw new Error(`[duplicate-test-plan-isolation] QA_E2E login failed (${error?.message ?? 'no user returned'}).`);
    }
    qaUserId = data.user.id;
    home = await seedHome('member');
  });

  afterAll(async () => {
    if (workspaceIds.length === 0) { return; }
    const db = service();
    await db.from('tests').delete().in('workspace_id', workspaceIds);
    await db.from('projects').delete().in('workspace_id', workspaceIds);
    await db.from('workspace_members').delete().in('workspace_id', workspaceIds);
    await db.from('workspaces').delete().in('id', workspaceIds);
    await qa?.auth.signOut();
    const { count } = await db.from('workspaces').select('id', { count: 'exact', head: true }).like('slug', `${PREFIX}%`);
    if (count !== 0) {
      throw new Error(`[duplicate-test-plan-isolation] ${count} fixture workspace(s) survived the teardown.`);
    }
  });

  it('copies a closed plan of somebody else into an open one and leaves the source alone', async () => {
    const source = await seedPlan(home, [{ archived: false }, { archived: true }, { archived: false }, { archived: false }], {
      status: 'closed',
      verdict: 'passed',
      summary: 'done',
      closed_at: new Date().toISOString(),
      progress_snapshot: { member_count: 4 },
    });
    const before = { plan: await planRow(source.id), members: await members(source.id) };
    const archivedId = source.testIds[1];

    const name = nextLabel();
    const result = must(await duplicate(source.id, `  ${name} `), 'duplicate') as unknown as DuplicatedTestPlan;
    expect(result).toMatchObject({ test_plan: { name }, copied_count: 3, left_out_count: 1 });

    expect(await planRow(result.test_plan.id)).toMatchObject({
      project_id: home.projectId,
      name,
      goal: 'R1',
      description: 'Regression of R1',
      status: 'open',
      created_by: qaUserId,
      verdict: null,
      summary: null,
      closed_by: null,
      closed_at: null,
      progress_snapshot: null,
    });
    const copied = await members(result.test_plan.id);
    expect(copied.map(row => row.test_id)).toEqual(before.members.map(row => row.test_id).filter(id => id !== archivedId));
    expect(copied.every(row => row.added_by === qaUserId)).toBe(true);
    expect(new Set(copied.map(row => row.created_at)).size).toBe(3);

    expect({ plan: await planRow(source.id), members: await members(source.id) }).toEqual(before);
    const events = must(await service().from('activity_log').select('action, payload').eq('entity_id', result.test_plan.id), 'events');
    expect(events).toMatchObject([{ action: 'test_plan.created', payload: { source_test_plan_id: source.id, copied_count: 3, left_out_count: 1 } }]);
  });

  it('creates an empty open plan when the source has no active Tests', async () => {
    const empty = await seedPlan(home, []);
    const archived = await seedPlan(home, [{ archived: true }, { archived: true }]);
    expect(must(await duplicate(empty.id, nextLabel()), 'empty')).toMatchObject({ test_plan: { status: 'open' }, copied_count: 0, left_out_count: 0 });
    expect(must(await duplicate(archived.id, nextLabel()), 'archived')).toMatchObject({ test_plan: { status: 'open' }, copied_count: 0, left_out_count: 2 });
  });

  it('keeps a goal left out and clears an empty one', async () => {
    const source = await seedPlan(home, []);
    expect(must(await duplicate(source.id, nextLabel(), { p_goal: '' }), 'cleared')).toMatchObject({ test_plan: { goal: '', description: 'Regression of R1' } });
  });

  it('refuses a taken name and every field over its limit, and creates nothing', async () => {
    const source = await seedPlan(home, [{ archived: false }]);
    const taken = (await planRow(source.id)).name as string;
    const before = await planCount(home.projectId);
    const cases: [string, Record<string, unknown>, string][] = [
      [`  ${taken.toUpperCase()}  `, {}, '23505'],
      [' ', {}, '45600'],
      ['x'.repeat(101), {}, '45600'],
      [nextLabel(), { p_description: 'd'.repeat(501) }, '45601'],
      [nextLabel(), { p_goal: 'g'.repeat(101) }, '45602'],
    ];
    for (const [name, over, code] of cases) {
      expect((await duplicate(source.id, name, over)).error?.code).toBe(code);
    }
    expect(await planCount(home.projectId)).toBe(before);
  });

  it('refuses a viewer and hides the plan from an outsider', async () => {
    const [viewed, foreign] = [await seedHome('viewer'), await seedHome(null)];
    const [viewedPlan, foreignPlan] = [await seedPlan(viewed, []), await seedPlan(foreign, [])];
    expect((await duplicate(viewedPlan.id, 'Copy')).error?.code).toBe('42501');
    const hidden = (await duplicate(foreignPlan.id, 'Copy')).error;
    const missing = (await duplicate(crypto.randomUUID(), 'Copy')).error;
    expect(hidden).toMatchObject({ code: 'P0002' });
    expect(hidden).toEqual(missing);
    expect([await planCount(viewed.projectId), await planCount(foreign.projectId)]).toEqual([1, 1]);
  });
});
