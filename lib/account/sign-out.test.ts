import type { FlashStorage, SessionProbe, SignOutDeps } from './sign-out';
import { describe, expect, it } from 'bun:test';
import {
  classifyUserProbe,
  clearSignOutFlash,
  formatSignOutFlash,
  peekSignOutFlash,
  runSignOut,
  SIGN_OUT_FLASH_KEY,
  SIGN_OUT_RETRY_MESSAGE,
  SIGN_OUT_UNKNOWN_MESSAGE,
} from './sign-out';

function memoryStorage(): FlashStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function harness(options: { response?: Response | Error, probe?: SessionProbe }) {
  const storage = memoryStorage();
  const calls = { bodies: [] as unknown[], probes: 0, local: 0, navigations: [] as string[] };
  const deps: SignOutDeps = {
    post: async (body) => {
      calls.bodies.push(body);
      const response = options.response ?? json(200, { revoked_pats: 0 });
      if (response instanceof Error) {
        throw response;
      }
      return response;
    },
    probeSession: async () => { calls.probes += 1; return options.probe ?? 'alive'; },
    signOutLocal: async () => { calls.local += 1; },
    navigate: (path) => { calls.navigations.push(path); },
    storage: () => storage,
  };
  return { deps, storage, calls };
}

const SERVER_TEXT = 'Your tokens could not be revoked. Retry with the same session.';

describe('runSignOut, plain "Sign out" (BK-2706 AC-02, AC-09, AC-11, AC-12)', () => {
  it('sends an empty body, leaves with no message and ends the browser client locally', async () => {
    const { deps, storage, calls } = harness({ response: json(200, { revoked_pats: 0 }) });
    expect(await runSignOut('here', deps)).toEqual({ status: 'left' });
    expect(calls.bodies).toEqual([{}]);
    expect(calls.local).toBe(1);
    expect(calls.navigations).toEqual(['/login']);
    expect(storage.data.size).toBe(0);
    expect(calls.probes).toBe(0);
  });

  it('treats a 401 as already signed out, with no message', async () => {
    const { deps, storage, calls } = harness({ response: json(401, { error: { message: 'x' } }) });
    expect(await runSignOut('here', deps)).toEqual({ status: 'left' });
    expect(storage.data.size).toBe(0);
    expect(calls.navigations).toEqual(['/login']);
    expect(calls.probes).toBe(0);
  });

  it('stays on a 500 while the session is alive and never leaves', async () => {
    const { deps, calls } = harness({ response: json(500, { error: { message: SERVER_TEXT } }), probe: 'alive' });
    expect(await runSignOut('here', deps)).toEqual({ status: 'stayed', message: SIGN_OUT_RETRY_MESSAGE });
    expect(calls.navigations).toEqual([]);
    expect(calls.local).toBe(0);
  });

  it('stays on a network error while the session is alive', async () => {
    const { deps, calls } = harness({ response: new TypeError('Failed to fetch'), probe: 'alive' });
    expect(await runSignOut('here', deps)).toEqual({ status: 'stayed', message: SIGN_OUT_RETRY_MESSAGE });
    expect(calls.navigations).toEqual([]);
  });

  it('leaves quietly when the check finds the session ended', async () => {
    const { deps, storage, calls } = harness({ response: json(500, {}), probe: 'ended' });
    expect(await runSignOut('here', deps)).toEqual({ status: 'left' });
    expect(storage.data.size).toBe(0);
    expect(calls.navigations).toEqual(['/login']);
  });

  it('reports an unknown outcome when the request and the check both fail', async () => {
    const { deps, calls } = harness({ response: new TypeError('Failed to fetch'), probe: 'unknown' });
    expect(await runSignOut('here', deps)).toEqual({ status: 'stayed', message: SIGN_OUT_UNKNOWN_MESSAGE });
    expect(calls.navigations).toEqual([]);
    expect(calls.local).toBe(0);
  });
});

describe('runSignOut, "Sign out everywhere and revoke tokens" (BK-2706 AC-06 to AC-12)', () => {
  it('sends revoke_pats, stores the exact count and leaves', async () => {
    const { deps, storage, calls } = harness({ response: json(200, { revoked_pats: 3 }) });
    expect(await runSignOut('everywhere', deps)).toEqual({ status: 'left' });
    expect(calls.bodies).toEqual([{ revoke_pats: true }]);
    expect(JSON.parse(storage.data.get(SIGN_OUT_FLASH_KEY)!)).toEqual({ kind: 'everywhere', revoked: 3 });
    expect(calls.navigations).toEqual(['/login']);
  });

  it('writes the flash before the browser client sign-out and before the navigation', async () => {
    const { deps, storage } = harness({ response: json(200, { revoked_pats: 2 }) });
    const order: string[] = [];
    const base = deps.signOutLocal;
    deps.signOutLocal = async () => { order.push(storage.data.has(SIGN_OUT_FLASH_KEY) ? 'flash-first' : 'flash-missing'); await base(); };
    deps.navigate = () => { order.push(storage.data.has(SIGN_OUT_FLASH_KEY) ? 'nav-after-flash' : 'nav-no-flash'); };
    await runSignOut('everywhere', deps);
    expect(order).toEqual(['flash-first', 'nav-after-flash']);
  });

  it('stores a missing count when the answer has no integer revoked_pats', async () => {
    for (const body of [{}, { revoked_pats: 'three' }, { revoked_pats: 1.5 }, { revoked_pats: -1 }]) {
      const { deps, storage } = harness({ response: json(200, body) });
      await runSignOut('everywhere', deps);
      expect(JSON.parse(storage.data.get(SIGN_OUT_FLASH_KEY)!)).toEqual({ kind: 'everywhere', revoked: null });
    }
  });

  it('says the tokens could not be confirmed on a 401', async () => {
    const { deps, storage, calls } = harness({ response: json(401, {}) });
    expect(await runSignOut('everywhere', deps)).toEqual({ status: 'left' });
    expect(JSON.parse(storage.data.get(SIGN_OUT_FLASH_KEY)!)).toEqual({ kind: 'ended' });
    expect(calls.navigations).toEqual(['/login']);
    expect(calls.probes).toBe(0);
  });

  it('leaves with the could-not-confirm message when the second pass failed after the sessions ended', async () => {
    const { deps, storage, calls } = harness({ response: json(500, { error: { message: SERVER_TEXT } }), probe: 'ended' });
    expect(await runSignOut('everywhere', deps)).toEqual({ status: 'left' });
    expect(JSON.parse(storage.data.get(SIGN_OUT_FLASH_KEY)!)).toEqual({ kind: 'unconfirmed' });
    expect(calls.navigations).toEqual(['/login']);
    expect(JSON.stringify([...storage.data.values()])).not.toContain('Retry with the same session');
  });

  it('stays, reports a retry and claims no revoked tokens on a 500 with a live session', async () => {
    const { deps, storage, calls } = harness({ response: json(500, { error: { message: SERVER_TEXT } }), probe: 'alive' });
    const result = await runSignOut('everywhere', deps);
    expect(result).toEqual({ status: 'stayed', message: SIGN_OUT_RETRY_MESSAGE });
    expect(storage.data.size).toBe(0);
    expect(calls.navigations).toEqual([]);
    expect(calls.local).toBe(0);
  });

  it('stays on a network error with a live session and sends a new request when asked again', async () => {
    const { deps, calls } = harness({ response: new TypeError('Failed to fetch'), probe: 'alive' });
    await runSignOut('everywhere', deps);
    await runSignOut('everywhere', deps);
    expect(calls.bodies).toEqual([{ revoke_pats: true }, { revoke_pats: true }]);
  });

  it('reports an unknown outcome when the request and the check both fail', async () => {
    const { deps, storage } = harness({ response: new TypeError('Failed to fetch'), probe: 'unknown' });
    expect(await runSignOut('everywhere', deps)).toEqual({ status: 'stayed', message: SIGN_OUT_UNKNOWN_MESSAGE });
    expect(storage.data.size).toBe(0);
  });

  it('still navigates when the local client sign-out throws, and when storage is unavailable', async () => {
    const { deps, calls } = harness({ response: json(200, { revoked_pats: 1 }) });
    deps.signOutLocal = async () => { throw new Error('boom'); };
    deps.storage = () => null;
    expect(await runSignOut('everywhere', deps)).toEqual({ status: 'left' });
    expect(calls.navigations).toEqual(['/login']);
  });
});

describe('formatSignOutFlash (BK-2706 AC-07, AC-10, AC-11)', () => {
  it('reports 0, 1, 2 and 25 with the right plural', () => {
    const text = (revoked: number) => formatSignOutFlash({ kind: 'everywhere', revoked });
    expect(text(0)).toBe('You were signed out everywhere. 0 tokens were revoked.');
    expect(text(1)).toBe('You were signed out everywhere. 1 token was revoked.');
    expect(text(2)).toBe('You were signed out everywhere. 2 tokens were revoked.');
    expect(text(25)).toBe('You were signed out everywhere. 25 tokens were revoked.');
  });

  it('drops the number when the service gave none', () => {
    expect(formatSignOutFlash({ kind: 'everywhere', revoked: null })).toBe('You were signed out everywhere.');
  });

  it('uses the frozen could-not-confirm copy', () => {
    expect(formatSignOutFlash({ kind: 'unconfirmed' })).toBe(
      'You were signed out everywhere, but Bunkai could not confirm that every token was revoked. Sign in and check Settings > Tokens.',
    );
    expect(formatSignOutFlash({ kind: 'ended' })).toBe(
      'Your session had already ended. Bunkai could not confirm that your tokens were revoked. Sign in and check Settings > Tokens.',
    );
  });
});

describe('peekSignOutFlash and clearSignOutFlash (BK-2706 TL-2)', () => {
  it('peeks without removing, and clearing makes it one-shot', () => {
    const storage = memoryStorage();
    storage.setItem(SIGN_OUT_FLASH_KEY, JSON.stringify({ kind: 'everywhere', revoked: 3 }));
    expect(peekSignOutFlash(storage)).toEqual({ kind: 'everywhere', revoked: 3 });
    expect(peekSignOutFlash(storage)).toEqual({ kind: 'everywhere', revoked: 3 });
    clearSignOutFlash(storage);
    expect(peekSignOutFlash(storage)).toBeNull();
  });

  it('ignores and removes anything that is not a flash this app wrote', () => {
    for (const raw of ['{"kind":"everywhere","revoked":"3"}', '{"kind":"other"}', '42', 'null']) {
      const storage = memoryStorage();
      storage.setItem(SIGN_OUT_FLASH_KEY, raw);
      expect(peekSignOutFlash(storage)).toBeNull();
      expect(storage.data.size).toBe(0);
    }
  });

  it('returns nothing when storage is unavailable, throws or holds invalid JSON', () => {
    expect(peekSignOutFlash(null)).toBeNull();
    expect(() => clearSignOutFlash(null)).not.toThrow();
    const throwing: FlashStorage = { getItem: () => { throw new Error('blocked'); }, setItem: () => {}, removeItem: () => { throw new Error('blocked'); } };
    expect(peekSignOutFlash(throwing)).toBeNull();
    expect(() => clearSignOutFlash(throwing)).not.toThrow();
    const broken = memoryStorage();
    broken.setItem(SIGN_OUT_FLASH_KEY, 'not json');
    expect(peekSignOutFlash(broken)).toBeNull();
  });
});

describe('classifyUserProbe (BK-2706 TL-3)', () => {
  it('maps a user to alive, a gone session to ended and anything else to unknown', () => {
    expect(classifyUserProbe({ user: { id: 'u' } }, null)).toBe('alive');
    expect(classifyUserProbe({ user: null }, null)).toBe('ended');
    expect(classifyUserProbe({ user: null }, { name: 'AuthSessionMissingError', status: 400 })).toBe('ended');
    expect(classifyUserProbe({ user: null }, { status: 401 })).toBe('ended');
    expect(classifyUserProbe({ user: null }, { status: 403 })).toBe('ended');
    expect(classifyUserProbe({ user: null }, { name: 'AuthRetryableFetchError', status: 0 })).toBe('unknown');
    expect(classifyUserProbe(null, { status: 502 })).toBe('unknown');
  });
});
