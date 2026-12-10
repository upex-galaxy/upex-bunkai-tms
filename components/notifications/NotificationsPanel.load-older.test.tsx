import type { NotificationRpcRow } from '@app/api/v1/workspaces/[id]/notifications/response';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { NotificationsPanel } = await import('./NotificationsPanel');

function row(n: number): NotificationRpcRow {
  return {
    id: `n${n}`,
    workspace_id: 'ws-1',
    event_type: 'bug.assigned',
    entity_type: 'bug',
    entity_id: `bug-${n}`,
    payload: { title: `Bug ${n}` },
    read_at: null,
    created_at: new Date(Date.UTC(2026, 11, 9, 12, 0, 0) - n * 60_000).toISOString(),
    entity_available: true,
  };
}

const rows = (count: number) => Array.from({ length: count }, (_, i) => row(i + 1));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let loadOlderCalls = 0;

beforeEach(() => {
  loadOlderCalls = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(overrides: Partial<Parameters<typeof NotificationsPanel>[0]> = {}) {
  act(() => {
    root.render(createElement(NotificationsPanel, {
      items: rows(30),
      unreadCount: 30,
      loading: false,
      error: null,
      markingAll: false,
      markingIds: new Set<string>(),
      hasMore: true,
      loadingOlder: false,
      olderError: null,
      olderAnnouncement: '',
      focusFoot: false,
      onLoadOlder: () => { loadOlderCalls += 1; },
      onRetry: () => {},
      onMarkAllRead: () => {},
      onRowActivate: () => {},
      onMarkOneRead: () => {},
      ...overrides,
    }));
  });
}

const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('BK-3102 NotificationsPanel load older', () => {
  it('shows the control below the rows and no foot line while more exist', () => {
    render();
    const button = byId('notifications_load_older') as HTMLButtonElement;
    expect(button.textContent).toContain('Load older notifications');
    expect(button.getAttribute('aria-disabled')).toBe('false');
    expect(byId('notifications_foot')).toBeNull();
  });

  it('calls onLoadOlder when the control is activated', () => {
    render();
    act(() => { byId('notifications_load_older')!.click(); });
    expect(loadOlderCalls).toBe(1);
  });

  it('disables the control and says Loading… while in flight', () => {
    render({ loadingOlder: true });
    const button = byId('notifications_load_older') as HTMLButtonElement;
    expect(button.textContent).toContain('Loading…');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    act(() => { button.click(); });
    expect(loadOlderCalls).toBe(0);
  });

  it('ignores the control while Mark all as read is in flight', () => {
    render({ markingAll: true });
    const button = byId('notifications_load_older')!;
    expect(button.getAttribute('aria-disabled')).toBe('true');
    act(() => { button.click(); });
    expect(loadOlderCalls).toBe(0);
  });

  it('keeps the rows, shows the inline message and Try again after a failure, not the whole-panel error', () => {
    render({ olderError: 'Could not load notifications.' });
    expect(byId('notifications_older_error')!.textContent).toBe('Could not load notifications.');
    expect(byId('notifications_older_error')!.getAttribute('role')).toBe('status');
    expect((byId('notifications_load_older') as HTMLButtonElement).textContent).toContain('Try again');
    expect(container.querySelectorAll('[data-testid="notifications_list"] > div').length).toBeGreaterThan(0);
    expect(byId('notifications_error')).toBeNull();
    expect(byId('notifications_retry')).toBeNull();
  });

  it('replaces the control with the end foot line on the last page', () => {
    render({ items: rows(70), hasMore: false });
    expect(byId('notifications_load_older')).toBeNull();
    expect(byId('notifications_foot')!.textContent).toBe('70 notifications · end of the last 90 days');
  });

  it('focuses the foot line when told to', () => {
    render({ items: rows(70), hasMore: false, focusFoot: true });
    expect(document.activeElement).toBe(byId('notifications_foot'));
  });

  it('renders the announcement in a polite live region', () => {
    render({ olderAnnouncement: '30 older notifications loaded' });
    const region = byId('notifications_older_status')!;
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.textContent).toBe('30 older notifications loaded');
  });

  it('shows neither control nor foot line in the empty state', () => {
    render({ items: [], hasMore: false, unreadCount: 0 });
    expect(byId('notifications_empty')).not.toBeNull();
    expect(byId('notifications_load_older')).toBeNull();
    expect(byId('notifications_foot')).toBeNull();
  });
});
