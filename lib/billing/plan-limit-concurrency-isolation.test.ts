import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

// Inserts run as the QA session: both triggers are SECURITY INVOKER, so a service-role insert would prove nothing.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const qaEmail = process.env.QA_E2E_USER_EMAIL;
const qaPassword = process.env.QA_E2E_USER_PASSWORD;

const describeOrSkip = url && serviceKey ? describe : describe.skip;

const PREFIX = `bk1734-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ROUNDS = 4;
const CONCURRENT = 6;

function service(): SupabaseClient {
  return createClient(url!, serviceKey!, { auth: { persistSession: false } });
}

async function qaSession(): Promise<SupabaseClient> {
  if (!anonKey || !qaEmail || !qaPassword) {
    throw new Error('[plan-limit-concurrency] precondition not met: need NEXT_PUBLIC_SUPABASE_ANON_KEY and the QA_E2E login variables.');
  }
  const client = createClient(url!, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email: qaEmail, password: qaPassword });
  if (error) {
    throw new Error(`[plan-limit-concurrency] QA_E2E login failed: ${error.message}`);
  }
  return client;
}

let workspaceId = '';
let qaUserId = '';
let session: SupabaseClient;

function inviteRow(tag: string) {
  return { workspace_id: workspaceId, email: `${PREFIX}-${tag}@example.com`, role: 'member', invited_by_user_id: qaUserId };
}

async function resend(tag: string) {
  const { data: invite } = await service().from('workspace_invites').select('id').eq('workspace_id', workspaceId).eq('email', `${PREFIX}-${tag}@example.com`).single();
  return session.rpc('bunkai_resend_workspace_invite', {
    p_workspace_id: workspaceId,
    p_invite_id: invite!.id,
    p_token_hash: crypto.randomUUID().replaceAll('-', '').repeat(2),
    p_expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  });
}

describeOrSkip('BK-1734: plan caps under concurrent creates', () => {
  beforeAll(async () => {
    session = await qaSession();
    const { data: user } = await session.auth.getUser();
    qaUserId = user.user?.id ?? '';
    if (!qaUserId) {
      throw new Error('[plan-limit-concurrency] QA_E2E login returned no user id.');
    }
    const db = service();
    const { data: workspace, error } = await db
      .from('workspaces')
      .insert({ slug: `${PREFIX}-ws`, name: PREFIX, owner_user_id: qaUserId, plan: 'community' })
      .select('id')
      .single();
    if (error) {
      throw error;
    }
    workspaceId = workspace.id as string;
    const { error: memberError } = await db
      .from('workspace_members')
      .insert({ workspace_id: workspaceId, user_id: qaUserId, role: 'owner', status: 'active' });
    if (memberError) {
      throw memberError;
    }
  });

  afterAll(async () => {
    if (!workspaceId) {
      return;
    }
    const db = service();
    for (const table of ['workspace_invites', 'projects', 'workspace_members'] as const) {
      const { error } = await db.from(table).delete().eq('workspace_id', workspaceId);
      if (error) {
        console.error(`[plan-limit-concurrency] cleanup of ${table} failed for ${workspaceId}: ${error.message}`);
      }
    }
    const { error } = await db.from('workspaces').delete().eq('id', workspaceId);
    if (error) {
      console.error(`[plan-limit-concurrency] cleanup of workspaces failed for ${workspaceId}: ${error.message}`);
    }
  });

  it('lets exactly one of several simultaneous creates take the last project slot', async () => {
    const db = service();
    for (let round = 0; round < ROUNDS; round++) {
      await db.from('projects').delete().eq('workspace_id', workspaceId);
      for (const seed of ['a', 'b']) {
        const { error } = await db
          .from('projects')
          .insert({ workspace_id: workspaceId, slug: `${PREFIX}-r${round}-${seed}`, name: `${PREFIX} r${round} ${seed}` });
        expect(error).toBeNull();
      }

      const results = await Promise.all(Array.from({ length: CONCURRENT }, (_, i) => session
        .from('projects')
        .insert({ workspace_id: workspaceId, slug: `${PREFIX}-r${round}-c${i}`, name: `${PREFIX} r${round} c${i}` })));

      const refused = results.filter(r => r.error);
      expect(refused.every(r => r.error!.code === '45700')).toBe(true);
      expect(results.length - refused.length).toBe(1);

      const { count } = await db.from('projects').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
      expect(count).toBe(3);
    }
  });

  it('refuses the invite that would take a sixth Community seat and counts pending invites as seats', async () => {
    for (const tag of ['s1', 's2', 's3', 's4']) {
      const { error } = await session.from('workspace_invites').insert(inviteRow(tag));
      expect(error).toBeNull();
    }

    const { error: refused } = await session.from('workspace_invites').insert(inviteRow('s5'));
    expect(refused?.code).toBe('45702');
    expect(refused?.message).toBe('seat_limit_reached');
  });

  it('never refuses a resend of an invite that already holds its seat, even at the cap', async () => {
    const { error } = await resend('s1');
    expect(error).toBeNull();
  });

  it('refuses reviving a revoked invite at the cap', async () => {
    await service()
      .from('workspace_invites')
      .update({ revoked_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('email', `${PREFIX}-s2@example.com`);
    const { error: fill } = await session.from('workspace_invites').insert(inviteRow('s2b'));
    expect(fill).toBeNull();

    const { error } = await resend('s2');
    expect(error?.code).toBe('45702');
  });

  it('frees the seat of a revoked invite', async () => {
    const { error: revokeError } = await session
      .from('workspace_invites')
      .update({ revoked_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('email', `${PREFIX}-s4@example.com`);
    expect(revokeError).toBeNull();

    const { error } = await session.from('workspace_invites').insert(inviteRow('s6'));
    expect(error).toBeNull();
  });

  it('lets exactly one of several simultaneous invites take the last seat', async () => {
    await service().from('workspace_invites').delete().eq('workspace_id', workspaceId);
    for (const tag of ['t1', 't2', 't3']) {
      const { error } = await session.from('workspace_invites').insert(inviteRow(tag));
      expect(error).toBeNull();
    }

    const results = await Promise.all(Array.from({ length: CONCURRENT }, (_, i) => session
      .from('workspace_invites')
      .insert(inviteRow(`race${i}`))));
    const refused = results.filter(r => r.error);
    expect(refused.every(r => r.error!.code === '45702')).toBe(true);
    expect(results.length - refused.length).toBe(1);
  });

  it('lifts the seat cap for an Enterprise workspace', async () => {
    await service().from('workspaces').update({ plan: 'enterprise' }).eq('id', workspaceId);
    try {
      const { error } = await session.from('workspace_invites').insert(inviteRow('ent'));
      expect(error).toBeNull();
    }
    finally {
      await service().from('workspaces').update({ plan: 'community' }).eq('id', workspaceId);
    }
  });
});
