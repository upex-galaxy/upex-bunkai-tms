import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const qaEmail = process.env.QA_E2E_USER_EMAIL;
const qaPassword = process.env.QA_E2E_USER_PASSWORD;

const hasEnv = Boolean(url && anonKey && serviceKey && qaEmail && qaPassword);
const describeOrSkip = hasEnv ? describe : describe.skip;

const RPC = 'bunkai_export_project_runs';
const SUFFIX = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `bk2717-export-isolation-${SUFFIX}`;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const TIE = '2001-01-01T12:00:00.000Z';
const LATE = '2001-01-02T23:59:59.000Z';

interface ExportItem { id: string, environment_name: string | null }
interface ExportPayload { project_slug: string, over_limit: boolean, items: ExportItem[] | null }

interface Fixture {
  projectAId: string
  projectASlug: string
  expectedAIds: string[]
  lateAId: string
  seededBIds: string[]
  foreignProjectId: string | null
}

const cleanup: { environmentIds: string[], testId: string | null } = { environmentIds: [], testId: null };
let fixture: Fixture | null = null;
let skipReason: string | null = null;
let user: SupabaseClient | null = null;

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

function warn(): void {
  console.warn(`[runs-export-isolation] skipped: ${skipReason ?? 'fixture unavailable'}`);
}

describeOrSkip('BK-2717 bunkai_export_project_runs isolation', () => {
  beforeAll(async () => {
    const db = service();
    const probe = await db.rpc(RPC, { p_project_id: ZERO_UUID });
    if (probe.error && probe.error.code !== 'P0002') {
      skipReason = `${RPC} is not deployed (${probe.error.code ?? 'unknown'}). Apply 0153_project_runs_export.sql.`;
      return;
    }

    const anon = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: signIn, error: signInError } = await anon.auth.signInWithPassword({ email: qaEmail!, password: qaPassword! });
    if (signInError || !signIn.user) {
      skipReason = `QA identity login failed (${signInError?.message ?? 'no user'}).`;
      return;
    }
    user = anon;
    const userId = signIn.user.id;

    const { data: memberships, error: membershipsError } = await db
      .from('workspace_members')
      .select('workspace_id')
      .eq('user_id', userId)
      .eq('status', 'active');
    if (membershipsError) { throw membershipsError; }
    const memberOf = new Set((memberships ?? []).map(m => m.workspace_id as string));

    const { data: projects, error: projectsError } = await db.from('projects').select('id, slug, workspace_id');
    if (projectsError) { throw projectsError; }
    const allProjects = (projects ?? []) as { id: string, slug: string, workspace_id: string }[];
    const workspaceId = [...memberOf].find(w => allProjects.filter(p => p.workspace_id === w).length >= 2);
    if (!workspaceId) {
      skipReason = 'the QA identity needs a workspace with two Projects (seed state).';
      return;
    }
    const [projectA, projectB] = allProjects.filter(p => p.workspace_id === workspaceId);
    const foreignProjectId = allProjects.find(p => !memberOf.has(p.workspace_id))?.id ?? null;

    const { data: envs, error: envError } = await db
      .from('project_environments')
      .insert([
        { project_id: projectA.id, name: `bk2717-${SUFFIX}` },
        { project_id: projectB.id, name: `bk2717-${SUFFIX}` },
      ])
      .select('id, project_id');
    if (envError) { throw envError; }
    cleanup.environmentIds = envs.map(e => e.id as string);
    const envOf = (projectId: string) => envs.find(e => e.project_id === projectId)!.id as string;

    const { data: test, error: testError } = await db
      .from('tests')
      .insert({ workspace_id: workspaceId, title: `${PREFIX} test`, created_by: userId })
      .select('id')
      .single();
    if (testError) { throw testError; }
    cleanup.testId = test.id as string;

    const run = (projectId: string, tag: string, startedAt: string) => ({
      workspace_id: workspaceId,
      project_id: projectId,
      test_id: test.id as string,
      environment_id: envOf(projectId),
      test_title: `${PREFIX} test`,
      status: 'passed',
      executor_mode: 'human',
      start_token: `${PREFIX}-${tag}`,
      started_at: startedAt,
      finished_at: LATE,
    });
    const { data: runs, error: runsError } = await db
      .from('runs')
      .insert([
        run(projectA.id, 'a0', TIE),
        run(projectA.id, 'a1', TIE),
        run(projectA.id, 'a2', LATE),
        run(projectB.id, 'b0', TIE),
      ])
      .select('id, project_id, start_token');
    if (runsError) { throw runsError; }

    const { data: aRuns, error: aRunsError } = await db
      .from('runs')
      .select('id')
      .eq('project_id', projectA.id)
      .order('started_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(5001);
    if (aRunsError) { throw aRunsError; }

    fixture = {
      projectAId: projectA.id,
      projectASlug: projectA.slug,
      expectedAIds: aRuns.map(r => r.id as string),
      lateAId: runs.find(r => r.start_token === `${PREFIX}-a2`)!.id as string,
      seededBIds: runs.filter(r => r.project_id === projectB.id).map(r => r.id as string),
      foreignProjectId,
    };
  });

  afterAll(async () => {
    await user?.auth.signOut();
    const db = service();
    await db.from('runs').delete().like('start_token', `${PREFIX}%`);
    if (cleanup.testId !== null) {
      await db.from('tests').delete().eq('id', cleanup.testId);
    }
    if (cleanup.environmentIds.length > 0) {
      await db.from('project_environments').delete().in('id', cleanup.environmentIds);
    }
  });

  it('returns exactly the target Project\'s Runs in report order, never a sibling Project\'s', async () => {
    if (!fixture || !user || fixture.expectedAIds.length > 5000) { return warn(); }
    const { data, error } = await user.rpc(RPC, { p_project_id: fixture.projectAId });
    expect(error).toBeNull();
    const payload = data as ExportPayload;
    expect(payload.over_limit).toBe(false);
    expect(payload.project_slug).toBe(fixture.projectASlug);
    const ids = payload.items!.map(i => i.id);
    expect(ids).toEqual(fixture.expectedAIds);
    for (const id of fixture.seededBIds) {
      expect(ids).not.toContain(id);
    }
  });

  it('orders start-time ties by Run id, newest first', async () => {
    if (!fixture || !user) { return warn(); }
    const { data } = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_date_from: '2001-01-01', p_date_to: '2001-01-01' });
    const ids = (data as ExportPayload).items!.map(i => i.id);
    expect(ids).toHaveLength(2);
    expect(ids).toEqual([...ids].sort().reverse());
  });

  it('applies the UTC calendar-day bounds inclusively', async () => {
    if (!fixture || !user) { return warn(); }
    const { data } = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_date_from: '2001-01-02', p_date_to: '2001-01-02' });
    const items = (data as ExportPayload).items!;
    expect(items.map(i => i.id)).toEqual([fixture.lateAId]);
    expect(items[0].environment_name).toBe(`bk2717-${SUFFIX}`);
  });

  it('refuses the whole set above p_max_rows and caps any larger value at 5,000', async () => {
    if (!fixture || !user || fixture.expectedAIds.length > 5000) { return warn(); }
    const total = fixture.expectedAIds.length;
    const over = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_max_rows: total - 1 });
    expect((over.data as ExportPayload).over_limit).toBe(true);
    expect((over.data as ExportPayload).items).toBeNull();
    const exact = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_max_rows: total });
    expect((exact.data as ExportPayload).items).toHaveLength(total);
    const huge = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_max_rows: 2147483647 });
    expect(huge.error).toBeNull();
    expect((huge.data as ExportPayload).items).toHaveLength(total);
  });

  it('answers the same P0002 for a missing and an invisible Project', async () => {
    if (!fixture || !user) { return warn(); }
    const missing = await user.rpc(RPC, { p_project_id: ZERO_UUID });
    expect(missing.error?.code).toBe('P0002');
    expect(missing.data).toBeNull();
    if (fixture.foreignProjectId) {
      const foreign = await user.rpc(RPC, { p_project_id: fixture.foreignProjectId });
      expect(foreign.error?.code).toBe('P0002');
      expect(foreign.data).toBeNull();
    }
  });

  it('cannot be executed by the anon role', async () => {
    if (!fixture) { return warn(); }
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await anon.rpc(RPC, { p_project_id: fixture.projectAId });
    expect(error).not.toBeNull();
    expect(data).toBeNull();
  });
});
