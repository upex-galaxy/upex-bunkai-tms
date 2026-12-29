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
  console.warn('[story-restore-isolation] SKIPPED ENTIRELY: no database environment (needs NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY).');
}
const describeOrSkip = hasDbEnv ? describe : describe.skip;
const PREFIX = `bk3317-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ABSENT_UUID = '00000000-0000-4000-8000-000000000000';
const FAILPOINT = 'user_story_restore.before_event';

setDefaultTimeout(30_000);

function service(): SupabaseClient {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`[story-restore-isolation] fixture step failed at "${what}": ${result.error?.message ?? 'no row returned'}`);
  }
  return result.data;
}

interface Fixture {
  workspaceId: string
  qaUserId: string
  projectId: string
  viewerStoryId: string
  viewerActiveStoryId: string
  foreignStoryId: string
  workspaceIds: string[]
  projectIds: string[]
}

interface Restored {
  id: string
  title: string
  changed: boolean
  user_stories: number
  acceptance_criteria: number
  atcs: number
}

let fixture: Fixture | null = null;
let qa: SupabaseClient;
let counter = 0;

function need(): Fixture {
  if (!fixture) {
    throw new Error('[story-restore-isolation] the fixture was not seeded (see the beforeAll failure above); refusing to pass.');
  }
  return fixture;
}

function nextLabel(): string {
  counter += 1;
  return `n${counter}`;
}

async function seedModule(parentId?: string): Promise<string> {
  const label = nextLabel();
  const row = must(await service().from('modules').insert({
    project_id: need().projectId,
    parent_module_id: parentId ?? null,
    path: label,
    name: `Module ${label}`,
  }).select('id').single(), 'module');
  return row.id as string;
}

async function seedStory(moduleId: string, over: { external_id?: string, status?: string } = {}): Promise<string> {
  const row = must(await service().from('user_stories').insert({
    module_id: moduleId,
    project_id: need().projectId,
    title: `${PREFIX} ${nextLabel()}`,
    ...over,
  }).select('id').single(), 'story');
  return row.id as string;
}

async function seedCriterion(storyId: string, position: number): Promise<string> {
  const row = must(await service().from('acceptance_criteria').insert({
    user_story_id: storyId,
    title: `${PREFIX} ${nextLabel()} ac`,
    position,
  }).select('id').single(), 'criterion');
  return row.id as string;
}

async function seedAtc(moduleId: string, storyId: string): Promise<string> {
  const label = nextLabel();
  const row = must(await service().from('atcs').insert({
    project_id: need().projectId,
    module_id: moduleId,
    user_story_id: storyId,
    slug: `${PREFIX}-${label}`,
    title: `${PREFIX} ${label} atc`,
    layer: 'UI',
  }).select('id').single(), 'atc');
  return row.id as string;
}

async function archiveStory(storyId: string) {
  must(await qa.rpc('bunkai_archive_user_story', { p_story_id: storyId }), 'archive story');
}

async function archiveModule(moduleId: string) {
  must(await qa.rpc('bunkai_archive_module_subtree', { p_module_id: moduleId }), 'archive module');
}

async function restoreModule(moduleId: string) {
  must(await qa.rpc('bunkai_restore_module_subtree', { p_module_id: moduleId }), 'restore module');
}

async function archiveAtcOnItsOwn(atcId: string) {
  must(await service().rpc('bunkai_archive_atc', { p_actor_user_id: need().qaUserId, p_atc_id: atcId }), 'archive atc');
}

async function restoreAtcOnItsOwn(atcId: string) {
  must(await service().rpc('bunkai_restore_atc', { p_actor_user_id: need().qaUserId, p_atc_id: atcId }), 'restore atc');
}

async function restoreStory(storyId: string, client: SupabaseClient = qa) {
  return client.rpc('bunkai_restore_user_story', { p_story_id: storyId });
}

async function restored(storyId: string): Promise<Restored> {
  const { data, error } = await restoreStory(storyId);
  expect(error).toBeNull();
  return data as Restored;
}

async function rowOf(table: 'user_stories' | 'acceptance_criteria' | 'atcs', id: string) {
  return must(await service().from(table).select('archived_at, archive_batch_id').eq('id', id).single(), `${table} read`);
}

async function isLive(table: 'user_stories' | 'acceptance_criteria' | 'atcs', id: string): Promise<boolean> {
  return (await rowOf(table, id)).archived_at === null;
}

async function restoreEvents(storyId: string) {
  return must(await service()
    .from('activity_log')
    .select('actor_user_id, payload')
    .eq('entity_id', storyId)
    .eq('action', 'user_story.restored'), 'activity read');
}

describeOrSkip('BK-3317: restore an archived User Story', () => {
  beforeEach(() => {
    expect.hasAssertions();
  });

  beforeAll(async () => {
    if (!qaEmail || !qaPassword) {
      throw new Error('[story-restore-isolation] QA_E2E_USER_EMAIL and QA_E2E_USER_PASSWORD are required when a database environment is present.');
    }
    qa = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: signIn, error: signInError } = await qa.auth.signInWithPassword({ email: qaEmail, password: qaPassword });
    if (signInError || !signIn.user) {
      throw new Error(`[story-restore-isolation] QA_E2E login failed (${signInError?.message ?? 'no user returned'}).`);
    }
    const qaUserId = signIn.user.id;
    const db = service();

    const ws = must(await db.from('workspaces').insert({ slug: `${PREFIX}-own`, name: `${PREFIX} own`, owner_user_id: qaUserId }).select('id').single(), 'workspace');
    must(await db.from('workspace_members').insert({ workspace_id: ws.id, user_id: qaUserId, role: 'owner', status: 'active' }).select('user_id').single(), 'membership');
    const viewerWs = must(await db.from('workspaces').insert({ slug: `${PREFIX}-viewer`, name: `${PREFIX} viewer`, owner_user_id: qaUserId }).select('id').single(), 'viewer workspace');
    must(await db.from('workspace_members').insert({ workspace_id: viewerWs.id, user_id: qaUserId, role: 'viewer', status: 'active' }).select('user_id').single(), 'viewer membership');
    const foreignWs = must(await db.from('workspaces').insert({ slug: `${PREFIX}-foreign`, name: `${PREFIX} foreign`, owner_user_id: qaUserId }).select('id').single(), 'foreign workspace');

    const project = must(await db.from('projects').insert({ workspace_id: ws.id, slug: `${PREFIX}-p`, name: `${PREFIX} project` }).select('id').single(), 'project');
    const viewerProject = must(await db.from('projects').insert({ workspace_id: viewerWs.id, slug: `${PREFIX}-v`, name: `${PREFIX} viewer project` }).select('id').single(), 'viewer project');
    const foreignProject = must(await db.from('projects').insert({ workspace_id: foreignWs.id, slug: `${PREFIX}-f`, name: `${PREFIX} foreign project` }).select('id').single(), 'foreign project');

    const archivedAt = new Date().toISOString();
    const viewerModule = must(await db.from('modules').insert({ project_id: viewerProject.id, path: 'viewer', name: 'viewer' }).select('id').single(), 'viewer module');
    const foreignModule = must(await db.from('modules').insert({ project_id: foreignProject.id, path: 'foreign', name: 'foreign' }).select('id').single(), 'foreign module');
    const viewerStory = must(await db.from('user_stories').insert({ module_id: viewerModule.id, project_id: viewerProject.id, title: `${PREFIX} viewer`, archived_at: archivedAt }).select('id').single(), 'viewer story');
    const viewerActiveStory = must(await db.from('user_stories').insert({ module_id: viewerModule.id, project_id: viewerProject.id, title: `${PREFIX} viewer active` }).select('id').single(), 'viewer active story');
    const foreignStory = must(await db.from('user_stories').insert({ module_id: foreignModule.id, project_id: foreignProject.id, title: `${PREFIX} foreign`, archived_at: archivedAt }).select('id').single(), 'foreign story');

    fixture = {
      workspaceId: ws.id as string,
      qaUserId,
      projectId: project.id as string,
      viewerStoryId: viewerStory.id as string,
      viewerActiveStoryId: viewerActiveStory.id as string,
      foreignStoryId: foreignStory.id as string,
      workspaceIds: [ws.id as string, viewerWs.id as string, foreignWs.id as string],
      projectIds: [project.id as string, viewerProject.id as string, foreignProject.id as string],
    };
  });

  afterAll(async () => {
    const f = fixture;
    if (!f) { return; }
    const db = service();
    await db.from('bunkai_test_failpoints').delete().eq('name', FAILPOINT).eq('workspace_id', f.workspaceId);
    await db.from('atcs').delete().in('project_id', f.projectIds);
    await db.from('projects').delete().in('id', f.projectIds);
    await db.from('workspace_members').delete().in('workspace_id', f.workspaceIds);
    await db.from('workspaces').delete().in('id', f.workspaceIds);
    await qa?.auth.signOut();
    const { count } = await db.from('workspaces').select('id', { count: 'exact', head: true }).like('slug', `${PREFIX}%`);
    if (count !== 0) {
      throw new Error(`[story-restore-isolation] ${count} fixture workspace(s) survived the teardown.`);
    }
  });

  it('stamps one batch per removal on the story, its live criteria and its live ATCs', async () => {
    const home = await seedModule();
    const story = await seedStory(home);
    const ac = await seedCriterion(story, 1);
    const atc = await seedAtc(home, story);

    await archiveStory(story);

    const batch = (await rowOf('user_stories', story)).archive_batch_id;
    expect(batch).not.toBeNull();
    expect((await rowOf('acceptance_criteria', ac)).archive_batch_id).toBe(batch);
    expect((await rowOf('atcs', atc)).archive_batch_id).toBe(batch);
  });

  it('brings back exactly what the removal took, keeping status and positions (AC1)', async () => {
    const home = await seedModule();
    const story = await seedStory(home, { status: 'ready_to_test' });
    const first = await seedCriterion(story, 1);
    const second = await seedCriterion(story, 2);
    const ownCriterion = await seedCriterion(story, 3);
    const a1 = await seedAtc(home, story);
    const a2 = await seedAtc(home, story);
    const ownAtc = await seedAtc(home, story);
    must(await service().from('acceptance_criteria').update({ archived_at: '2026-01-01T00:00:00.000Z' }).eq('id', ownCriterion).select('id'), 'archive criterion');
    await archiveAtcOnItsOwn(ownAtc);
    await archiveStory(story);

    const result = await restored(story);

    expect(result).toEqual({ id: story, title: result.title, changed: true, user_stories: 1, acceptance_criteria: 2, atcs: 2 });
    const after = must(await service().from('user_stories').select('status, archived_at, archive_batch_id').eq('id', story).single(), 'story after');
    expect(after).toEqual({ status: 'ready_to_test', archived_at: null, archive_batch_id: null });
    const criteria = must(await service().from('acceptance_criteria').select('id, position').eq('user_story_id', story).is('archived_at', null).order('position'), 'criteria after');
    expect(criteria).toEqual([{ id: first, position: 1 }, { id: second, position: 2 }]);
    expect([await isLive('atcs', a1), await isLive('atcs', a2)]).toEqual([true, true]);
    expect([await isLive('acceptance_criteria', ownCriterion), await isLive('atcs', ownAtc)]).toEqual([false, false]);
  });

  it('restores a story archived before batch ids by its instant (AC2)', async () => {
    const home = await seedModule();
    const story = await seedStory(home);
    const criteria = [await seedCriterion(story, 1), await seedCriterion(story, 2)];
    const atcs = [await seedAtc(home, story), await seedAtc(home, story)];
    const earlier = await seedAtc(home, story);
    await archiveAtcOnItsOwn(earlier);
    const db = service();
    const set = { archived_at: '2026-01-02T03:04:05.000Z' };
    must(await db.from('user_stories').update(set).eq('id', story).select('id'), 'legacy story');
    must(await db.from('acceptance_criteria').update(set).in('id', criteria).select('id'), 'legacy criteria');
    must(await db.from('atcs').update(set).in('id', atcs).select('id'), 'legacy atcs');

    expect(await restored(story)).toMatchObject({ changed: true, acceptance_criteria: 2, atcs: 2 });
    expect(await isLive('atcs', earlier)).toBe(false);
  });

  it('brings back an ATC restored on its own while the story was archived (AC3)', async () => {
    const home = await seedModule();
    const story = await seedStory(home);
    const atc = await seedAtc(home, story);
    await archiveAtcOnItsOwn(atc);
    await archiveStory(story);
    await restoreAtcOnItsOwn(atc);
    expect(await isLive('atcs', atc)).toBe(false);

    expect((await restored(story)).atcs).toBe(1);
    expect(await isLive('atcs', atc)).toBe(true);
  });

  it('passes an ATC to its archived sub-module, whose restore brings it back (AC4)', async () => {
    const home = await seedModule();
    const sub = await seedModule(home);
    const story = await seedStory(home);
    const a1 = await seedAtc(home, story);
    const a2 = await seedAtc(sub, story);
    await archiveStory(story);
    await archiveModule(sub);

    expect((await restored(story)).atcs).toBe(1);
    expect([await isLive('atcs', a1), await isLive('atcs', a2)]).toEqual([true, false]);

    await restoreModule(sub);
    expect(await isLive('atcs', a2)).toBe(true);
  });

  it('refuses under an archived ancestor, naming the nearest, and writes nothing (AC5)', async () => {
    const top = await seedModule();
    const middle = await seedModule(top);
    const home = await seedModule(middle);
    const story = await seedStory(home);
    await archiveStory(story);
    await archiveModule(top);
    const before = await rowOf('user_stories', story);
    const homeName = must(await service().from('modules').select('name').eq('id', home).single(), 'module name').name as string;

    const { error } = await restoreStory(story);

    expect(error?.code).toBe('45004');
    expect(JSON.parse(error?.details ?? '{}')).toEqual({ ancestor_id: home, ancestor_name: homeName });
    expect(await rowOf('user_stories', story)).toEqual(before);
    expect(await restoreEvents(story)).toEqual([]);
  });

  it('refuses a key taken in another letter case, then restores once the other story is removed (AC6)', async () => {
    const key = `BK${Date.now() % 100000}${counter}-1`;
    const home = await seedModule();
    const story = await seedStory(home, { external_id: key });
    await archiveStory(story);
    const taker = await seedStory(home, { external_id: key.toLowerCase() });

    const { error } = await restoreStory(story);

    expect(error?.code).toBe('45006');
    expect(JSON.parse(error?.details ?? '{}')).toEqual({ external_id: key });
    expect([await isLive('user_stories', story), await isLive('user_stories', taker)]).toEqual([false, true]);

    await archiveStory(taker);
    expect((await restored(story)).changed).toBe(true);
  });

  it('answers an active story with no write, and serializes two restores into one event (AC7)', async () => {
    const story = await seedStory(await seedModule());
    expect(await restored(story)).toMatchObject({ changed: false, user_stories: 0, acceptance_criteria: 0, atcs: 0 });
    expect(await restoreEvents(story)).toEqual([]);

    await archiveStory(story);
    const results = await Promise.all([restored(story), restored(story)]);
    expect(results.map(result => result.changed).sort()).toEqual([false, true]);
    expect(await restoreEvents(story)).toHaveLength(1);
  });

  it('refuses a viewer, even on an active story, a stranger, anon and a caller with no actor (AC8)', async () => {
    const f = need();
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await restoreStory(f.viewerStoryId)).error?.code).toBe('42501');
    expect((await restoreStory(f.viewerActiveStoryId)).error?.code).toBe('42501');
    expect((await restoreStory(f.foreignStoryId)).error?.code).toBe('42501');
    expect((await restoreStory(f.viewerStoryId, anon)).error?.code).toBe('42501');
    expect((await restoreStory(f.viewerStoryId, service())).error?.code).toBe('42501');
    expect((await restoreStory(ABSENT_UUID)).error?.code).toBe('P0002');
    expect([await isLive('user_stories', f.viewerStoryId), await isLive('user_stories', f.foreignStoryId)]).toEqual([false, false]);
  });

  it('leaves everything archived when it fails before its event, and a retry works', async () => {
    const f = need();
    const home = await seedModule();
    const story = await seedStory(home);
    const atc = await seedAtc(home, story);
    await archiveStory(story);

    must(await service().from('bunkai_test_failpoints').insert({ name: FAILPOINT, workspace_id: f.workspaceId }).select('name'), 'arm failpoint');
    try {
      expect((await restoreStory(story)).error?.message).toBe('test_failpoint');
    }
    finally {
      await service().from('bunkai_test_failpoints').delete().eq('name', FAILPOINT).eq('workspace_id', f.workspaceId);
    }

    expect([await isLive('user_stories', story), await isLive('atcs', atc)]).toEqual([false, false]);
    expect(await restoreEvents(story)).toEqual([]);
    expect((await restored(story)).atcs).toBe(1);
  });

  it('writes one entry with the actor and the counts, and the feed adds the title (AC12)', async () => {
    const f = need();
    const home = await seedModule();
    const story = await seedStory(home);
    await seedCriterion(story, 1);
    await archiveStory(story);
    const { title } = await restored(story);

    expect(await restoreEvents(story)).toEqual([{ actor_user_id: f.qaUserId, payload: { user_stories: 1, acceptance_criteria: 1, atcs: 0 } }]);
    const feed = must(await qa.rpc('bunkai_list_activity', { p_workspace_id: f.workspaceId, p_limit: 50 }), 'activity feed') as {
      items: { entity_id: string, action: string, payload: Record<string, unknown> }[]
    };
    expect(feed.items.filter(item => item.entity_id === story).map(item => [item.action, item.payload]))
      .toEqual([['user_story.restored', { title, acceptance_criteria: 1, atcs: 0 }]]);
  });
});
