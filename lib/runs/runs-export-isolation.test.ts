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
const PREFIX = `bk2717-export-isolation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

interface ExportItem { id: string, test_title: string, branch: string | null, module_name: string | null, environment_name: string | null, status: string, started_at: string }
interface ExportPayload { project_slug: string, over_limit: boolean, items: ExportItem[] | null }

interface Fixture {
  projectAId: string
  projectBId: string
  testId: string
  runAIds: string[]
  foreignProjectId: string | null
}

interface Cleanup {
  membership: { workspaceId: string, userId: string } | null
  projectIds: string[]
  testId: string | null
}

let fixture: Fixture | null = null;
const cleanup: Cleanup = { membership: null, projectIds: [], testId: null };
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

    const { data: projects, error: projectsError } = await db.from('projects').select('id, workspace_id');
    if (projectsError) { throw projectsError; }
    const allProjects = (projects ?? []) as { id: string, workspace_id: string }[];
    let workspaceId = [...memberOf][0];
    if (!workspaceId) {
      workspaceId = allProjects[0]?.workspace_id;
      if (!workspaceId) {
        skipReason = 'no workspace to seed into.';
        return;
      }
      const { error: grantError } = await db
        .from('workspace_members')
        .insert({ workspace_id: workspaceId, user_id: userId, role: 'viewer', status: 'active' });
      if (grantError) { throw grantError; }
      cleanup.membership = { workspaceId, userId };
    }
    const foreignProjectId = allProjects.find(p => p.workspace_id !== workspaceId && !memberOf.has(p.workspace_id))?.id ?? null;

    const { data: seeded, error: seedError } = await db
      .from('projects')
      .insert([
        { workspace_id: workspaceId, slug: `${PREFIX}-a`, name: `${PREFIX} A` },
        { workspace_id: workspaceId, slug: `${PREFIX}-b`, name: `${PREFIX} B` },
      ])
      .select('id, slug');
    if (seedError) { throw seedError; }
    cleanup.projectIds = seeded.map(p => p.id as string);
    const projectAId = seeded.find(p => (p.slug as string).endsWith('-a'))!.id as string;
    const projectBId = seeded.find(p => (p.slug as string).endsWith('-b'))!.id as string;

    const { data: envs, error: envError } = await db
      .from('project_environments')
      .insert([{ project_id: projectAId, name: 'Staging' }, { project_id: projectBId, name: 'Staging' }])
      .select('id, project_id');
    if (envError) { throw envError; }
    const envOf = (projectId: string) => envs.find(e => e.project_id === projectId)!.id as string;

    const { data: test, error: testError } = await db
      .from('tests')
      .insert({ workspace_id: workspaceId, title: `${PREFIX} test`, created_by: userId })
      .select('id')
      .single();
    if (testError) { throw testError; }
    cleanup.testId = test.id as string;

    const tie = '2026-06-01T12:00:00.000Z';
    const run = (projectId: string, i: number, startedAt: string) => ({
      workspace_id: workspaceId,
      project_id: projectId,
      test_id: test.id as string,
      environment_id: envOf(projectId),
      test_title: `${PREFIX} test`,
      status: 'passed',
      executor_mode: 'human',
      start_token: `${PREFIX}-${projectId === projectAId ? 'a' : 'b'}-${i}`,
      started_at: startedAt,
      finished_at: '2026-06-01T12:05:00.000Z',
    });
    const { data: runs, error: runsError } = await db
      .from('runs')
      .insert([
        run(projectAId, 0, tie),
        run(projectAId, 1, tie),
        run(projectAId, 2, '2026-05-31T23:59:59.000Z'),
        run(projectBId, 0, tie),
      ])
      .select('id, project_id');
    if (runsError) { throw runsError; }

    fixture = {
      projectAId,
      projectBId,
      testId: test.id as string,
      runAIds: runs.filter(r => r.project_id === projectAId).map(r => r.id as string),
      foreignProjectId,
    };
  });

  afterAll(async () => {
    await user?.auth.signOut();
    const db = service();
    await db.from('runs').delete().like('start_token', `${PREFIX}%`);
    if (cleanup.projectIds.length > 0) {
      await db.from('projects').delete().in('id', cleanup.projectIds);
    }
    if (cleanup.testId !== null) {
      await db.from('tests').delete().eq('id', cleanup.testId);
    }
    if (cleanup.membership !== null) {
      await db.from('workspace_members').delete().eq('workspace_id', cleanup.membership.workspaceId).eq('user_id', cleanup.membership.userId);
    }
  });

  it('returns only the target Project\'s Runs, newest first with id desc on ties', async () => {
    if (!fixture || !user) { return warn(); }
    const { data, error } = await user.rpc(RPC, { p_project_id: fixture.projectAId });
    expect(error).toBeNull();
    const payload = data as ExportPayload;
    expect(payload.over_limit).toBe(false);
    expect(payload.project_slug).toBe(`${PREFIX}-a`);
    const ids = payload.items!.map(i => i.id);
    expect(new Set(ids)).toEqual(new Set(fixture.runAIds));
    const tied = ids.slice(0, 2);
    expect(tied).toEqual([...tied].sort().reverse());
    expect(payload.items![2].started_at.startsWith('2026-05-31')).toBe(true);
    expect(payload.items![0].environment_name).toBe('Staging');
  });

  it('applies the UTC calendar-day bounds inclusively', async () => {
    if (!fixture || !user) { return warn(); }
    const { data } = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_date_from: '2026-05-31', p_date_to: '2026-05-31' });
    expect((data as ExportPayload).items!.map(i => i.id)).toHaveLength(1);
  });

  it('refuses the whole set above p_max_rows and returns no items', async () => {
    if (!fixture || !user) { return warn(); }
    const over = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_max_rows: 2 });
    expect((over.data as ExportPayload).over_limit).toBe(true);
    expect((over.data as ExportPayload).items).toBeNull();
    const exact = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_max_rows: 3 });
    expect((exact.data as ExportPayload).items).toHaveLength(3);
    const huge = await user.rpc(RPC, { p_project_id: fixture.projectAId, p_max_rows: 2147483647 });
    expect(huge.error).toBeNull();
    expect((huge.data as ExportPayload).items).toHaveLength(3);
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
