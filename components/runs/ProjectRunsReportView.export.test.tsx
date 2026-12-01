import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { toast } = await import('sonner');
const { ProjectRunsReportView } = await import('./ProjectRunsReportView');

const PROJECT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const TOTALS = { passed: 0, failed: 0, manual: 0, automated: 0 };
const EMPTY_PAGE = { items: [], totals: TOTALS, scope: { has_runs: true, has_automated: true }, next_cursor: null };

const realFetch = globalThis.fetch;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let requested: string[];

beforeEach(() => {
  requested = [];
  globalThis.fetch = (async (input: string) => {
    requested.push(input);
    if (input.includes('/runs/export')) {
      return new Response('﻿Run ID\r\n', { headers: { 'content-disposition': 'attachment; filename="p-runs-20261201-000000.csv"' } });
    }
    return Response.json(EMPTY_PAGE);
  }) as unknown as typeof fetch;
  spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:export');
  spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  spyOn(toast, 'success').mockImplementation(() => 1);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = realFetch;
});

function byTestId<T extends HTMLElement>(id: string): T {
  return container.querySelector(`[data-testid="${id}"]`) as T;
}

async function renderView(canUpload = false) {
  await act(async () => root.render(createElement(ProjectRunsReportView, {
    projectId: PROJECT_ID,
    modules: [],
    branchSuggestions: ['main'],
    initialPage: EMPTY_PAGE,
    canUpload,
  })));
}

describe('BK-2717 ProjectRunsReportView export', () => {
  it('ends the filter row with Export CSV, available to every reader', async () => {
    await renderView();
    const row = byTestId('report-filters');
    const button = byTestId<HTMLButtonElement>('report-export-csv');
    expect(button.textContent).toBe('Export CSV');
    expect(row.lastElementChild?.contains(button)).toBe(true);
    expect(row.lastElementChild?.className).toBe('ml-auto');
  });

  it('applies an unconfirmed branch to both the screen and the file', async () => {
    await renderView();
    const input = byTestId<HTMLInputElement>('report-filter-branch');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  feature/new-flow ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(requested).toEqual([]);

    await act(async () => byTestId<HTMLButtonElement>('report-export-csv').click());

    const exportCall = requested.find(url => url.includes('/runs/export'));
    const reportCall = requested.find(url => url.includes('/runs/report'));
    expect(exportCall).toBe(`/api/v1/projects/${PROJECT_ID}/runs/export?branch=feature%2Fnew-flow`);
    expect(reportCall).toContain('branch=feature%2Fnew-flow');
  });

  it('leaves the other filters usable while the file is prepared', async () => {
    let release: (response: Response) => void = () => {};
    globalThis.fetch = (async (input: string) => {
      requested.push(input);
      if (input.includes('/runs/export')) {
        return new Promise<Response>((resolve) => { release = resolve; });
      }
      return Response.json(EMPTY_PAGE);
    }) as unknown as typeof fetch;
    await renderView();
    await act(async () => byTestId<HTMLButtonElement>('report-export-csv').click());
    expect(byTestId<HTMLButtonElement>('report-export-csv').disabled).toBe(true);
    await act(async () => byTestId<HTMLButtonElement>('report-status-failed').click());
    expect(requested.some(url => url.includes('/runs/report') && url.includes('status=failed'))).toBe(true);
    await act(async () => release(new Response('﻿Run ID\r\n')));
    expect(byTestId<HTMLButtonElement>('report-export-csv').disabled).toBe(false);
  });
});
