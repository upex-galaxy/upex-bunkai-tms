import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from 'bun:test';
import { NextRequest } from 'next/server';

// Throwaway users only: a global sign-out here must never reach the shared QA identity.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(url && anonKey && serviceKey);
const describeOrSkip = hasEnv ? describe : describe.skip;

type Jar = Map<string, string>;
let boundJar: Jar = new Map();

function ssrClientFor(jar: Jar) {
  return createServerClient(url!, anonKey!, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value } of cookies) {
          if (value === '') { jar.delete(name); }
          else { jar.set(name, value); }
        }
      },
    },
  });
}

void mock.module('server-only', () => ({}));
let beforeGlobalSignOut: (() => Promise<void>) | null = null;

void mock.module('@lib/supabase/server', () => ({
  createClient: async () => {
    const client = ssrClientFor(boundJar);
    const original = client.auth.admin.signOut.bind(client.auth.admin);
    client.auth.admin.signOut = async (jwt, scope) => {
      // auth.signOut({ scope: 'local' }) also goes through admin.signOut, so only the global call opens the window.
      if (scope === 'global' && beforeGlobalSignOut) {
        const hook = beforeGlobalSignOut;
        beforeGlobalSignOut = null;
        await hook();
      }
      return original(jwt, scope);
    };
    return client;
  },
}));

const { POST } = await import('./route');
const { POST: headlessSignin } = await import('../signin/route');
const { mintPat } = await import('@lib/api/pat');
const { resolveIdentity } = await import('@lib/api/principal');
const { requireBearerToken } = await import('@lib/api/middleware/bearer');

const ROUTE = 'http://localhost/api/v1/auth/sign-out';
const PASSWORD = `Bk2447-SignOut-${crypto.randomUUID()}`;
const createdUserIds: string[] = [];
let failpointSkipReason: string | null = null;

function service() {
  return createClient(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
}

interface Session { jar: Jar, accessToken: string, refreshToken: string }

async function newUser(label: string): Promise<{ id: string, email: string }> {
  const email = `bk2447-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@bunkai.test`;
  const { data, error } = await service().auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error || !data.user) {
    throw error ?? new Error('Failed to create a BK-2447 test user.');
  }
  createdUserIds.push(data.user.id);
  return { id: data.user.id, email };
}

async function signIn(email: string): Promise<Session> {
  const jar: Jar = new Map();
  const { data, error } = await ssrClientFor(jar).auth.signInWithPassword({ email, password: PASSWORD });
  if (error || !data.session) {
    throw error ?? new Error('Failed to sign in a BK-2447 test user.');
  }
  return { jar, accessToken: data.session.access_token, refreshToken: data.session.refresh_token };
}

async function signInHeadless(email: string): Promise<Jar> {
  const jar: Jar = new Map();
  boundJar = jar;
  const response = await headlessSignin(new NextRequest('http://localhost/api/v1/auth/signin', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': `198.51.100.${Math.floor(Math.random() * 250) + 1}` },
    body: JSON.stringify({ email, password: PASSWORD, pat_name: 'bk2447-headless' }),
  }));
  if (response.status !== 200) {
    throw new Error(`Headless sign-in answered ${response.status}.`);
  }
  return jar;
}

function hasAuthCookie(jar: Jar): boolean {
  return [...jar.keys()].some(name => name.startsWith('sb-'));
}

async function send(jar: Jar, opts: { body?: string, bearer?: string, authorization?: string } = {}): Promise<Response> {
  boundJar = jar;
  return POST(new NextRequest(ROUTE, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
      ...(opts.authorization === undefined ? {} : { authorization: opts.authorization }),
    },
    ...(opts.body === undefined ? {} : { body: opts.body }),
  }));
}

async function sessionAlive(jar: Jar): Promise<boolean> {
  boundJar = new Map(jar);
  try {
    await resolveIdentity(new NextRequest('http://localhost/api/v1/ping'));
    return true;
  }
  catch {
    return false;
  }
}

async function patAuthenticates(token: string): Promise<boolean> {
  try {
    await requireBearerToken(new Request('http://localhost/api/v1/ping', { headers: { authorization: `Bearer ${token}` } }));
    return true;
  }
  catch {
    return false;
  }
}

async function mint(userId: string, name: string) {
  return mintPat({ admin: service(), userId, name, scopes: ['atc:read'], workspaceId: null, expiresInDays: null });
}

async function revokedAt(tokenId: string): Promise<string | null> {
  const { data, error } = await service().from('access_tokens').select('revoked_at').eq('id', tokenId).single();
  if (error || !data) {
    throw error ?? new Error('Token row not found.');
  }
  return data.revoked_at;
}

async function json(response: Response): Promise<{ revoked_pats?: number, error?: { code?: string } }> {
  return response.json() as Promise<{ revoked_pats?: number, error?: { code?: string } }>;
}

function failpointsReady() {
  if (failpointSkipReason) {
    throw new Error(`precondition not met: ${failpointSkipReason}`);
  }
}

async function armUserFailpoint(name: string, userId: string) {
  const { error } = await service().from('bunkai_test_user_failpoints').insert({ name, user_id: userId });
  if (error) {
    throw new Error(`Failed to arm ${name}: ${error.message}`);
  }
}

async function clearUserFailpoint(name: string, userId: string) {
  const { error } = await service().from('bunkai_test_user_failpoints').delete().eq('name', name).eq('user_id', userId);
  if (error) {
    throw new Error(`Failed to clear ${name}: ${error.message}`);
  }
}

describeOrSkip('BK-2447 POST /api/v1/auth/sign-out (database)', () => {
  beforeAll(async () => {
    const probe = await service().from('bunkai_test_user_failpoints').select('name', { head: true, count: 'exact' });
    if (probe.error) {
      failpointSkipReason = `bunkai_test_user_failpoints is not readable (${probe.error.code ?? 'unknown'}: ${probe.error.message}). Apply migration 0160.`;
    }
  });

  afterEach(() => {
    beforeGlobalSignOut = null;
  });

  afterAll(async () => {
    if (!hasEnv) { return; }
    const admin = service();
    const { count: failpointsArmed } = await admin.from('bunkai_test_user_failpoints').select('name', { count: 'exact', head: true }).in('user_id', createdUserIds);
    await admin.from('bunkai_test_user_failpoints').delete().in('user_id', createdUserIds);
    const { data: tokens } = await admin.from('access_tokens').select('id').in('user_id', createdUserIds);
    const ids = (tokens ?? []).map(row => row.id as string);
    if (ids.length > 0) {
      await admin.from('access_token_secrets').delete().in('token_id', ids);
      await admin.from('access_tokens').delete().in('id', ids);
    }
    const failedDeletes: string[] = [];
    for (const id of createdUserIds) {
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error) { failedDeletes.push(id); }
    }
    const { count } = await admin.from('access_tokens').select('id', { count: 'exact', head: true }).in('user_id', createdUserIds);
    const { count: failpointsLeft } = await admin.from('bunkai_test_user_failpoints').select('name', { count: 'exact', head: true }).in('user_id', createdUserIds);
    console.log(`[bk2447] cleanup: ${createdUserIds.length - failedDeletes.length}/${createdUserIds.length} users deleted, ${count ?? 'unknown'} tokens left, ${failpointsLeft ?? 'unknown'} failpoints left (${failpointsArmed ?? 'unknown'} still armed before cleanup)`);
    if (failedDeletes.length > 0 || count !== 0 || failpointsLeft !== 0 || (failpointsArmed ?? 0) !== 0) {
      throw new Error(`BK-2447 cleanup left ${failedDeletes.length} users, ${count ?? 'unknown'} tokens and ${failpointsLeft ?? 'unknown'} failpoints behind (${failpointsArmed ?? 'unknown'} still armed before cleanup).`);
    }
  });

  it('default sign-out ends only this session, keeps every token, and the same cookie then answers 401', async () => {
    const u1 = await newUser('default');
    const pats = [await mint(u1.id, 'pat-1'), await mint(u1.id, 'pat-2'), await mint(u1.id, 'pat-3')];
    const s1 = await signIn(u1.email);
    const s1b = await signIn(u1.email);
    const s1Copy = new Map(s1.jar);

    const response = await send(s1.jar);
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ revoked_pats: 0 });
    expect(hasAuthCookie(s1Copy)).toBe(true);
    expect(hasAuthCookie(s1.jar)).toBe(false);

    expect(await sessionAlive(s1Copy)).toBe(false);
    expect(await sessionAlive(s1b.jar)).toBe(true);
    for (const pat of pats) {
      expect(await revokedAt(pat.id)).toBeNull();
      expect(await patAuthenticates(pat.token)).toBe(true);
    }

    const replay = await send(s1Copy, { body: '{"revoke_pats": true}' });
    expect(replay.status).toBe(401);
    for (const pat of pats) {
      expect(await revokedAt(pat.id)).toBeNull();
    }
  }, 20_000);

  it('revoke_pats true revokes only my active tokens, ends every session, and a fresh session reports 0', async () => {
    const u1 = await newUser('revoke');
    const u2 = await newUser('bystander');
    const active = [await mint(u1.id, 'pat-1'), await mint(u1.id, 'pat-2'), await mint(u1.id, 'pat-3')];
    const expired = await mint(u1.id, 'pat-expired');
    const revoked = await mint(u1.id, 'pat-revoked');
    const admin = service();
    await admin.from('access_tokens').update({ expires_at: new Date(Date.now() - 2 * 86_400_000).toISOString() }).eq('id', expired.id);
    const originalRevokedAt = new Date(Date.now() - 86_400_000).toISOString();
    await admin.from('access_tokens').update({ revoked_at: originalRevokedAt }).eq('id', revoked.id);
    const others = [await mint(u2.id, 'u2-pat-1'), await mint(u2.id, 'u2-pat-2')];
    const s1 = await signIn(u1.email);
    const s1b = await signIn(u1.email);
    const s1Copy = new Map(s1.jar);

    const response = await send(s1.jar, { body: '{"revoke_pats": true}' });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ revoked_pats: 3 });
    expect(hasAuthCookie(s1.jar)).toBe(false);

    for (const pat of active) {
      expect(await revokedAt(pat.id)).not.toBeNull();
      expect(await patAuthenticates(pat.token)).toBe(false);
    }
    expect(await revokedAt(expired.id)).toBeNull();
    expect(Date.parse((await revokedAt(revoked.id))!)).toBe(Date.parse(originalRevokedAt));
    for (const pat of others) {
      expect(await revokedAt(pat.id)).toBeNull();
      expect(await patAuthenticates(pat.token)).toBe(true);
    }
    expect(await sessionAlive(s1Copy)).toBe(false);
    expect(await sessionAlive(s1b.jar)).toBe(false);
    const refresh = await createClient(url!, anonKey!, { auth: { persistSession: false } }).auth.refreshSession({ refresh_token: s1b.refreshToken });
    expect(refresh.error).not.toBeNull();

    const replay = await send(s1Copy, { body: '{"revoke_pats": true}' });
    expect(replay.status).toBe(401);

    const s2 = await signIn(u1.email);
    const repeat = await send(s2.jar, { body: '{"revoke_pats": true}' });
    expect(repeat.status).toBe(200);
    expect(await json(repeat)).toEqual({ revoked_pats: 0 });

    const headless = await signInHeadless(u1.email);
    const headlessRepeat = await send(headless, { body: '{"revoke_pats": true}' });
    expect(headlessRepeat.status).toBe(200);
    expect(await json(headlessRepeat)).toEqual({ revoked_pats: 1 });
  }, 20_000);

  it('a Bearer PAT is 403 with or without a cookie, a bad Bearer next to a cookie is 401, and nothing changes', async () => {
    const u1 = await newUser('bearer');
    const pat = await mint(u1.id, 'pat-bearer');
    const dead = await mint(u1.id, 'pat-dead');
    await service().from('access_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', dead.id);
    const s1 = await signIn(u1.email);

    const bearerOnly = await send(new Map(), { body: '{"revoke_pats": true}', bearer: pat.token });
    expect(bearerOnly.status).toBe(403);

    const both = await send(new Map(s1.jar), { body: '{"revoke_pats": true}', bearer: pat.token });
    expect(both.status).toBe(403);

    const badBearer = await send(new Map(s1.jar), { body: '{"revoke_pats": true}', bearer: dead.token });
    expect(badBearer.status).toBe(401);

    const garbage = await send(new Map(s1.jar), { body: '{"revoke_pats": true}', bearer: 'bk_pat_garbage' });
    expect(garbage.status).toBe(401);

    expect(await revokedAt(pat.id)).toBeNull();
    expect(await patAuthenticates(pat.token)).toBe(true);
    expect(await sessionAlive(s1.jar)).toBe(true);
  }, 20_000);

  it('an empty Bearer header next to a valid cookie is 401, and the scheme is matched in any letter case', async () => {
    const u1 = await newUser('empty-bearer');
    const pat = await mint(u1.id, 'pat-empty-bearer');
    const s1 = await signIn(u1.email);

    for (const authorization of ['Bearer ', 'Bearer', 'bearer   ']) {
      const response = await send(new Map(s1.jar), { body: '{"revoke_pats": true}', authorization });
      expect({ authorization, status: response.status }).toEqual({ authorization, status: 401 });
    }

    const lowerCase = await send(new Map(s1.jar), { body: '{"revoke_pats": true}', authorization: `bearer ${pat.token}` });
    expect(lowerCase.status).toBe(403);

    expect(await revokedAt(pat.id)).toBeNull();
    expect(await patAuthenticates(pat.token)).toBe(true);
    expect(await sessionAlive(s1.jar)).toBe(true);
  }, 20_000);

  it('no credentials is 401', async () => {
    const response = await send(new Map());
    expect(response.status).toBe(401);
    expect((await json(response)).error?.code).toBe('unauthorized');
  }, 20_000);

  it('a session that is no longer valid is 401 and revokes nothing', async () => {
    const u1 = await newUser('invalid');
    const pat = await mint(u1.id, 'pat-kept');
    const s1 = await signIn(u1.email);
    const { error } = await service().auth.admin.signOut(s1.accessToken, 'local');
    expect(error).toBeNull();

    const response = await send(s1.jar, { body: '{"revoke_pats": true}' });
    expect(response.status).toBe(401);
    expect(await revokedAt(pat.id)).toBeNull();
  }, 20_000);

  it('two simultaneous revoke calls revoke every token and never count one twice', async () => {
    const u1 = await newUser('race');
    const pats = await Promise.all(Array.from({ length: 10 }, async (_, i) => mint(u1.id, `pat-race-${i}`)));
    const s1 = await signIn(u1.email);
    const s1b = await signIn(u1.email);

    const responses = await Promise.all([
      send(s1.jar, { body: '{"revoke_pats": true}' }),
      send(s1b.jar, { body: '{"revoke_pats": true}' }),
    ]);
    let total = 0;
    for (const response of responses) {
      expect([200, 401]).toContain(response.status);
      if (response.status === 200) {
        total += (await json(response)).revoked_pats ?? 0;
      }
    }
    expect(responses.some(response => response.status === 200)).toBe(true);
    expect(total).toBeLessThanOrEqual(10);
    for (const pat of pats) {
      expect(await revokedAt(pat.id)).not.toBeNull();
    }
    expect(await sessionAlive(s1.jar)).toBe(false);
    expect(await sessionAlive(s1b.jar)).toBe(false);
  }, 20_000);

  it('revokes a token minted while the global sign-out is in flight', async () => {
    const u1 = await newUser('late');
    const early = [await mint(u1.id, 'pat-1'), await mint(u1.id, 'pat-2')];
    const s1 = await signIn(u1.email);
    let late: Awaited<ReturnType<typeof mint>> | null = null;
    beforeGlobalSignOut = async () => {
      late = await mint(u1.id, 'pat-late');
    };

    const response = await send(s1.jar, { body: '{"revoke_pats": true}' });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ revoked_pats: 3 });
    expect(late).not.toBeNull();
    expect(await revokedAt(late!.id)).not.toBeNull();
    expect(await patAuthenticates(late!.token)).toBe(false);
    for (const pat of early) {
      expect(await revokedAt(pat.id)).not.toBeNull();
    }
    const { count: stillActive } = await service().from('access_tokens').select('id', { count: 'exact', head: true }).eq('user_id', u1.id).is('revoked_at', null);
    expect(stillActive).toBe(0);
  }, 20_000);

  it('sign_out.revoke_pats armed answers 500, revokes nothing and keeps the session, for that user only', async () => {
    failpointsReady();
    const ua = await newUser('fp-revoke-a');
    const ub = await newUser('fp-revoke-b');
    const patsA = [await mint(ua.id, 'pat-a1'), await mint(ua.id, 'pat-a2')];
    const patsB = [await mint(ub.id, 'pat-b1'), await mint(ub.id, 'pat-b2'), await mint(ub.id, 'pat-b3')];
    const sa = await signIn(ua.email);
    const sb = await signIn(ub.email);
    const sessionACopy = new Map(sa.jar);

    await armUserFailpoint('sign_out.revoke_pats', ua.id);
    try {
      const armed = await send(sa.jar, { body: '{"revoke_pats": true}' });
      expect(armed.status).toBe(500);
      const armedJson = await json(armed);
      expect(armedJson.error?.code).toBe('internal_error');
      expect(armedJson.revoked_pats).toBeUndefined();
      for (const pat of patsA) {
        expect(await revokedAt(pat.id)).toBeNull();
      }
      expect(await sessionAlive(sessionACopy)).toBe(true);

      const other = await send(sb.jar, { body: '{"revoke_pats": true}' });
      expect(other.status).toBe(200);
      expect(await json(other)).toEqual({ revoked_pats: 3 });
      for (const pat of patsB) {
        expect(await revokedAt(pat.id)).not.toBeNull();
      }
    }
    finally {
      await clearUserFailpoint('sign_out.revoke_pats', ua.id);
    }
  }, 30_000);

  it('sign_out.end_sessions armed answers 500 after the revoke, keeps the session, and the retry answers 200 with 0', async () => {
    failpointsReady();
    const ua = await newUser('fp-end');
    const pats = [await mint(ua.id, 'pat-1'), await mint(ua.id, 'pat-2')];
    const sa = await signIn(ua.email);
    const jarCopy = new Map(sa.jar);

    await armUserFailpoint('sign_out.end_sessions', ua.id);
    try {
      const armed = await send(sa.jar, { body: '{"revoke_pats": true}' });
      expect(armed.status).toBe(500);
      const armedJson = await json(armed);
      expect(armedJson.error?.code).toBe('internal_error');
      expect(armedJson.revoked_pats).toBeUndefined();
      for (const pat of pats) {
        expect(await revokedAt(pat.id)).not.toBeNull();
        expect(await patAuthenticates(pat.token)).toBe(false);
      }
      expect(await sessionAlive(jarCopy)).toBe(true);
    }
    finally {
      await clearUserFailpoint('sign_out.end_sessions', ua.id);
    }

    const retry = await send(sa.jar, { body: '{"revoke_pats": true}' });
    expect(retry.status).toBe(200);
    expect(await json(retry)).toEqual({ revoked_pats: 0 });
    expect(await sessionAlive(jarCopy)).toBe(false);
  }, 30_000);

  it('neither an anonymous nor a signed-in client can read or arm a user failpoint', async () => {
    failpointsReady();
    const ua = await newUser('fp-acl');
    const sa = await signIn(ua.email);
    const signedIn = ssrClientFor(sa.jar);
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });

    for (const db of [anon, signedIn]) {
      const armed = await db.from('bunkai_test_user_failpoints').insert({ name: 'sign_out.revoke_pats', user_id: ua.id });
      expect(armed.error).not.toBeNull();
    }
    const { count: afterInserts } = await service().from('bunkai_test_user_failpoints').select('name', { count: 'exact', head: true }).eq('user_id', ua.id);
    expect(afterInserts).toBe(0);

    await armUserFailpoint('sign_out.end_sessions', ua.id);
    try {
      for (const db of [anon, signedIn]) {
        const read = await db.from('bunkai_test_user_failpoints').select('name').eq('user_id', ua.id);
        expect(read.data ?? []).toEqual([]);
        const cleared = await db.from('bunkai_test_user_failpoints').delete().eq('user_id', ua.id).select('name');
        expect(cleared.data ?? []).toEqual([]);
      }
      const { count: stillArmed } = await service().from('bunkai_test_user_failpoints').select('name', { count: 'exact', head: true }).eq('user_id', ua.id);
      expect(stillArmed).toBe(1);
    }
    finally {
      await clearUserFailpoint('sign_out.end_sessions', ua.id);
    }
  }, 30_000);
});
