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
  console.warn('[move-user-story-isolation] SKIPPED ENTIRELY: no database environment (needs NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY).');
}
const describeOrSkip = hasDbEnv ? describe : describe.skip;
const PREFIX = `bk3349-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const RACES = 5;

setDefaultTimeout(30_000);

function service(): SupabaseClient {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`[move-user-story-isolation] fixture step failed at "${what}": ${result.error?.message ?? 'no row returned'}`);
  }
  return result.data;
}

interface Seeded { id: string, path: string }
interface Anchor { storyId: string, criterionId: string }

let qa: SupabaseClient;
let qaUserId: string;
const workspaceIds: string[] = [];
const projectIds: string[] = [];
let projectId: string;
let viewer: { storyId: string, moduleId: string };
let foreign: { storyId: string, moduleId: string };
let counter = 0;

function nextLabel(): string {
  counter += 1;
  return `n${counter}`;
}

async function seedProject(role: 'owner' | 'viewer' | null): Promise<string> {
  const db = service();
  const label = `${PREFIX}-${nextLabel()}`;
  const workspace = must(await db.from('workspaces').insert({ slug: label, name: label, owner_user_id: qaUserId }).select('id').single(), 'workspace');
  workspaceIds.push(workspace.id as string);
  if (role !== null) {
    must(await db.from('workspace_members').insert({ workspace_id: workspace.id, user_id: qaUserId, role, status: 'active' }).select('user_id').single(), 'membership');
  }
  const project = must(await db.from('projects').insert({ workspace_id: workspace.id, slug: label, name: label }).select('id').single(), 'project');
  projectIds.push(project.id as string);
  return project.id as string;
}

async function seedModule(parent?: Seeded, project = projectId): Promise<Seeded> {
  const label = nextLabel();
  return must(await service().from('modules').insert({
    project_id: project,
    parent_module_id: parent?.id ?? null,
    path: parent ? `${parent.path}/${label}` : label,
    name: `Module ${label}`,
  }).select('id, path').single(), 'module');
}

async function seedAnchor(moduleId: string, project = projectId): Promise<Anchor> {
  const story = must(await service().from('user_stories').insert({ module_id: moduleId, project_id: project, title: `${PREFIX} ${nextLabel()}` }).select('id').single(), 'story');
  const criterion = must(await service().from('acceptance_criteria').insert({ user_story_id: story.id, title: 'ac', position: 1 }).select('id').single(), 'criterion');
  return { storyId: story.id as string, criterionId: criterion.id as string };
}

async function createAtc(moduleId: string, anchor: Anchor, title = 'Anchored ATC') {
  return qa.rpc('bunkai_create_atc', {
    p_actor_user_id: qaUserId,
    p_module_id: moduleId,
    p_user_story_id: anchor.storyId,
    p_title: title,
    p_layer: 'API',
    p_tags: [],
    p_steps: [],
    p_assertions: [],
    p_ac_ids: [anchor.criterionId],
  });
}

interface MoveResult { changed: boolean, atcs_moved: number, atcs_archived: number }
interface AtcRow { module_id: string, slug: string, version: number, archived_at: string | null, archive_batch_id: string | null }

async function moveStory(storyId: string, moduleId: string, dryRun = false) {
  return qa.rpc('bunkai_move_user_story', { p_story_id: storyId, p_module_id: moduleId, p_dry_run: dryRun });
}

async function newAtc(moduleId: string, anchor: Anchor): Promise<string> {
  return (must(await createAtc(moduleId, anchor), 'atc') as { id: string }).id;
}

async function atcRow(id: string): Promise<AtcRow> {
  return must(await service().from('atcs').select('module_id, slug, version, archived_at, archive_batch_id').eq('id', id).single(), 'atc read');
}

async function storyModule(id: string): Promise<string> {
  return must(await service().from('user_stories').select('module_id').eq('id', id).single(), 'story read').module_id as string;
}

async function eventsOf(entityId: string, action: string) {
  return must(await service().from('activity_log').select('payload').eq('entity_id', entityId).eq('action', action), 'events');
}

async function strandedAtcs(storyId: string): Promise<number> {
  const db = service();
  const home = must(await db.from('modules').select('path').eq('id', await storyModule(storyId)).single(), 'story path').path as string;
  const rows = must(await db.from('atcs').select('modules!inner(path)').eq('user_story_id', storyId), 'atc paths') as unknown as { modules: { path: string } }[];
  return rows.filter(row => row.modules.path !== home && !row.modules.path.startsWith(`${home}/`)).length;
}

async function seedOther(role: 'viewer' | null) {
  const project = await seedProject(role);
  const [from, to] = [await seedModule(undefined, project), await seedModule(undefined, project)];
  return { storyId: (await seedAnchor(from.id, project)).storyId, moduleId: to.id };
}

describeOrSkip('BK-3349: a User Story move takes its ATCs with it', () => {
  beforeEach(() => {
    expect.hasAssertions();
  });

  beforeAll(async () => {
    if (!qaEmail || !qaPassword) {
      throw new Error('[move-user-story-isolation] QA_E2E_USER_EMAIL and QA_E2E_USER_PASSWORD are required when a database environment is present.');
    }
    qa = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await qa.auth.signInWithPassword({ email: qaEmail, password: qaPassword });
    if (error || !data.user) {
      throw new Error(`[move-user-story-isolation] QA_E2E login failed (${error?.message ?? 'no user returned'}).`);
    }
    qaUserId = data.user.id;
    projectId = await seedProject('owner');
    viewer = await seedOther('viewer');
    foreign = await seedOther(null);
  });

  afterAll(async () => {
    if (workspaceIds.length === 0) { return; }
    const db = service();
    await db.from('atcs').delete().in('project_id', projectIds);
    await db.from('projects').delete().in('id', projectIds);
    await db.from('workspace_members').delete().in('workspace_id', workspaceIds);
    await db.from('workspaces').delete().in('id', workspaceIds);
    await qa?.auth.signOut();
    const { count } = await db.from('workspaces').select('id', { count: 'exact', head: true }).like('slug', `${PREFIX}%`);
    if (count !== 0) {
      throw new Error(`[move-user-story-isolation] ${count} fixture workspace(s) survived the teardown.`);
    }
  });

  it('moves the ATCs outside the destination branch, keeps the others and logs it', async () => {
    const [shop, billing] = [await seedModule(), await seedModule()];
    const payments = await seedModule(shop);
    const cards = await seedModule(payments);
    const anchor = await seedAnchor(shop.id);
    const [outside, inside, archived] = [await newAtc(shop.id, anchor), await newAtc(cards.id, anchor), await newAtc(shop.id, anchor)];
    must(await service().rpc('bunkai_archive_atc', { p_actor_user_id: qaUserId, p_atc_id: archived }), 'archive');
    const before = { outside: await atcRow(outside), inside: await atcRow(inside), archived: await atcRow(archived) };

    const preview = must(await moveStory(anchor.storyId, payments.id, true), 'preview') as MoveResult;
    expect(preview).toMatchObject({ changed: true, atcs_moved: 2, atcs_archived: 1 });
    expect(await storyModule(anchor.storyId)).toBe(shop.id);

    expect(must(await moveStory(anchor.storyId, payments.id), 'move')).toMatchObject({ changed: true, atcs_moved: 2, atcs_archived: 1 });
    const slug = payments.path.split('/').at(-1);
    expect(await atcRow(outside)).toMatchObject({ module_id: payments.id, slug: `${slug}/${before.outside.slug.split('/').at(-1)}`, version: before.outside.version + 1 });
    expect(await atcRow(inside)).toEqual(before.inside);
    expect(await atcRow(archived)).toMatchObject({ module_id: payments.id, version: before.archived.version, archived_at: before.archived.archived_at, archive_batch_id: null });
    expect(await eventsOf(anchor.storyId, 'user_story.moved')).toMatchObject([{ payload: { old_module_id: shop.id, new_module_id: payments.id, atcs_moved: 2, atcs_archived: 1 } }]);
    expect(await eventsOf(outside, 'atc.updated')).toHaveLength(1);
    expect(await eventsOf(archived, 'atc.updated')).toHaveLength(0);

    expect(must(await moveStory(anchor.storyId, billing.id), 'move out')).toMatchObject({ atcs_moved: 3 });
    expect((await atcRow(inside)).module_id).toBe(billing.id);
  });

  it('changes nothing for the current Module and moves no ATC up the tree', async () => {
    const shop = await seedModule();
    const child = await seedModule(shop);
    const anchor = await seedAnchor(child.id);
    const atc = await newAtc(child.id, anchor);
    const before = await atcRow(atc);

    expect(must(await moveStory(anchor.storyId, child.id), 'same')).toMatchObject({ changed: false, atcs_moved: 0 });
    expect(await eventsOf(anchor.storyId, 'user_story.moved')).toHaveLength(0);
    expect(must(await moveStory(anchor.storyId, shop.id), 'up')).toMatchObject({ changed: true, atcs_moved: 0 });
    expect(await atcRow(atc)).toEqual(before);
  });

  it('refuses a taken identifier and a destination that cannot be used, and writes nothing', async () => {
    const [from, to, gone] = [await seedModule(), await seedModule(), await seedModule()];
    const anchor = await seedAnchor(from.id);
    const atc = await newAtc(from.id, anchor);
    const slug = `${to.path}/${(await atcRow(atc)).slug.split('/').at(-1)}`;
    must(await service().from('atcs').insert({ project_id: projectId, module_id: to.id, user_story_id: (await seedAnchor(to.id)).storyId, slug, title: 'Holder', layer: 'API' }).select('id').single(), 'holder');
    must(await qa.rpc('bunkai_archive_module_subtree', { p_module_id: gone.id }), 'archive module');

    const clash = (await moveStory(anchor.storyId, to.id)).error;
    expect(clash).toMatchObject({ code: '45822' });
    expect(JSON.parse(clash!.details)).toMatchObject({ atc_id: atc, identifier: slug, holder_atc_title: 'Holder' });
    expect((await moveStory(anchor.storyId, gone.id)).error?.code).toBe('45820');
    expect((await moveStory(anchor.storyId, foreign.moduleId)).error?.code).toBe('45821');
    expect(await storyModule(anchor.storyId)).toBe(from.id);
    expect((await atcRow(atc)).module_id).toBe(from.id);
  });

  it('refuses a direct write of the story Module by a signed-in client', async () => {
    const [from, to] = [await seedModule(), await seedModule()];
    const anchor = await seedAnchor(from.id);
    const { error } = await qa.from('user_stories').update({ module_id: to.id }).eq('id', anchor.storyId);
    expect(error).toMatchObject({ code: '42501', message: 'user_story_module_read_only' });
    expect(await storyModule(anchor.storyId)).toBe(from.id);
  });

  it('refuses a viewer and hides the story from an outsider', async () => {
    expect((await moveStory(viewer.storyId, viewer.moduleId)).error?.code).toBe('42501');
    expect((await moveStory(foreign.storyId, foreign.moduleId)).error?.code).toBe('P0002');
  });

  it('never strands an ATC created while the story moves', async () => {
    for (let round = 0; round < RACES; round += 1) {
      const [from, to] = [await seedModule(), await seedModule()];
      const anchor = await seedAnchor(from.id);

      const [created, moved] = await Promise.all([createAtc(from.id, anchor), moveStory(anchor.storyId, to.id)]);

      expect(moved.error).toBeNull();
      expect(created.error?.message ?? 'module_outside_project_subtree').toBe('module_outside_project_subtree');
      expect(await strandedAtcs(anchor.storyId)).toBe(0);
    }
  });
});
