import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

// BK-3217 — database check of migration 0161 (the person argument of
// bunkai_list_activity) through REAL signed-in sessions of throwaway users: the
// function is SECURITY INVOKER, so only a caller's own session proves what a
// member, a former member and an outsider can read. It creates a workspace of
// its own, four users and a handful of Activity rows, and deletes all of it
// afterwards. Without the environment, or before 0161 is applied, it says why
// and passes.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;
const describeOrSkip = url && anonKey && serviceKey ? describe : describe.skip;

const RPC = 'bunkai_list_activity';
const PREFIX = `bk-3217-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = `Bk3217-${crypto.randomUUID()}`;
const STRANGER_ID = '8d3c5e1a-2b4f-4a6c-9e7d-1f0a2b3c4d5e';

interface FeedItem { id: string, action: string, actor_user_id: string | null }
interface FeedPage { items: FeedItem[], next_cursor: { created_at: string, id: string } | null }
interface Persona { id: string, email: string, client: SupabaseClient }

const createdUserIds: string[] = [];
let workspaceId: string | null = null;
let skipReason: string | null = null;
const people: Partial<Record<'ana' | 'leo' | 'former' | 'outsider', Persona>> = {};

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
}

function must<T>(result: { data: T, error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null) { throw new Error(`${what}: ${result.error?.message ?? 'no data'}`); }
  return result.data as NonNullable<T>;
}

async function createPersona(name: string): Promise<Persona> {
  const email = `${PREFIX}-${name}@bunkai.test`;
  const admin = service();
  const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error || !data.user) { throw error ?? new Error(`could not create ${name}`); }
  createdUserIds.push(data.user.id);
  const client = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
  const signIn = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (signIn.error) { throw signIn.error; }
  return { id: data.user.id, email, client };
}

async function feed(caller: SupabaseClient, args: Record<string, unknown>): Promise<FeedPage> {
  const { data, error } = await caller.rpc(RPC, { p_workspace_id: workspaceId, ...args });
  if (error) { throw new Error(error.message); }
  return data as unknown as FeedPage;
}

const need = () => ({ ana: people.ana!, leo: people.leo!, former: people.former!, outsider: people.outsider! });
const skipped = () => {
  console.warn(`[person-filter-isolation] skipped: ${skipReason ?? 'fixture unavailable.'}`);
};

describeOrSkip('BK-3217: narrowing the Activity feed to one person (database)', () => {
  beforeAll(async () => {
    const db = service();
    const probe = await db.rpc(RPC, { p_workspace_id: STRANGER_ID, p_person: null });
    if (probe.error) {
      skipReason = `the person overload is not deployed (${probe.error.code ?? 'unknown'}). Apply migration 0161_activity_person_filter.sql.`;
      return;
    }
    people.ana = await createPersona('ana');
    people.leo = await createPersona('leo');
    people.former = await createPersona('former');
    people.outsider = await createPersona('outsider');
    const { ana, leo, former } = need();

    const ws = must(await db.from('workspaces').insert({ slug: `${PREFIX}-ws`, name: `${PREFIX} ws`, owner_user_id: ana.id, plan: 'cloud' }).select('id').single(), 'workspace');
    workspaceId = ws.id as string;
    const existing = must(await db.from('workspace_members').select('user_id').eq('workspace_id', workspaceId), 'members') as Array<{ user_id: string }>;
    const toAdd = [
      { user_id: ana.id, role: 'owner' },
      { user_id: leo.id, role: 'member' },
      { user_id: former.id, role: 'member' },
    ].filter(member => !existing.some(row => row.user_id === member.user_id));
    if (toAdd.length > 0) {
      must(await db.from('workspace_members').insert(toAdd.map(member => ({ workspace_id: workspaceId, status: 'active', ...member }))).select('user_id'), 'membership');
    }

    const base = Date.parse('2026-01-15T12:00:00.000Z');
    const at = (minutes: number) => new Date(base - minutes * 60_000).toISOString();
    must(await db.from('activity_log').insert([
      { workspace_id: workspaceId, actor_user_id: ana.id, entity_type: 'test', action: 'test.created', payload: { title: `${PREFIX} a1` }, created_at: at(0) },
      { workspace_id: workspaceId, actor_user_id: leo.id, entity_type: 'test', action: 'test.created', payload: { title: `${PREFIX} l1` }, created_at: at(1) },
      { workspace_id: workspaceId, actor_user_id: ana.id, entity_type: 'atc', action: 'atc.created', payload: { title: `${PREFIX} a2` }, created_at: at(2) },
      { workspace_id: workspaceId, actor_user_id: null, entity_type: 'run', action: 'run.aborted', payload: {}, created_at: at(3) },
      { workspace_id: workspaceId, actor_user_id: former.id, entity_type: 'test', action: 'test.created', payload: { title: `${PREFIX} f1` }, created_at: at(4) },
      { workspace_id: workspaceId, actor_user_id: leo.id, entity_type: 'test', action: 'test.created', payload: { title: `${PREFIX} l2` }, created_at: at(5) },
      { workspace_id: workspaceId, actor_user_id: ana.id, entity_type: 'test', action: 'test.created', payload: { title: `${PREFIX} a3` }, created_at: at(6) },
    ]).select('id'), 'activity');

    must(await db.from('workspace_members').delete().eq('workspace_id', workspaceId).eq('user_id', former.id).select('user_id'), 'former member removal');
  }, 180_000);

  afterAll(async () => {
    const db = service();
    if (workspaceId) {
      await db.from('activity_log').delete().eq('workspace_id', workspaceId);
      await db.from('workspaces').delete().eq('id', workspaceId);
    }
    const failedUsers: string[] = [];
    for (const id of createdUserIds) {
      const { error } = await db.auth.admin.deleteUser(id);
      if (error) { failedUsers.push(id); }
    }
    const { count: workspacesLeft } = await db.from('workspaces').select('id', { count: 'exact', head: true }).like('slug', `${PREFIX}%`);
    const { count: rowsLeft } = workspaceId
      ? await db.from('activity_log').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId)
      : { count: 0 };
    console.log(`[person-filter-isolation] cleanup: ${workspacesLeft} workspaces, ${rowsLeft} Activity rows, ${failedUsers.length} users left`);
    if (workspacesLeft !== 0 || rowsLeft !== 0 || failedUsers.length > 0) {
      throw new Error(`[person-filter-isolation] cleanup left ${workspacesLeft} workspaces, ${rowsLeft} rows and ${failedUsers.length} users behind.`);
    }
  }, 180_000);

  it('keeps the full feed for a null person and for the old 5-argument call', async () => {
    if (!workspaceId) { return skipped(); }
    const { ana } = need();
    const withNull = await feed(ana.client, { p_person: null });
    expect(withNull.items).toHaveLength(7);
    const { data, error } = await ana.client.rpc(RPC, { p_workspace_id: workspaceId });
    expect(error).toBeNull();
    expect((data as unknown as FeedPage).items.map(item => item.id)).toEqual(withNull.items.map(item => item.id));
  });

  it('lists only the entries performed by the chosen member, newest first', async () => {
    if (!workspaceId) { return skipped(); }
    const { ana, leo } = need();
    const page = await feed(ana.client, { p_person: leo.id });
    expect(page.items).toHaveLength(2);
    expect(page.items.every(item => item.actor_user_id === leo.id)).toBe(true);
    expect(page.next_cursor).toBeNull();
  });

  it('applies the person before the page cut, so older pages stay with the member', async () => {
    if (!workspaceId) { return skipped(); }
    const { ana, leo } = need();
    const first = await feed(leo.client, { p_person: ana.id, p_limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.next_cursor).not.toBeNull();
    const second = await feed(leo.client, { p_person: ana.id, p_limit: 2, p_cursor_created_at: first.next_cursor!.created_at, p_cursor_id: first.next_cursor!.id });
    expect(second.items).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    expect([...first.items, ...second.items].every(item => item.actor_user_id === ana.id)).toBe(true);
  });

  it('combines the person with the kind actions', async () => {
    if (!workspaceId) { return skipped(); }
    const { ana } = need();
    const page = await feed(ana.client, { p_person: ana.id, p_actions: ['atc.created'] });
    expect(page.items.map(item => item.action)).toEqual(['atc.created']);
  });

  it('never matches an entry with nobody behind it to a person', async () => {
    if (!workspaceId) { return skipped(); }
    const { ana, leo } = need();
    for (const person of [ana.id, leo.id]) {
      const page = await feed(ana.client, { p_person: person });
      expect(page.items.some(item => item.actor_user_id === null)).toBe(false);
    }
    const everyone = await feed(ana.client, { p_person: null });
    expect(everyone.items.some(item => item.action === 'run.aborted')).toBe(true);
  });

  it('answers a former member, a stranger and an outsider with the same empty page', async () => {
    if (!workspaceId) { return skipped(); }
    const { ana, former, outsider } = need();
    const emptyPage = { items: [], next_cursor: null };
    expect(await feed(ana.client, { p_person: former.id })).toEqual(emptyPage);
    expect(await feed(ana.client, { p_person: STRANGER_ID })).toEqual(emptyPage);
    expect(await feed(ana.client, { p_person: outsider.id })).toEqual(emptyPage);
  });

  it('shows an outsider nothing of this workspace, with or without a person', async () => {
    if (!workspaceId) { return skipped(); }
    const { ana, outsider } = need();
    expect(await feed(outsider.client, { p_person: ana.id })).toEqual({ items: [], next_cursor: null });
    expect(await feed(outsider.client, { p_person: null })).toEqual({ items: [], next_cursor: null });
  });
});
