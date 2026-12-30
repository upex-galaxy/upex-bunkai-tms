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
  console.warn('[duplicate-module-isolation] SKIPPED ENTIRELY: no database environment (needs NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY).');
}
const describeOrSkip = hasDbEnv ? describe : describe.skip;
const PREFIX = `bk3318-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ABSENT_UUID = '00000000-0000-4000-8000-000000000000';
const FAILPOINT = 'module_duplicate.before_event';

setDefaultTimeout(30_000);

function service(): SupabaseClient {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`[duplicate-module-isolation] fixture step failed at "${what}": ${result.error?.message ?? 'no row returned'}`);
  }
  return result.data;
}

interface Fixture {
  workspaceId: string
  projectId: string
  viewerModuleId: string
  foreignModuleId: string
  workspaceIds: string[]
  projectIds: string[]
}

interface Duplicated {
  module: { id: string, name: string, path: string, parent_module_id: string | null, position: number, description: string | null }
  counts: { modules: number, user_stories: number, acceptance_criteria: number, atcs: number, atcs_skipped: number }
}

interface SeededModule { id: string, path: string }

let fixture: Fixture | null = null;
let qa: SupabaseClient;
let counter = 0;

function need(): Fixture {
  if (!fixture) {
    throw new Error('[duplicate-module-isolation] the fixture was not seeded (see the beforeAll failure above); refusing to pass.');
  }
  return fixture;
}

function nextLabel(): string {
  counter += 1;
  return `n${counter}`;
}

async function seedModule(parent?: SeededModule, over: Record<string, unknown> = {}): Promise<SeededModule> {
  const label = nextLabel();
  const row = must(await service().from('modules').insert({
    project_id: need().projectId,
    parent_module_id: parent?.id ?? null,
    path: parent ? `${parent.path}/${label}` : label,
    name: `Module ${label}`,
    ...over,
  }).select('id, path').single(), 'module');
  return row as SeededModule;
}

async function seedStory(moduleId: string, over: Record<string, unknown> = {}): Promise<string> {
  const row = must(await service().from('user_stories').insert({
    module_id: moduleId,
    project_id: need().projectId,
    title: `${PREFIX} ${nextLabel()}`,
    ...over,
  }).select('id').single(), 'story');
  return row.id as string;
}

async function seedCriterion(storyId: string, position: number, over: Record<string, unknown> = {}): Promise<string> {
  const row = must(await service().from('acceptance_criteria').insert({
    user_story_id: storyId,
    title: `ac ${position}`,
    position,
    ...over,
  }).select('id').single(), 'criterion');
  return row.id as string;
}

async function seedAtc(moduleId: string, storyId: string, criteria: string[] = [], over: Record<string, unknown> = {}): Promise<string> {
  const label = nextLabel();
  const row = must(await service().from('atcs').insert({
    project_id: need().projectId,
    module_id: moduleId,
    user_story_id: storyId,
    slug: `${PREFIX}-${label}`,
    title: `${label} atc`,
    layer: 'API',
    ...over,
  }).select('id').single(), 'atc');
  for (const criterion of criteria) {
    must(await service().from('atc_acceptance_criteria').insert({ atc_id: row.id, acceptance_criterion_id: criterion }).select('atc_id').single(), 'binding');
  }
  return row.id as string;
}

async function duplicate(moduleId: string, segment = nextLabel(), client: SupabaseClient = qa) {
  return client.rpc('bunkai_duplicate_module', { p_module_id: moduleId, p_name: `Copy ${segment}`, p_segment: segment });
}

async function duplicated(moduleId: string): Promise<Duplicated> {
  const { data, error } = await duplicate(moduleId);
  expect(error).toBeNull();
  return data as Duplicated;
}

async function atcsIn(moduleId: string) {
  return must(await service()
    .from('atcs')
    .select('id, slug, title, layer, version, status, tags, technique, priority, user_story_id, atc_steps(position, content, input_data, expected), atc_assertions(position, content), atc_acceptance_criteria(acceptance_criterion_id)')
    .eq('module_id', moduleId)
    .order('created_at'), 'atcs read');
}

async function moduleCount(): Promise<number> {
  const { count } = await service().from('modules').select('id', { count: 'exact', head: true }).eq('project_id', need().projectId);
  return count ?? 0;
}

async function duplicateEvents(entityId: string) {
  return must(await service()
    .from('activity_log')
    .select('entity_type, payload')
    .eq('entity_id', entityId)
    .eq('action', 'module.duplicated'), 'activity read');
}

describeOrSkip('BK-3318: duplicate a Module', () => {
  beforeEach(() => {
    expect.hasAssertions();
  });

  beforeAll(async () => {
    if (!qaEmail || !qaPassword) {
      throw new Error('[duplicate-module-isolation] QA_E2E_USER_EMAIL and QA_E2E_USER_PASSWORD are required when a database environment is present.');
    }
    qa = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: signIn, error: signInError } = await qa.auth.signInWithPassword({ email: qaEmail, password: qaPassword });
    if (signInError || !signIn.user) {
      throw new Error(`[duplicate-module-isolation] QA_E2E login failed (${signInError?.message ?? 'no user returned'}).`);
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

    const viewerModule = must(await db.from('modules').insert({ project_id: viewerProject.id, path: 'viewer', name: 'viewer' }).select('id').single(), 'viewer module');
    const foreignModule = must(await db.from('modules').insert({ project_id: foreignProject.id, path: 'foreign', name: 'foreign' }).select('id').single(), 'foreign module');

    fixture = {
      workspaceId: ws.id as string,
      projectId: project.id as string,
      viewerModuleId: viewerModule.id as string,
      foreignModuleId: foreignModule.id as string,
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
      throw new Error(`[duplicate-module-isolation] ${count} fixture workspace(s) survived the teardown.`);
    }
  });

  it('copies the active tree as the last sibling, clean and independent (AC1, AC2)', async () => {
    const parent = await seedModule();
    const source = await seedModule(parent, { description: 'what it covers', position: 4 });
    const last = await seedModule(parent, { position: 9 });
    const sub = await seedModule(source);
    const story = await seedStory(source.id, { external_id: `BK${Date.now() % 100000}-7`, external_url: 'https://example.com/x', status: 'ready_to_test' });
    const criteria = [await seedCriterion(story, 0), await seedCriterion(story, 1)];
    const first = await seedAtc(source.id, story, criteria, { version: 5, status: 'pass', tags: ['smoke'], priority: 'High' });
    await seedAtc(sub.id, story, [criteria[1]]);
    must(await service().from('atc_steps').insert({ atc_id: first, position: 0, content: 'open', input_data: 'in', expected: 'out' }).select('atc_id'), 'step');
    must(await service().from('atc_assertions').insert({ atc_id: first, position: 0, content: 'shown' }).select('atc_id'), 'assertion');
    const before = await atcsIn(source.id);

    const result = await duplicated(source.id);

    expect(result.counts).toEqual({ modules: 2, user_stories: 1, acceptance_criteria: 2, atcs: 2, atcs_skipped: 0 });
    expect(result.module).toMatchObject({ parent_module_id: parent.id, position: 10, description: 'what it covers' });
    expect(result.module.id).not.toBe(last.id);
    const stories = must(await service().from('user_stories').select('id, status, external_id, external_url, project_id').eq('module_id', result.module.id), 'copied stories');
    expect(stories).toEqual([{ id: stories[0].id, status: 'draft', external_id: null, external_url: null, project_id: need().projectId }]);
    const newCriteria = must(await service().from('acceptance_criteria').select('id').eq('user_story_id', stories[0].id).order('position'), 'copied criteria').map(row => row.id as string);
    const [copy] = await atcsIn(result.module.id);
    expect(copy).toMatchObject({ title: before[0].title, layer: 'API', version: 1, status: 'unrun', tags: ['smoke'], priority: 'High', user_story_id: stories[0].id });
    expect(copy.atc_steps).toEqual(before[0].atc_steps);
    expect(copy.atc_assertions).toEqual(before[0].atc_assertions);
    expect(copy.atc_acceptance_criteria.map(row => row.acceptance_criterion_id).sort()).toEqual([...newCriteria].sort());
    expect(copy.slug.startsWith(`${result.module.path.split('/').at(-1)}/atc-`)).toBe(true);

    must(await qa.rpc('bunkai_archive_module_subtree', { p_module_id: result.module.id }), 'archive the copy');
    expect(await atcsIn(source.id)).toEqual(before);
  });

  it('leaves archived rows behind, bindings included (AC3)', async () => {
    const archived = { archived_at: '2026-01-01T00:00:00.000Z' };
    const source = await seedModule();
    await seedModule(source, archived);
    await seedStory(source.id, archived);
    const story = await seedStory(source.id);
    const live = await seedCriterion(story, 0);
    const gone = await seedCriterion(story, 1, archived);
    await seedAtc(source.id, story, [live, gone]);
    await seedAtc(source.id, story, [], archived);

    const result = await duplicated(source.id);

    expect(result.counts).toEqual({ modules: 1, user_stories: 1, acceptance_criteria: 1, atcs: 1, atcs_skipped: 0 });
    expect((await atcsIn(result.module.id))[0].atc_acceptance_criteria).toHaveLength(1);
  });

  it('keeps an anchor above the source and leaves out one that would be invalid (AC4, AC5)', async () => {
    const parent = await seedModule();
    const source = await seedModule(parent);
    const other = await seedModule(parent);
    const [left, right] = [await seedModule(source), await seedModule(source)];
    const above = await seedStory(parent.id);
    const criterion = await seedCriterion(above, 0);
    await seedAtc(source.id, above, [criterion]);
    await seedAtc(source.id, await seedStory(other.id));
    await seedAtc(source.id, await seedStory(source.id, { archived_at: '2026-01-01T00:00:00.000Z' }));
    await seedAtc(left.id, await seedStory(right.id));

    const result = await duplicated(source.id);

    expect(result.counts).toEqual({ modules: 3, user_stories: 1, acceptance_criteria: 0, atcs: 1, atcs_skipped: 3 });
    const [copy] = await atcsIn(result.module.id);
    expect(copy.user_story_id).toBe(above);
    expect(copy.atc_acceptance_criteria).toEqual([{ acceptance_criterion_id: criterion }]);
  });

  it('refuses a taken path or name and says whether the holder is archived (AC7)', async () => {
    const source = await seedModule();
    const archived = await seedModule(undefined, { name: 'Gone', archived_at: '2026-01-01T00:00:00.000Z' });
    const byPath = await duplicate(source.id, archived.path);
    expect(byPath.error?.code).toBe('23505');
    expect(JSON.parse(byPath.error?.details ?? '{}')).toEqual({ module_id: archived.id, module_name: 'Gone', archived: true });

    const byName = await qa.rpc('bunkai_duplicate_module', { p_module_id: source.id, p_name: ' gone ', p_segment: nextLabel() });
    expect(byName.error?.code).toBe('23505');
  });

  it('copies 200 items and refuses 201 without writing (AC8)', async () => {
    const source = await seedModule();
    const row = (n: number) => ({ module_id: source.id, project_id: need().projectId, title: `s${n}` });
    must(await service().from('user_stories').insert(Array.from({ length: 199 }, (_, n) => row(n))).select('id'), 'bulk stories');
    expect((await duplicated(source.id)).counts).toMatchObject({ modules: 1, user_stories: 199 });

    await seedStory(source.id);
    const before = await moduleCount();
    const { error } = await duplicate(source.id);
    expect(error?.code).toBe('45810');
    expect(JSON.parse(error?.details ?? '{}')).toEqual({ limit: 200, items: 201 });
    expect(await moduleCount()).toBe(before);
  });

  it('refuses a viewer, a stranger, anon, a caller with no actor and an archived source (AC9, AC10)', async () => {
    const f = need();
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const archived = await seedModule(undefined, { archived_at: '2026-01-01T00:00:00.000Z' });
    expect((await duplicate(f.viewerModuleId)).error?.code).toBe('42501');
    expect((await duplicate(f.foreignModuleId)).error?.code).toBe('P0002');
    expect((await duplicate(f.viewerModuleId, 'x', anon)).error?.code).toBe('42501');
    expect((await duplicate(f.viewerModuleId, 'x', service())).error?.code).toBe('P0002');
    expect((await duplicate(archived.id)).error?.code).toBe('P0002');
    expect((await duplicate(ABSENT_UUID)).error?.code).toBe('P0002');
  });

  it('leaves no row when it fails before the event (AC11)', async () => {
    const f = need();
    const source = await seedModule();
    await seedAtc(source.id, await seedStory(source.id));
    const before = await moduleCount();
    must(await service().from('bunkai_test_failpoints').insert({ name: FAILPOINT, workspace_id: f.workspaceId }).select('name').single(), 'arm failpoint');
    try {
      expect((await duplicate(source.id)).error?.message).toContain('test_failpoint');
    }
    finally {
      await service().from('bunkai_test_failpoints').delete().eq('name', FAILPOINT).eq('workspace_id', f.workspaceId);
    }
    expect(await moduleCount()).toBe(before);
    expect((await duplicated(source.id)).counts.atcs).toBe(1);
  });

  it('lets one of two concurrent duplicates take a path (AC6, AC11)', async () => {
    const source = await seedModule();
    const segment = nextLabel();
    const results = await Promise.all([duplicate(source.id, segment), duplicate(source.id, segment)]);
    expect(results.map(result => result.error?.code ?? 'ok').sort()).toEqual(['23505', 'ok']);
  });

  it('writes one event that names the copy and its source, and no ATC event (AC14)', async () => {
    const source = await seedModule(undefined, { name: 'Checkout' });
    await seedAtc(source.id, await seedStory(source.id));
    const result = await duplicated(source.id);

    expect(await duplicateEvents(result.module.id)).toEqual([{
      entity_type: 'module',
      payload: { name: result.module.name, source_module_id: source.id, source_name: 'Checkout', ...result.counts },
    }]);
    const [atc] = await atcsIn(result.module.id);
    expect(must(await service().from('activity_log').select('id').eq('entity_id', atc.id), 'atc events')).toEqual([]);

    const feed = must(await qa.rpc('bunkai_list_activity', { p_workspace_id: need().workspaceId, p_person: null, p_limit: 5 }), 'feed') as { items: { action: string, entity_id: string }[] };
    expect(feed.items[0]).toMatchObject({ action: 'module.duplicated', entity_id: result.module.id });
  });
});
