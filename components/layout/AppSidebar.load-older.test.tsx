import type { NotificationRpcRow } from '@app/api/v1/workspaces/[id]/notifications/response';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await GlobalRegistrator.unregister();
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROUTER = { push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const AUTH = { signOut: async () => {} };
const CHAT = { open: false, unread: 0, focusMessageId: null, toggle: () => {}, close: () => {}, setUnread: () => {}, openOnMessage: () => {}, clearFocus: () => {} };

type ChangeHandler = (payload: { new: Record<string, unknown> }) => void;
const handlers: ChangeHandler[] = [];
let statusCallback: ((status: string) => void) | null = null;
const FAKE_CHANNEL = {
  on: (_type: string, _config: unknown, handler: ChangeHandler) => {
    handlers.push(handler);
    return FAKE_CHANNEL;
  },
};
const FAKE_SUPABASE = {
  channel: () => FAKE_CHANNEL,
  realtime: { setAuth: () => {} },
  removeChannel: async () => {},
};

void mock.module('next/navigation', () => ({ useRouter: () => ROUTER, usePathname: () => '/home', useSearchParams: () => new URLSearchParams() }));
void mock.module('@components/providers/auth-context', () => ({ useAuth: () => AUTH }));
void mock.module('@components/chat/ChatProvider', () => ({ useChat: () => CHAT }));
void mock.module('@lib/supabase/client', () => ({ createClient: () => FAKE_SUPABASE }));
void mock.module('@lib/supabase/realtime-auth', () => ({
  subscribeWithUserAuth: ({ callback }: { callback?: (status: string) => void }) => {
    statusCallback = callback ?? null;
    return () => {};
  },
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { AppSidebar } = await import('./AppSidebar');

const WORKSPACE = { id: 'ws-1', name: 'Kata Labs', slug: 'kata-labs', role: 'member' };
const OTHER = { id: 'ws-2', name: 'Orbit QA', slug: 'orbit-qa', role: 'member' };

function row(n: number, workspace = 'ws-1'): NotificationRpcRow {
  return {
    id: `${workspace}-n${n}`,
    workspace_id: workspace,
    event_type: 'bug.assigned',
    entity_type: 'bug',
    entity_id: `bug-${n}`,
    payload: { title: `Bug ${n}` },
    read_at: null,
    created_at: new Date(Date.UTC(2026, 11, 9, 12, 0, 0) - n * 60_000).toISOString(),
    entity_available: true,
  };
}

const range = (from: number, to: number, workspace = 'ws-1') => Array.from({ length: to - from + 1 }, (_, i) => row(from + i, workspace));

interface Page { items: NotificationRpcRow[], next_cursor: string | null, unread_count?: number }
let inbox: Record<string, Page>;
let requests: string[];
let failNext: boolean;
let gate: Promise<void> | null;
let failCursor: string | null;

const realFetch = globalThis.fetch;

beforeEach(() => {
  handlers.length = 0;
  statusCallback = null;
  requests = [];
  failNext = false;
  gate = null;
  failCursor = null;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    if (gate !== null && url.includes('cursor=')) { await gate; }
    if (failCursor !== null && url.includes(`cursor=${failCursor}`)) {
      return new Response(JSON.stringify({ error: { message: 'Server unavailable.' } }), { status: 500 });
    }
    if (failNext) {
      failNext = false;
      return new Response(JSON.stringify({ error: { message: 'Server unavailable.' } }), { status: 500 });
    }
    const key = new URL(url, 'http://localhost').searchParams.get('cursor') ?? `first:${url.split('/')[4]}`;
    const page = inbox[key] ?? { items: [], next_cursor: null };
    return new Response(JSON.stringify({ unread_count: page.unread_count ?? 40, ...page }), { status: 200 });
  }) as typeof fetch;
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
});

function renderSidebar(activeWorkspaceId = 'ws-1') {
  act(() => {
    root.render(createElement(AppSidebar, {
      workspaces: [WORKSPACE, OTHER],
      activeWorkspaceId,
      projects: [],
      userEmail: 'qa@example.com',
      userDisplayName: null,
      userRole: 'member',
      initialUnreadCount: 40,
      atcCount: null,
      runCount: null,
      bugCount: null,
    } as never));
  });
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = async (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const rowTexts = () => Array.from(document.querySelectorAll('[data-testid="notificationRow"]')).map(r => r.textContent ?? '');
const timesListed = (title: string) => rowTexts().filter(t => t.includes(`: ${title}`)).length;
const unreadDots = () => document.querySelectorAll('[data-testid="notificationRow"][aria-label$=", unread"]').length;

async function openPanel() {
  await act(async () => { byId('notifications_bell')!.click(); });
  await settle();
}

async function clickLoadOlder() {
  await act(async () => { byId('notifications_load_older')!.click(); });
  await settle();
}

const listedText = () => byId('notifications_list')?.textContent ?? '';

describe('BK-3102 AppSidebar load older notifications', () => {
  it('lists 30, appends the next 30 once each, then ends with the foot line', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: 'c2' },
      'c2': { items: range(61, 70), next_cursor: null },
    };
    renderSidebar();
    await openPanel();
    expect(listedText()).toContain('Bug 30');
    expect(listedText()).not.toContain('Bug 31');
    await clickLoadOlder();
    expect(listedText()).toContain('Bug 60');
    expect(byId('notifications_older_status')!.textContent).toBe('30 older notifications loaded');
    expect(byId('notifications_load_older')).not.toBeNull();
    await clickLoadOlder();
    expect(listedText()).toContain('Bug 70');
    expect(byId('notifications_load_older')).toBeNull();
    expect(byId('notifications_foot')!.textContent).toBe('70 notifications · end of the last 90 days');
    expect(byId('notifications_older_status')!.textContent).toBe('10 older notifications loaded');
    expect(document.activeElement).toBe(byId('notifications_foot'));
    expect(requests.some(url => url.includes('cursor=c1'))).toBe(true);
    expect(requests.every(url => !url.includes('read'))).toBe(true);
  });

  it('keeps the unread count while loading older pages', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: null },
    };
    renderSidebar();
    await openPanel();
    const before = byId('notifications_summary')!.textContent;
    await clickLoadOlder();
    expect(byId('notifications_summary')!.textContent).toBe(before);
    expect(before).toBe('40 unread');
  });

  it('sends one request on a double activation', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: null },
    };
    renderSidebar();
    await openPanel();
    let release: () => void = () => {};
    gate = new Promise((resolve) => { release = resolve; });
    await act(async () => {
      const button = byId('notifications_load_older')!;
      button.click();
      button.click();
    });
    expect(requests.filter(url => url.includes('cursor=c1'))).toHaveLength(1);
    expect(byId('notifications_load_older')!.textContent).toContain('Loading…');
    expect(byId('notifications_load_older')!.getAttribute('aria-disabled')).toBe('true');
    gate = null;
    release();
    await settle();
    expect(listedText()).toContain('Bug 60');
  });

  it('keeps the rows and offers Try again inline when loading fails, then appends once', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: null },
    };
    renderSidebar();
    await openPanel();
    failNext = true;
    await clickLoadOlder();
    expect(listedText()).toContain('Bug 30');
    expect(byId('notifications_older_error')!.textContent).toBe('Server unavailable.');
    expect(byId('notifications_load_older')!.textContent).toContain('Try again');
    expect(byId('notifications_error')).toBeNull();
    await clickLoadOlder();
    expect(byId('notifications_older_error')).toBeNull();
    expect(timesListed('Bug 31')).toBe(1);
    expect(rowTexts()).toHaveLength(60);
  });

  it('keeps loaded older rows once when a new notification arrives live', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: 'c2' },
    };
    renderSidebar();
    await openPanel();
    await clickLoadOlder();
    inbox['first:ws-1'] = { items: [row(0), ...range(1, 29)], next_cursor: 'c1', unread_count: 41 };
    act(() => handlers[0]({ new: { id: 'ws-1-n0' } }));
    await settle(400);
    expect(listedText()).toContain('Bug 0');
    expect(listedText()).toContain('Bug 60');
    expect(timesListed('Bug 15')).toBe(1);
    expect(rowTexts()).toHaveLength(61);
    expect(byId('notifications_load_older')).not.toBeNull();
    expect(byId('notifications_summary')!.textContent).toBe('41 unread');
  });

  it('patches the read state of an older row from a realtime update and keeps the list', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: 'c2' },
    };
    renderSidebar();
    await openPanel();
    await clickLoadOlder();
    const unreadBefore = unreadDots();
    expect(unreadBefore).toBe(60);
    act(() => handlers[1]({ new: { id: 'ws-1-n40', read_at: '2026-12-09T13:00:00.000Z' } }));
    await settle(400);
    expect(listedText()).toContain('Bug 60');
    expect(rowTexts()).toHaveLength(60);
    expect(unreadDots()).toBe(59);
  });

  it('resets to the newest 30 when more than 30 new rows arrive while older are loaded', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: 'c2' },
    };
    renderSidebar();
    await openPanel();
    await clickLoadOlder();
    inbox['first:ws-1'] = { items: range(101, 130), next_cursor: 'c9' };
    inbox.c9 = { items: range(131, 160), next_cursor: null };
    act(() => handlers[0]({ new: { id: 'ws-1-n101' } }));
    await settle(400);
    expect(listedText()).toContain('Bug 130');
    expect(listedText()).not.toContain('Bug 60');
    expect(byId('notifications_load_older')).not.toBeNull();
    await clickLoadOlder();
    expect(listedText()).toContain('Bug 160');
  });

  it('keeps every loaded row after a reconnect', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: 'c2' },
    };
    renderSidebar();
    await openPanel();
    await clickLoadOlder();
    act(() => { statusCallback?.('CLOSED'); });
    act(() => { statusCallback?.('SUBSCRIBED'); });
    await settle(400);
    expect(listedText()).toContain('Bug 60');
    expect(timesListed('Bug 45')).toBe(1);
    expect(rowTexts()).toHaveLength(60);
    expect(byId('notifications_load_older')).not.toBeNull();
  });

  it('starts at the newest 30 after the panel is closed and reopened', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: 'c2' },
    };
    renderSidebar();
    await openPanel();
    await clickLoadOlder();
    await act(async () => { byId('notifications_bell')!.click(); });
    await settle();
    await openPanel();
    expect(listedText()).toContain('Bug 30');
    expect(listedText()).not.toContain('Bug 31');
    await clickLoadOlder();
    expect(listedText()).toContain('Bug 60');
  });

  it('drops an older page that lands after the panel is closed', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: null },
    };
    renderSidebar();
    await openPanel();
    let release: () => void = () => {};
    gate = new Promise((resolve) => { release = resolve; });
    await act(async () => { byId('notifications_load_older')!.click(); });
    await act(async () => { byId('notifications_bell')!.click(); });
    gate = null;
    release();
    await settle();
    await openPanel();
    expect(listedText()).toContain('Bug 30');
    expect(listedText()).not.toContain('Bug 31');
  });

  it('drops an older page that lands after a workspace switch', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'first:ws-2': { items: range(1, 30, 'ws-2'), next_cursor: null },
      'c1': { items: range(31, 60), next_cursor: null },
    };
    renderSidebar();
    await openPanel();
    let release: () => void = () => {};
    gate = new Promise((resolve) => { release = resolve; });
    await act(async () => { byId('notifications_load_older')!.click(); });
    renderSidebar('ws-2');
    gate = null;
    release();
    await settle();
    await openPanel();
    expect(listedText()).not.toContain('Bug 31');
    expect(byId('notifications_load_older')).toBeNull();
    expect(rowTexts()).toHaveLength(30);
  });

  it('drops an older page that lands after Mark all as read and ignores Load older meanwhile', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: null },
    };
    renderSidebar();
    await openPanel();
    let release: () => void = () => {};
    gate = new Promise((resolve) => { release = resolve; });
    await act(async () => { byId('notifications_load_older')!.click(); });
    await act(async () => { byId('notifications_mark_all_read')!.click(); });
    await settle();
    gate = null;
    release();
    await settle();
    expect(rowTexts()).toHaveLength(30);
    expect(unreadDots()).toBe(0);
    expect(byId('notifications_summary')!.textContent).toBe('All caught up');
    expect(byId('notifications_load_older')).not.toBeNull();
  });

  it('still merges the newest page and the unread count when a reconnect walk page fails', async () => {
    inbox = {
      'first:ws-1': { items: range(1, 30), next_cursor: 'c1' },
      'c1': { items: range(31, 60), next_cursor: 'c2' },
    };
    renderSidebar();
    await openPanel();
    await clickLoadOlder();
    inbox['first:ws-1'] = { items: [row(0), ...range(1, 29)], next_cursor: 'c1', unread_count: 41 };
    failCursor = 'c1';
    act(() => { statusCallback?.('CLOSED'); });
    act(() => { statusCallback?.('SUBSCRIBED'); });
    await settle(400);
    expect(rowTexts()).toHaveLength(61);
    expect(listedText()).toContain('Bug 0');
    expect(listedText()).toContain('Bug 60');
    expect(byId('notifications_summary')!.textContent).toBe('41 unread');
  });
});
