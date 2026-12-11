import type { SessionProbe } from '@lib/account/sign-out';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await GlobalRegistrator.unregister();
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROUTER = { push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const state = { probe: 'alive' as SessionProbe, localSignOuts: 0 };
const AUTH = {
  signOut: async () => { state.localSignOuts += 1; return { error: null }; },
  probeSession: async () => state.probe,
};
const CHAT = { open: false, unread: 0, focusMessageId: null, toggle: () => {}, close: () => {}, setUnread: () => {}, openOnMessage: () => {}, clearFocus: () => {} };
const errors: string[] = [];
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER, usePathname: () => '/home', useSearchParams: () => new URLSearchParams() }));
void mock.module('@components/providers/auth-context', () => ({ useAuth: () => AUTH }));
void mock.module('@components/chat/ChatProvider', () => ({ useChat: () => CHAT }));
void mock.module('sonner', () => ({ toast: Object.assign(() => {}, { error: (message: string) => { errors.push(message); }, success: () => {} }) }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SIGN_OUT_FLASH_KEY, SIGN_OUT_RETRY_MESSAGE } = await import('@lib/account/sign-out');
const { AppSidebar } = await import('./AppSidebar');

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let requests: Array<{ url: string, body: unknown }>;
let answer: () => Promise<Response>;
const navigations: string[] = [];
const realFetch = globalThis.fetch;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  requests = [];
  errors.length = 0;
  navigations.length = 0;
  state.probe = 'alive';
  state.localSignOuts = 0;
  window.sessionStorage.clear();
  answer = async () => json(200, { revoked_pats: 0 });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init?.body ?? 'null')) });
    return answer();
  }) as unknown as typeof fetch;
  Object.defineProperty(window.location, 'assign', { value: (path: string) => { navigations.push(path); }, configurable: true });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(AppSidebar, {
      workspaces: [],
      activeWorkspaceId: null,
      projects: [],
      userEmail: 'qa@example.com',
      userDisplayName: null,
      userRole: 'member',
      initialUnreadCount: 0,
      atcCount: null,
      runCount: null,
      bugCount: null,
    }));
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  act(() => root.unmount());
  container.remove();
});

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const trigger = () => byId('account-menu-trigger') as HTMLButtonElement;

function openMenu(): HTMLElement {
  act(() => { trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  return byId('account-menu')!;
}

async function select(id: string): Promise<void> {
  await act(async () => {
    const item = byId(id)!;
    item.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    item.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    item.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

describe('account menu items (BK-2706 AC-01, AC-14)', () => {
  it.each([['owner'], ['admin'], ['member'], ['viewer'], [null]] as const)('lists Settings, Sign out, then Sign out everywhere and revoke tokens for role %s', (role) => {
    act(() => {
      root.render(createElement(AppSidebar, {
        workspaces: [],
        activeWorkspaceId: null,
        projects: [],
        userEmail: 'qa@example.com',
        userDisplayName: null,
        userRole: role,
        initialUnreadCount: 0,
        atcCount: null,
        runCount: null,
        bugCount: null,
      }));
    });
    const menu = openMenu();
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(el => el.textContent);
    expect(items).toEqual(['Settings', 'Sign out', 'Sign out everywhere and revoke tokens']);
    expect(byId('account-sign-out')).not.toBeNull();
    expect(byId('account-sign-out-everywhere')).not.toBeNull();
  });
});

describe('"Sign out" (BK-2706 AC-02, AC-09)', () => {
  it('posts an empty body with no confirmation, ends the client locally and goes to /login with no flash', async () => {
    openMenu();
    await select('account-sign-out');
    await settle();
    expect(byId('sign-out-everywhere-modal')).toBeNull();
    expect(requests).toEqual([{ url: '/api/v1/auth/sign-out', body: {} }]);
    expect(state.localSignOuts).toBe(1);
    expect(navigations).toEqual(['/login']);
    expect(window.sessionStorage.getItem(SIGN_OUT_FLASH_KEY)).toBeNull();
  });

  it('stays signed in with the retry error when the answer is 500 and the session is alive', async () => {
    answer = async () => json(500, { error: { message: 'The session could not be ended. Retry with the same session.' } });
    openMenu();
    await select('account-sign-out');
    await settle();
    expect(errors).toEqual([SIGN_OUT_RETRY_MESSAGE]);
    expect(navigations).toEqual([]);
    expect(state.localSignOuts).toBe(0);
  });
});

describe('"Sign out everywhere and revoke tokens" (BK-2706 AC-04 to AC-08)', () => {
  async function openConfirmation(): Promise<void> {
    openMenu();
    await select('account-sign-out-everywhere');
    await settle();
  }

  it('opens the confirmation with focus on Cancel and sends no request', async () => {
    await openConfirmation();
    expect(byId('sign-out-everywhere-modal')).not.toBeNull();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('sign-out-everywhere-cancel');
    expect(requests).toEqual([]);
  });

  it('Cancel closes the dialog, returns focus to the account trigger and sends nothing', async () => {
    await openConfirmation();
    await act(async () => { byId('sign-out-everywhere-cancel')!.click(); });
    await settle();
    expect(byId('sign-out-everywhere-modal')).toBeNull();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('account-menu-trigger');
    expect(requests).toEqual([]);
    expect(navigations).toEqual([]);
  });

  it('confirming posts revoke_pats once, stores the count and goes to /login', async () => {
    answer = async () => json(200, { revoked_pats: 3 });
    await openConfirmation();
    await act(async () => { byId('sign-out-everywhere-confirm')!.click(); });
    await settle();
    expect(requests).toEqual([{ url: '/api/v1/auth/sign-out', body: { revoke_pats: true } }]);
    expect(JSON.parse(window.sessionStorage.getItem(SIGN_OUT_FLASH_KEY)!)).toEqual({ kind: 'everywhere', revoked: 3 });
    expect(state.localSignOuts).toBe(1);
    expect(navigations).toEqual(['/login']);
  });

  it('sends one request on a double activation and locks the dialog and both menu items while it runs', async () => {
    let release: (response: Response) => void = () => {};
    answer = async () => new Promise<Response>((resolve) => { release = resolve; });
    await openConfirmation();
    await act(async () => {
      byId('sign-out-everywhere-confirm')!.click();
      byId('sign-out-everywhere-confirm')!.click();
    });
    expect(requests).toHaveLength(1);
    expect((byId('sign-out-everywhere-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(byId('sign-out-everywhere-confirm')!.textContent).toBe('Signing out…');
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(byId('sign-out-everywhere-modal')).not.toBeNull();
    openMenu();
    expect(byId('account-sign-out')!.getAttribute('data-disabled')).not.toBeNull();
    expect(byId('account-sign-out-everywhere')!.getAttribute('data-disabled')).not.toBeNull();
    await act(async () => { release(json(200, { revoked_pats: 1 })); });
    await settle();
    expect(requests).toHaveLength(1);
    expect(navigations).toEqual(['/login']);
  });

  it('closes the dialog, stays and offers a new request on a 500 with a live session', async () => {
    answer = async () => json(500, { error: { message: 'Your tokens could not be revoked. Retry with the same session.' } });
    await openConfirmation();
    await act(async () => { byId('sign-out-everywhere-confirm')!.click(); });
    await settle();
    expect(errors).toEqual([SIGN_OUT_RETRY_MESSAGE]);
    expect(byId('sign-out-everywhere-modal')).toBeNull();
    expect(navigations).toEqual([]);
    expect(window.sessionStorage.getItem(SIGN_OUT_FLASH_KEY)).toBeNull();
    openMenu();
    expect(byId('account-sign-out-everywhere')!.getAttribute('data-disabled')).toBeNull();
  });

  it('goes to /login with the could-not-confirm flash when the second pass failed after the sessions ended', async () => {
    answer = async () => json(500, { error: { message: 'Your tokens could not be revoked. Retry with the same session.' } });
    state.probe = 'ended';
    await openConfirmation();
    await act(async () => { byId('sign-out-everywhere-confirm')!.click(); });
    await settle();
    expect(errors).toEqual([]);
    expect(JSON.parse(window.sessionStorage.getItem(SIGN_OUT_FLASH_KEY)!)).toEqual({ kind: 'unconfirmed' });
    expect(navigations).toEqual(['/login']);
  });

  it('stays with the unknown-outcome message when the request and the session check both fail', async () => {
    answer = async () => { throw new TypeError('Failed to fetch'); };
    state.probe = 'unknown';
    await openConfirmation();
    await act(async () => { byId('sign-out-everywhere-confirm')!.click(); });
    await settle();
    expect(errors).toEqual(['Bunkai could not confirm whether you were signed out. Reload the page to check.']);
    expect(navigations).toEqual([]);
  });
});
