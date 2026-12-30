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
  console.warn('[move-module-isolation] SKIPPED ENTIRELY: no database environment (needs NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY).');
}
const describeOrSkip = hasDbEnv ? describe : describe.skip;
const PREFIX = `bk3618-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const RACES = 5;

setDefaultTimeout(30_000);

function service(): SupabaseClient {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`[move-module-isolation] fixture step failed at "${what}": ${result.error?.message ?? 'no row returned'}`);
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
let viewerModuleId: string;
let foreignModuleId: string;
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

async function seedAnchor(moduleId: string): Promise<Anchor> {
  const story = must(await service().from('user_stories').insert({ module_id: moduleId, project_id: projectId, title: `${PREFIX} ${nextLabel()}` }).select('id').single(), 'story');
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

async function move(moduleId: string, parentId: string | null) {
  return qa.rpc('bunkai_move_module', { p_module_id: moduleId, ...(parentId === null ? {} : { p_new_parent_id: parentId }) });
}

async function pathOf(moduleId: string): Promise<string> {
  return must(await service().from('modules').select('path').eq('id', moduleId).single(), 'path read').path as string;
}

describeOrSkip('BK-3618: a Module move keeps every ATC under its User Story', () => {
  beforeEach(() => {
    expect.hasAssertions();
  });

  beforeAll(async () => {
    if (!qaEmail || !qaPassword) {
      throw new Error('[move-module-isolation] QA_E2E_USER_EMAIL and QA_E2E_USER_PASSWORD are required when a database environment is present.');
    }
    qa = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await qa.auth.signInWithPassword({ email: qaEmail, password: qaPassword });
    if (error || !data.user) {
      throw new Error(`[move-module-isolation] QA_E2E login failed (${error?.message ?? 'no user returned'}).`);
    }
    qaUserId = data.user.id;
    projectId = await seedProject('owner');
    viewerModuleId = (await seedModule(undefined, await seedProject('viewer'))).id;
    foreignModuleId = (await seedModule(undefined, await seedProject(null))).id;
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
      throw new Error(`[move-module-isolation] ${count} fixture workspace(s) survived the teardown.`);
    }
  });

  it('refuses a move that strands an ATC of the branch, names it and writes nothing', async () => {
    const [from, to] = [await seedModule(), await seedModule()];
    const child = await seedModule(from);
    const grandchild = await seedModule(child);
    const anchor = await seedAnchor(from.id);
    const atc = must(await createAtc(grandchild.id, anchor, 'Rejects an expired card'), 'atc') as { id: string };

    const { error } = await move(child.id, to.id);

    expect(error).toMatchObject({ code: '45003', message: 'atc_outside_user_story_branch' });
    expect(JSON.parse(error!.details)).toMatchObject({
      atc_count: 1,
      atcs: [{ id: atc.id, title: 'Rejects an expired card', archived: false, user_story_id: anchor.storyId }],
    });
    expect(await pathOf(grandchild.id)).toBe(grandchild.path);
    const { count } = await service().from('activity_log').select('id', { count: 'exact', head: true }).eq('entity_id', child.id).eq('action', 'module.moved');
    expect(count).toBe(0);
  });

  it('counts an archived ATC too, because a restore would bring it back stranded', async () => {
    const [from, to] = [await seedModule(), await seedModule()];
    const child = await seedModule(from);
    const atc = must(await createAtc(child.id, await seedAnchor(from.id)), 'atc') as { id: string };
    must(await service().rpc('bunkai_archive_atc', { p_actor_user_id: qaUserId, p_atc_id: atc.id }), 'archive');

    const { error } = await move(child.id, to.id);

    expect(JSON.parse(error!.details)).toMatchObject({ atc_count: 1, atcs: [{ id: atc.id, archived: true }] });
  });

  it('refuses to move the User Story side away from an ATC left outside it', async () => {
    const [storyModule, atcModule, to] = [await seedModule(), await seedModule(), await seedModule()];
    const anchor = await seedAnchor(storyModule.id);
    must(await service().from('atcs').insert({ project_id: projectId, module_id: atcModule.id, user_story_id: anchor.storyId, slug: `${PREFIX}-legacy`, title: 'Legacy ATC', layer: 'API' }).select('id').single(), 'stranded atc');

    expect((await move(storyModule.id, to.id)).error?.message).toBe('atc_outside_user_story_branch');
    expect((await move(atcModule.id, storyModule.id)).error).toBeNull();
    expect((await move(storyModule.id, to.id)).error).toBeNull();
  });

  it('still moves a branch that keeps its User Story, or stays under it', async () => {
    const [from, to] = [await seedModule(), await seedModule()];
    const [child, sibling] = [await seedModule(from), await seedModule(from)];
    must(await createAtc(child.id, await seedAnchor(from.id)), 'atc');

    expect((await move(child.id, sibling.id)).error).toBeNull();
    expect((await move(from.id, to.id)).error).toBeNull();
    expect(await pathOf(child.id)).toBe(`${to.path}/${from.path}/${sibling.path.split('/').at(-1)}/${child.path.split('/').at(-1)}`);
  });

  it('lets only one of a crossing create and move through', async () => {
    for (let round = 0; round < RACES; round += 1) {
      const [from, to] = [await seedModule(), await seedModule()];
      const child = await seedModule(from);
      const anchor = await seedAnchor(from.id);

      const [created, moved] = await Promise.all([createAtc(child.id, anchor), move(child.id, to.id)]);

      expect([created.error, moved.error].filter(error => error === null)).toHaveLength(1);
      expect(created.error?.message ?? moved.error?.message).toBe(created.error ? 'module_outside_project_subtree' : 'atc_outside_user_story_branch');
    }
  });

  it('tells a viewer and an outsider nothing about the ATCs', async () => {
    for (const moduleId of [viewerModuleId, foreignModuleId]) {
      const { error } = await move(moduleId, null);
      expect(error).toMatchObject({ code: '42501', details: null });
    }
  });
});
