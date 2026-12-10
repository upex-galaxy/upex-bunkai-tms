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
const MODULES = [{ id: MODULE_ID, name: 'Payments' }];
const PAGE: RunReportPage = {
  items: [],
  totals: { passed: 0, failed: 0, manual: 0, automated: 0 },
  scope: { has_runs: true, has_automated: false },
  next_cursor: null,
};

const ROW = {
  id: 'run-1',
  test_id: 'test-1',
  test_title: 'Checkout pays by card',
  module_id: null,
  module_name: null,
  environment_id: 'environment-1',
  environment_name: 'Staging',
  executor_mode: 'human',
  status: 'failed' as const,
  started_at: '2026-11-27T12:00:00.000Z',
  finished_at: '2026-11-27T12:05:00.000Z',
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let requests: string[];
const realFetch = globalThis.fetch;

function respondWith(status: number, body: unknown) {
  globalThis.fetch = (async (input: unknown) => {
    requests.push(String(input));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:3000/projects/storefront/runs');
  requests = [];
  respondWith(200, PAGE);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = realFetch;
});

async function renderView(props: { initialFilters?: typeof EMPTY_REPORT_FILTERS } & Record<string, unknown> = {}) {
  if (props.initialFilters !== undefined) {
    const query = reportFiltersToParams(props.initialFilters).toString();
    window.history.replaceState(null, '', `/projects/storefront/runs${query ? `?${query}` : ''}`);
  }
  await act(async () => root.render(createElement(ProjectRunsReportView, {
    projectId: 'project-1',
    projectSlug: 'storefront',
    modules: MODULES,
    initialPage: PAGE,
    ...props,
  })));
}

function byTestId<T extends HTMLElement>(id: string): T {
  const node = container.querySelector<T>(`[data-testid="${id}"]`);
  if (node === null) { throw new Error(`missing ${id}`); }
  return node;
}

async function click(id: string) {
  await act(async () => { byTestId(id).click(); });
}

async function typeInto(id: string, value: string) {
  const input = byTestId<HTMLInputElement>(id);
  await act(async () => {
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const FULL = {
  dateFrom: '2026-11-01',
  dateTo: '2026-11-15',
  moduleId: MODULE_ID,
  status: ['failed', 'aborted'],
  executor: ['human'],
  branch: 'release/2.4',
};

describe('BK-2549 Test Runs filters in the address', () => {
  it('shows every restored filter as chosen on the first paint', async () => {
    await renderView({ initialFilters: FULL });

    expect(byTestId<HTMLInputElement>('report-filter-date-from').value).toBe('2026-11-01');
    expect(byTestId<HTMLInputElement>('report-filter-date-to').value).toBe('2026-11-15');
    expect(byTestId<HTMLSelectElement>('report-filter-module').value).toBe(MODULE_ID);
    expect(byTestId('report-status-failed').getAttribute('aria-pressed')).toBe('true');
    expect(byTestId('report-status-aborted').getAttribute('aria-pressed')).toBe('true');
    expect(byTestId('report-status-passed').getAttribute('aria-pressed')).toBe('false');
    expect(byTestId('report-executor-human').getAttribute('aria-pressed')).toBe('true');
    expect(byTestId<HTMLInputElement>('report-filter-branch').value).toBe('release/2.4');
    expect(byTestId('report-filter-mode').getAttribute('data-mode-state')).toBe('manual');
    expect(requests).toEqual([]);
  });

  it('shows Mode Automated for restored Agent and CI executors', async () => {
    await renderView({ initialFilters: { ...EMPTY_REPORT_FILTERS, executor: ['agent', 'ci'] } });
    expect(byTestId('report-mode-automated').getAttribute('aria-pressed')).toBe('true');
  });

  it('leaves every Mode preset unpressed for executors that match none', async () => {
    await renderView({ initialFilters: { ...EMPTY_REPORT_FILTERS, executor: ['agent'] } });
    expect(byTestId('report-filter-mode').getAttribute('data-mode-state')).toBe('custom');
    for (const mode of ['all', 'manual', 'automated']) {
      expect(byTestId(`report-mode-${mode}`).getAttribute('aria-pressed')).toBe('false');
    }
    expect(byTestId('report-executor-agent').getAttribute('aria-pressed')).toBe('true');
  });

  it('writes a filter change into the address without adding a history entry', async () => {
    const entries = window.history.length;
    await renderView();

    await click('report-status-failed');
    expect(window.location.search).toBe('?status=failed');
    await click('report-executor-human');
    await click('report-status-aborted');

    expect(new URLSearchParams(window.location.search).get('status')).toBe('failed,aborted');
    expect(new URLSearchParams(window.location.search).get('executor')).toBe('human');
    expect(window.history.length).toBe(entries);
  });

  it('writes a Branch chosen by Enter and a date into the address', async () => {
    await renderView();

    await typeInto('report-filter-branch', 'release/2.4');
    await act(async () => {
      byTestId('report-filter-branch').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await typeInto('report-filter-date-from', '2026-11-01');

    const params = new URLSearchParams(window.location.search);
    expect(params.get('branch')).toBe('release/2.4');
    expect(params.get('from')).toBe('2026-11-01');
  });

  it('keeps an unrelated parameter when filters change and when they are cleared', async () => {
    window.history.replaceState(null, '', '/projects/storefront/runs?ref=email');
    await renderView();

    await click('report-status-failed');
    expect(window.location.search).toBe('?ref=email&status=failed');

    await click('report-clear-filters');
    expect(window.location.search).toBe('?ref=email');
  });

  it('clears every filter from the address with Clear filters', async () => {
    await renderView({ initialFilters: { ...EMPTY_REPORT_FILTERS, status: ['failed'], branch: 'main' } });

    await click('report-clear-filters');

    expect(window.location.search).toBe('');
    expect(byTestId<HTMLInputElement>('report-filter-branch').value).toBe('');
    expect(requests.at(-1)).not.toContain('status=');
  });

  it('adopts the filters the address carries when the props are older (coming back)', async () => {
    window.history.replaceState(null, '', '/projects/storefront/runs?status=failed&executor=human&module=other');
    await renderView();

    expect(byTestId('report-status-failed').getAttribute('aria-pressed')).toBe('true');
    expect(byTestId('report-executor-human').getAttribute('aria-pressed')).toBe('true');
    expect(byTestId<HTMLSelectElement>('report-filter-module').value).toBe('');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('status=failed');
    expect(requests[0]).toContain('executor=human');
  });

  it('does not query on mount when the address matches the rendered list', async () => {
    await renderView({ initialFilters: { ...EMPTY_REPORT_FILTERS, status: ['failed'] } });
    expect(requests).toEqual([]);
  });

  it('queries older Runs with the restored filters', async () => {
    respondWith(200, { ...PAGE, items: [], next_cursor: null });
    await renderView({
      initialFilters: { ...EMPTY_REPORT_FILTERS, status: ['failed'], branch: 'release/2.4' },
      initialPage: { ...PAGE, items: [ROW], next_cursor: 'cursor-1' },
    });

    await click('report-load-older');

    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('status=failed');
    expect(requests[0]).toContain('branch=release%2F2.4');
    expect(requests[0]).toContain('cursor=cursor-1');
  });

  it('shows the page\'s own message for a restored inverted date range, with both dates chosen', async () => {
    respondWith(422, { error: { message: 'Request body failed validation.' } });
    await renderView({
      initialFilters: { ...EMPTY_REPORT_FILTERS, dateFrom: '2026-11-15', dateTo: '2026-11-01' },
      refetchOnMount: true,
    });

    expect(requests).toHaveLength(1);
    expect(byTestId<HTMLInputElement>('report-filter-date-from').value).toBe('2026-11-15');
    expect(byTestId<HTMLInputElement>('report-filter-date-to').value).toBe('2026-11-01');
    expect(byTestId('report-error').textContent).toContain('Request body failed validation.');
  });

  it('offers to clear the filters when a restored Branch has no Runs', async () => {
    await renderView({ initialFilters: { ...EMPTY_REPORT_FILTERS, branch: 'ghost' } });
    expect(byTestId('report-empty-no-match')).toBeTruthy();
    expect(byTestId('report-empty-no-match-clear')).toBeTruthy();
  });
});
