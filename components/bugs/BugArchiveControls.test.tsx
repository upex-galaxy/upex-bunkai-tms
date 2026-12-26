import type { BugDetailViewProps } from '@components/bugs/BugDetailView';
import type { WorkspaceBugItem, WorkspaceBugsPage } from '@lib/bugs/workspace-bugs-constants';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let refreshes = 0;
const toasts: string[] = [];
const ROUTER = { push: () => {}, refresh: () => { refreshes += 1; }, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
void mock.module('sonner', () => ({ toast: { success: (text: string) => { toasts.push(text); }, error: () => {} } }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { BugDetailView } = await import('@components/bugs/BugDetailView');
const { WorkspaceBugsPageHeader, WorkspaceBugsView } = await import('@components/bugs/WorkspaceBugsView');

const realFetch = globalThis.fetch;
const calls: string[] = [];
let reply: { status: number, body: unknown } = { status: 200, body: {} };
let unmount: (() => void) | null = null;

beforeEach(() => {
  refreshes = 0;
  toasts.length = 0;
  calls.length = 0;
  reply = { status: 200, body: { changed: true, bug: { module: { archived_at: null } } } };
  globalThis.fetch = (async (url: string) => {
    calls.push(url);
    if (url.includes('/workspaces/')) { return new Response(JSON.stringify(page([archivedBug('next')]))); }
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  unmount?.();
  unmount = null;
  globalThis.fetch = realFetch;
  document.body.innerHTML = '';
});

type Node = Parameters<ReturnType<typeof createRoot>['render']>[0];

async function mount(node: Node) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  unmount = () => act(() => root.unmount());
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string) => act(async () => { byId(id)!.click(); });

const ARCHIVED_AT = '2026-12-26T10:05:00+00:00';

function detail(archivedAt: string | null, canCorrect = true): BugDetailViewProps {
  return {
    bug: {
      id: 'b1000000-0000-4000-8000-000000000001',
      title: 'Test defect - ignore',
      severity: 'P2',
      status: 'open',
      description: null,
      steps_to_reproduce: 'Open the cart',
      evidence_urls: ['https://example.com/a.png'],
      assignee_user_id: 'u2',
      content_version: 1,
      created_by: 'u1',
      created_at: '2026-12-20T10:00:00+00:00',
      archived_at: archivedAt,
      archived_by: archivedAt === null ? null : 'u1',
      module: null,
      origin: null,
    },
    assigneeEmail: 'dev@example.com',
    reporterEmail: 'qa@example.com',
    archiverEmail: archivedAt === null ? null : 'qa@example.com',
    projectSlug: 'checkout',
    canCorrect,
  };
}

describe('BK-3309 archive on the defect page', () => {
  test('confirming archives once, says where to restore from and refreshes', async () => {
    await mount(createElement(BugDetailView, detail(null)));
    await click('bug-detail-archive');
    expect(document.activeElement).toBe(byId('archive-bug-cancel'));
    await click('archive-bug-confirm');
    expect(calls).toEqual(['/api/v1/bugs/b1000000-0000-4000-8000-000000000001/archive']);
    expect(toasts).toEqual(['Archived “Test defect - ignore”. Restore it from Bug Reports > Archived any time.']);
    expect(refreshes).toBe(1);
    expect(byId('archive-bug-modal')).toBeNull();
  });

  test('Escape closes the dialog and sends nothing', async () => {
    await mount(createElement(BugDetailView, detail(null)));
    await click('bug-detail-archive');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(byId('archive-bug-modal')).toBeNull();
    expect(calls).toEqual([]);
  });

  test('a refusal stays in the dialog and offers a retry', async () => {
    reply = { status: 403, body: {} };
    await mount(createElement(BugDetailView, detail(null)));
    await click('bug-detail-archive');
    await click('archive-bug-confirm');
    expect(byId('archive-bug-error')!.textContent).toContain('You do not have permission');
    expect(byId('archive-bug-confirm')!.textContent).toBe('Retry archive');
    expect(refreshes).toBe(0);
  });

  test('an archived defect shows who, when and Restore, and no edit control', async () => {
    await mount(createElement(BugDetailView, detail(ARCHIVED_AT)));
    expect(byId('bug-archived-banner-detail')!.textContent).toContain('Archived by qa@example.com on 2026-12-26 10:05.');
    expect(byId('bug-detail-archived-tag')).not.toBeNull();
    expect(byId('bug-detail-archive')).toBeNull();
    expect([...document.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Restore']);
    await click('bug-detail-restore');
    expect(calls).toEqual(['/api/v1/bugs/b1000000-0000-4000-8000-000000000001/restore']);
    expect(refreshes).toBe(1);
  });

  test('a reader who cannot write gets the banner and no button at all', async () => {
    await mount(createElement(BugDetailView, detail(ARCHIVED_AT, false)));
    expect(byId('bug-archived-banner')).not.toBeNull();
    expect(document.querySelectorAll('button')).toHaveLength(0);
  });
});

function archivedBug(id: string, overrides: Partial<WorkspaceBugItem> = {}): WorkspaceBugItem {
  return {
    id,
    workspace_id: 'w1',
    project_id: 'p1',
    project_slug: 'checkout',
    project_name: 'Checkout',
    module: { id: 'm1', name: 'Cart', path: 'Cart' },
    run_id: null,
    title: `Defect ${id}`,
    severity: 'P2',
    status: 'open',
    assignee_user_id: null,
    assignee: null,
    created_at: '2026-12-20T10:00:00+00:00',
    archived_at: ARCHIVED_AT,
    archived_by: 'u1',
    archiver: { user_id: 'u1', email: 'qa@example.com' },
    ...overrides,
  };
}

function page(data: WorkspaceBugItem[], nextCursor: string | null = null): WorkspaceBugsPage {
  return {
    data,
    aggregates: {
      by_severity: { P1: 0, P2: data.length, P3: 0, P4: 0 },
      by_status: { open: data.length, in_progress: 0, resolved: 0, closed: 0 },
    },
    next_cursor: nextCursor,
    workspace_bug_count: data.length,
  };
}

function archivedView(data: WorkspaceBugItem[], extra: { canWrite?: boolean, readOnlyProjectSlugs?: string[], next_cursor?: string } = {}) {
  return createElement(WorkspaceBugsView, {
    workspaceId: 'w1',
    projects: [{ id: 'p1', name: 'Checkout' }],
    view: 'archived',
    canWrite: extra.canWrite ?? true,
    readOnlyProjectSlugs: extra.readOnlyProjectSlugs ?? [],
    initialPage: page(data, extra.next_cursor ?? null),
  });
}

describe('BK-3309 Archived view of /bugs', () => {
  test('each row says who archived it and when', async () => {
    await mount(archivedView([archivedBug('a'), archivedBug('b')]));
    expect(byId('workspace-bugs-archived-by-a')!.textContent).toBe('qa@example.com');
    expect(byId('workspace-bugs-archived-at-a')!.textContent).toBe('2026-12-26 10:05');
    expect(byId('workspace-bugs-count-label')!.textContent).toBe('2 archived defects in this workspace');
  });

  test('restoring a row removes it, lowers the counts and keeps the other one', async () => {
    await mount(archivedView([archivedBug('a'), archivedBug('b')]));
    await click('workspace-bugs-restore-a');
    expect(calls).toEqual(['/api/v1/bugs/a/restore']);
    expect(byId('workspace-bugs-row-a')).toBeNull();
    expect(byId('workspace-bugs-row-b')).not.toBeNull();
    expect(byId('workspace-bugs-count-label')!.textContent).toBe('1 archived defect in this workspace');
    expect(byId('workspace-bugs-table-foot')!.textContent).toBe('All 1 defect shown, most severe first.');
  });

  test('restoring the last one leaves "No archived defects"', async () => {
    await mount(archivedView([archivedBug('a')]));
    await click('workspace-bugs-restore-a');
    expect(byId('workspace-bugs-empty')!.textContent).toContain('No archived defects');
  });

  test('restoring the last loaded row reads the next ones', async () => {
    await mount(archivedView([archivedBug('a')], { next_cursor: 'c1' }));
    await click('workspace-bugs-restore-a');
    expect(calls.at(-1)).toStartWith('/api/v1/workspaces/w1/bugs/archived?');
    expect(byId('workspace-bugs-row-next')).not.toBeNull();
  });

  test('a filter asks the archived read', async () => {
    await mount(archivedView([archivedBug('a')]));
    await click('workspace-bugs-filter-severity-P2');
    expect(calls.at(-1)).toStartWith('/api/v1/workspaces/w1/bugs/archived?');
    expect(calls.at(-1)).toContain('severity=P2');
  });

  test('a Viewer and a read-only Project get no Restore', async () => {
    await mount(archivedView([archivedBug('a')], { canWrite: false }));
    expect(byId('workspace-bugs-restore-a')).toBeNull();
    unmount?.();
    await mount(archivedView([archivedBug('a')], { readOnlyProjectSlugs: ['checkout'] }));
    expect(byId('workspace-bugs-restore-a')).toBeNull();
    expect(byId('workspace-bugs-row-a')!.textContent).toContain('This project is read-only.');
  });

  test('the switch marks the current view and carries it in the address', async () => {
    await mount(createElement(WorkspaceBugsPageHeader, { view: 'archived' }));
    expect(byId('workspace-bugs-view-archived')!.getAttribute('aria-current')).toBe('page');
    expect(byId('workspace-bugs-view-archived')!.getAttribute('href')).toBe('/bugs?view=archived');
    expect(byId('workspace-bugs-view-active')!.getAttribute('href')).toBe('/bugs');
  });
});
