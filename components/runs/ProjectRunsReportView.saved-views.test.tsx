import type { ReportFilterState } from '@lib/runs/report-view';
import type { SavedViewItem } from '@lib/saved-views/view-model';
import type { RunReportPage } from './ProjectRunsReportView';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ProjectRunsReportView } = await import('./ProjectRunsReportView');
const { EMPTY_REPORT_FILTERS } = await import('@lib/runs/report-view');
const { reportFiltersToParams } = await import('@lib/runs/report-filter-params');

const MODULE_ID = '3f2b8c1e-9d4a-4b7e-8a61-2c5d9e0f7a13';
const ARCHIVED_MODULE_ID = '7c1d5e2f-0a3b-4c6d-9e8f-1b2a3c4d5e6f';
const PAGE: RunReportPage = {
  items: [],
  totals: { passed: 0, failed: 0, manual: 0, automated: 0 },
  scope: { has_runs: true, has_automated: true },
  next_cursor: null,
};

interface Call { method: string, url: string, body: { view_kind?: string, name?: string, state?: Record<string, string> } | null }

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let calls: Call[];
let stored: SavedViewItem[];
let refusal: { status: number, message: string } | null;
const realFetch = globalThis.fetch;

function view(name: string, state: Record<string, string>): SavedViewItem {
  return { id: `id-${name}`, project_id: 'project-1', view_kind: 'test_runs', name, state, created_at: '2026-12-28T00:00:00Z', updated_at: '2026-12-28T00:00:00Z' };
}

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:3000/projects/storefront/runs');
  calls = [];
  stored = [];
  refusal = null;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Call['body'] : null;
    calls.push({ method, url, body });
    if (!url.includes('/saved-views')) { return answer(200, PAGE); }
    if (method === 'GET') { return answer(200, { items: stored }); }
    if (refusal !== null) { return answer(refusal.status, { error: { message: refusal.message } }); }
    return answer(200, { item: view(body?.name ?? stored[0].name, body?.state ?? stored[0].state) });
  }) as typeof fetch;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = realFetch;
});

async function renderView(filters: Partial<ReportFilterState> = {}, props: Record<string, unknown> = {}) {
  const initialFilters = { ...EMPTY_REPORT_FILTERS, ...filters };
  const query = reportFiltersToParams(initialFilters).toString();
  if (query !== '') { window.history.replaceState(null, '', `/projects/storefront/runs?${query}`); }
  await act(async () => root.render(createElement(ProjectRunsReportView, {
    projectId: 'project-1',
    projectSlug: 'storefront',
    modules: [{ id: MODULE_ID, name: 'Payments' }],
    initialPage: PAGE,
    initialFilters,
    ...props,
  })));
}

function find(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

function byTestId<T extends HTMLElement>(id: string): T {
  const node = find(id);
  if (node === null) { throw new Error(`missing ${id}`); }
  return node as T;
}

async function click(id: string) {
  await act(async () => { byTestId(id).click(); });
}

async function typeInto(id: string, value: string) {
  const input = byTestId<HTMLInputElement>(id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function saveAs(name: string) {
  await click('saved-views-trigger');
  await click('saved-views-save');
  await typeInto('saved-views-name-dialog-input', name);
  await act(async () => { byTestId('saved-views-name-dialog-input').closest('form')!.requestSubmit(); });
}

async function open(item: SavedViewItem) {
  await click('saved-views-trigger');
  await click(`saved-views-item-${item.id}`);
}

const writes = () => calls.filter(call => call.method !== 'GET');
const reports = () => calls.filter(call => call.url.includes('/runs/report'));
const pressed = (id: string) => byTestId(id).getAttribute('aria-pressed');

describe('BK-3314 saving the Test Runs filters', () => {
  it('stores only the applied filters, for Test Runs, and marks the new view as active', async () => {
    await renderView({ status: ['failed'], executor: ['agent', 'ci'] });
    await saveAs('Failed automated');

    expect(writes().map(call => call.body)).toEqual([
      { view_kind: 'test_runs', name: 'Failed automated', state: { status: 'failed', executor: 'agent,ci' } },
    ]);
    expect(calls.some(call => call.url.endsWith('/saved-views?view_kind=test_runs'))).toBe(true);
    expect(byTestId('saved-views-item-id-Failed automated').getAttribute('aria-current')).toBe('true');
  });

  it('refuses to save when no filter is applied', async () => {
    await renderView();
    await click('saved-views-trigger');
    await click('saved-views-save');

    expect(find('saved-views-name-dialog')).toBeNull();
    expect(byTestId('saved-views-notice').textContent).toBe('Nothing to save: apply at least one filter first.');
    expect(writes()).toEqual([]);
  });

  it('includes a typed branch that was never entered', async () => {
    await renderView();
    await typeInto('report-filter-branch', 'release/2.4');
    await act(async () => {
      byTestId('report-filter-branch').dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    await saveAs('Release');

    expect(writes()[0]?.body?.state).toEqual({ branch: 'release/2.4' });
  });

  it('opens the menu and applies a typed branch with one click, changing nothing while the button is still pressed', async () => {
    await renderView();
    await act(async () => { byTestId('report-filter-branch').focus(); });
    await typeInto('report-filter-branch', 'release/2.4');
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => { byTestId('saved-views-trigger').dispatchEvent(press); });

    expect(press.defaultPrevented).toBe(true);
    expect(find('report-clear-filters')).toBeNull();

    await click('saved-views-trigger');
    expect(find('saved-views-panel')).not.toBeNull();
    expect(window.location.search).toBe('?branch=release%2F2.4');
    expect(document.activeElement).toBe(byTestId('saved-views-trigger'));
  });

  it('leaves a press on the name box of the dialog alone', async () => {
    await renderView({ status: ['failed'] });
    await click('saved-views-trigger');
    await click('saved-views-save');
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => { byTestId('saved-views-name-dialog-input').dispatchEvent(press); });
    expect(press.defaultPrevented).toBe(false);
  });

  it('keeps a branch of 255 characters whole', async () => {
    const branch = 'b'.repeat(255);
    await renderView({ branch });
    await saveAs('Long branch');
    expect(writes()[0]?.body?.state).toEqual({ branch });
  });

  it('shows the refusal of an inverted range in the dialog', async () => {
    refusal = { status: 422, message: 'From date is after to date.' };
    await renderView({ dateFrom: '2026-11-15', dateTo: '2026-11-01' });
    await saveAs('Inverted');

    expect(writes()[0]?.body?.state).toEqual({ from: '2026-11-15', to: '2026-11-01' });
    expect(byTestId('saved-views-name-dialog').textContent).toContain('From date is after to date.');
  });

  it('updates the active view with the filters shown now', async () => {
    const item = view('Failed', { status: 'failed' });
    stored = [item];
    await renderView();
    await open(item);
    await click('report-executor-human');
    await click('saved-views-trigger');
    await click('saved-views-update');

    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.method).toBe('PATCH');
    expect(writes()[0]?.body).toEqual({ state: { status: 'failed', executor: 'human' } });
  });
});

describe('BK-3314 applying a view', () => {
  it('replaces every control and the address, and reloads the first page once', async () => {
    const item = view('Release slice', { from: '2026-11-01', to: '2026-11-15', module: MODULE_ID, executor: 'agent,ci', branch: 'release/2.4' });
    stored = [item];
    window.history.replaceState(null, '', '/projects/storefront/runs?ref=email&status=failed&branch=main');
    await renderView();
    const entries = window.history.length;
    const before = reports().length;
    await open(item);

    expect(byTestId<HTMLInputElement>('report-filter-date-from').value).toBe('2026-11-01');
    expect(byTestId<HTMLInputElement>('report-filter-date-to').value).toBe('2026-11-15');
    expect(byTestId<HTMLSelectElement>('report-filter-module').value).toBe(MODULE_ID);
    expect(pressed('report-status-failed')).toBe('false');
    expect(pressed('report-mode-automated')).toBe('true');
    expect(byTestId<HTMLInputElement>('report-filter-branch').value).toBe('release/2.4');
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({ ref: 'email', ...item.state });
    expect(window.history.length).toBe(entries);
    expect(reports()).toHaveLength(before + 1);
    expect(reports().at(-1)?.url).toContain('branch=release%2F2.4');
    expect(reports().at(-1)?.url).not.toContain('cursor=');
  });

  it('restores a custom executor choice exactly', async () => {
    const item = view('Human and CI', { executor: 'human,ci' });
    stored = [item];
    await renderView();
    await open(item);

    expect([pressed('report-executor-human'), pressed('report-executor-agent'), pressed('report-executor-ci')]).toEqual(['true', 'false', 'true']);
    expect(byTestId('report-filter-mode').getAttribute('data-mode-state')).toBe('custom');
  });

  it('drops an archived Module, applies the rest and says so', async () => {
    const item = view('Old module', { module: ARCHIVED_MODULE_ID, status: 'failed' });
    stored = [item];
    await renderView();
    await open(item);

    expect(window.location.search).toBe('?status=failed');
    expect(byTestId('saved-views-notice').textContent).toBe('The Module filter no longer applies (the module was archived or removed). The other saved filters were applied.');
    expect(writes()).toEqual([]);
  });

  it('clears every filter, the Branch box included, when nothing in the view applies', async () => {
    const item = view('Only old module', { module: ARCHIVED_MODULE_ID });
    stored = [item];
    await renderView({ status: ['failed'], branch: 'main' });
    await open(item);

    expect(window.location.search).toBe('');
    expect(byTestId<HTMLInputElement>('report-filter-branch').value).toBe('');
    expect(byTestId('saved-views-notice').textContent).toBe('None of the saved filters still apply, so the filters were cleared.');
  });

  it('applies a branch that no run has and shows the branch empty state', async () => {
    const item = view('Ghost branch', { branch: 'ghost' });
    stored = [item];
    await renderView({}, { branchSuggestions: ['main'] });
    await open(item);

    expect(byTestId<HTMLInputElement>('report-filter-branch').value).toBe('ghost');
    expect(byTestId('report-empty-no-match').textContent).toContain('ghost');
    expect(find('saved-views-notice')).toBeNull();
  });
});

describe('BK-3314 where the control lives', () => {
  it('comes first among the actions, before Clear filters', async () => {
    await renderView({ status: ['failed'] });
    const ids = [...byTestId('report-actions').querySelectorAll('[data-testid]')].map(node => node.getAttribute('data-testid'));
    expect(ids[0]).toBe('saved-views-trigger');
    expect(ids).toContain('report-clear-filters');
  });

  it('stays available when the list failed to load', async () => {
    await renderView({}, { initialError: 'Could not load the Run report.' });
    expect(find('report-error')).not.toBeNull();
    expect(find('saved-views-trigger')).not.toBeNull();
  });
});
