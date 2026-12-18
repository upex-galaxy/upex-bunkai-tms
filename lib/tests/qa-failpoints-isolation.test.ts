import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(url && serviceKey);
const describeOrSkip = hasEnv ? describe : describe.skip;

const BULK = 'test_bulk_edit.before_event';
const TRACE = 'story_traceability.read';
const PREFIX = `qafp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const STRANGER_ID = '00000000-0000-0000-0000-000000000000';

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

async function ok<T>(promise: PromiseLike<{ data: T, error: { message: string } | null }>): Promise<NonNullable<T>> {
  const { data, error } = await promise;
  if (error) { throw new Error(error.message); }
  return data as NonNullable<T>;
}

interface Side { workspaceId: string, storyId: string }
interface Outcome { test_id: string, outcome: string, reason: string | null, tags: string[] | null, version: number | null }

let userId = '';
let sideA: Side | null = null;
let sideB: Side | null = null;
const workspaceIds: string[] = [];

function ready(): { a: Side, b: Side } {
  if (!sideA || !sideB) { throw new Error('the fixture was not seeded; refusing to pass.'); }
  return { a: sideA, b: sideB };
}

async function seedSide(db: ReturnType<typeof service>, tag: string): Promise<Side> {
  const workspace = await ok(db.from('workspaces').insert({ slug: `${PREFIX}-${tag}`, name: `${PREFIX} ${tag}`, owner_user_id: userId }).select('id').single());
  const workspaceId = workspace.id as string;
  workspaceIds.push(workspaceId);
  await ok(db.from('workspace_members').upsert({ workspace_id: workspaceId, user_id: userId, role: 'owner', status: 'active' }).select());
  const project = await ok(db.from('projects').insert({ workspace_id: workspaceId, slug: `${PREFIX}-${tag}-p`, name: `${PREFIX} ${tag} project` }).select('id').single());
  const moduleRow = await ok(db.from('modules').insert({ project_id: project.id, path: `${PREFIX}-${tag}-m`, name: `${PREFIX} ${tag} module` }).select('id').single());
  const story = await ok(db.from('user_stories').insert({ module_id: moduleRow.id, title: `${PREFIX} ${tag} story` }).select('id').single());
  return { workspaceId, storyId: story.id as string };
}

async function seedTest(workspaceId: string, n: number): Promise<string> {
  const row = await ok(service().from('tests').insert({ workspace_id: workspaceId, title: `${PREFIX} t${n}`, created_by: userId, tags: [] }).select('id').single());
  return row.id as string;
}

async function arm(name: string, workspaceId: string) {
  await ok(service().from('bunkai_test_failpoints').insert({ name, workspace_id: workspaceId }).select());
}

async function clear(workspaceId: string) {
  await ok(service().from('bunkai_test_failpoints').delete().eq('workspace_id', workspaceId).select());
}

function bulk(workspaceId: string, testIds: string[], dryRun = false) {
  return service().rpc('bunkai_bulk_edit_test_tags', {
    p_actor_user_id: userId,
    p_workspace_id: workspaceId,
    p_test_ids: testIds,
    p_mode: 'add',
    p_tags: ['smoke'],
    p_dry_run: dryRun,
  });
}

const outcomeOf = (report: { outcomes: Outcome[] }, id: string) => report.outcomes.find(o => o.test_id === id)!;

async function tags(id: string): Promise<string[]> {
  const row = await ok(service().from('tests').select('tags').eq('id', id).single());
  return row.tags as string[];
}

describeOrSkip('QA failpoints: test_bulk_edit.before_event and story_traceability.read', () => {
  beforeAll(async () => {
    const db = service();
    const user = await db.auth.admin.createUser({ email: `qa-${PREFIX}@bunkai-qa.dev`, password: crypto.randomUUID(), email_confirm: true });
    if (user.error) { throw user.error; }
    userId = user.data.user.id;
    sideA = await seedSide(db, 'a');
    sideB = await seedSide(db, 'b');
  }, 60_000);

  afterAll(async () => {
    const db = service();
    const failures: string[] = [];
    if (workspaceIds.length > 0) {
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
    console.log(`[qa-failpoints] cleanup: ${wsLeft ?? 'unknown'} workspaces, ${fpLeft ?? 'unknown'} failpoints left`);
    if ((wsLeft ?? 0) !== 0) { failures.push(`${wsLeft} ${PREFIX} workspaces remain`); }
    if ((fpLeft ?? 0) !== 0) { failures.push(`${fpLeft} failpoints remain`); }
    if (failures.length > 0) {
      throw new Error(`cleanup left rows behind: ${failures.join('; ')}`);
    }
  }, 60_000);

  it('the workspace-wide Test failpoint fails every Test as write_failed and writes nothing', async () => {
    const { a } = ready();
    const t1 = await seedTest(a.workspaceId, 1);
    const t2 = await seedTest(a.workspaceId, 2);
    await arm(BULK, a.workspaceId);
    try {
      const report = await ok(bulk(a.workspaceId, [t1, t2]));
      expect(outcomeOf(report, t1)).toMatchObject({ outcome: 'refused', reason: 'write_failed', tags: [], version: 1 });
      expect(outcomeOf(report, t2)).toMatchObject({ outcome: 'refused', reason: 'write_failed', tags: [], version: 1 });
      expect(await tags(t1)).toEqual([]);
      expect(await tags(t2)).toEqual([]);
    }
    finally {
      await clear(a.workspaceId);
    }
  }, 30_000);

  it('the suffixed failpoint fails only that Test, and the other Test of the call is saved', async () => {
    const { a } = ready();
    const t1 = await seedTest(a.workspaceId, 3);
    const t2 = await seedTest(a.workspaceId, 4);
    await arm(`${BULK}:${t1}`, a.workspaceId);
    try {
      const report = await ok(bulk(a.workspaceId, [t1, t2]));
      expect(outcomeOf(report, t1)).toMatchObject({ outcome: 'refused', reason: 'write_failed', tags: [], version: 1 });
      expect(outcomeOf(report, t2)).toMatchObject({ outcome: 'changed', tags: ['smoke'], version: 2 });
      expect(await tags(t1)).toEqual([]);
      expect(await tags(t2)).toEqual(['smoke']);
    }
    finally {
      await clear(a.workspaceId);
    }
  }, 30_000);

  it('a dry run ignores the Test failpoint, and another workspace is never affected', async () => {
    const { a, b } = ready();
    const t1 = await seedTest(a.workspaceId, 5);
    const other = await seedTest(b.workspaceId, 6);
    await arm(BULK, a.workspaceId);
    try {
      const dry = await ok(bulk(a.workspaceId, [t1], true));
      expect(outcomeOf(dry, t1)).toMatchObject({ outcome: 'changed', tags: ['smoke'] });
      expect(await tags(t1)).toEqual([]);

      const neighbour = await ok(bulk(b.workspaceId, [other]));
      expect(outcomeOf(neighbour, other)).toMatchObject({ outcome: 'changed', tags: ['smoke'] });
    }
    finally {
      await clear(a.workspaceId);
    }
  }, 30_000);

  it('the traceability failpoint raises P0001 for the armed workspace only, and reads again once cleared', async () => {
    const { a, b } = ready();
    const read = (storyId: string, actor = userId) => service().rpc('bunkai_report_story_traceability', { p_actor_user_id: actor, p_user_story_id: storyId });
    await arm(TRACE, a.workspaceId);
    try {
      const armed = await read(a.storyId);
      expect(armed.error?.code).toBe('P0001');
      expect(armed.error?.message).toBe('test_failpoint');

      const neighbour = await read(b.storyId);
      expect(neighbour.error).toBeNull();

      const stranger = await read(a.storyId, STRANGER_ID);
      expect(stranger.error?.code).not.toBe('P0001');
    }
    finally {
      await clear(a.workspaceId);
    }
    expect((await read(a.storyId)).error).toBeNull();
  }, 30_000);
});
