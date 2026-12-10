import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const workbench = { tests: [], environments: [], canCreate: true, readOnly: false };
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({ useWorkbench: () => workbench }));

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
    projectSlug: 'storefront',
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
    const actions = byTestId('report-actions');
    const button = byTestId<HTMLButtonElement>('report-export-csv');
    expect(button.textContent).toBe('Export CSV');
    expect(row.lastElementChild).toBe(actions);
    expect(actions.lastElementChild).toBe(button);
    expect(actions.classList.contains('ml-auto')).toBe(true);
  });

  it('keeps Export CSV right after Upload CI results, at the right end of the row', async () => {
    await renderView(true);
    const actions = byTestId('report-actions');
    expect(byTestId('report-filters').lastElementChild).toBe(actions);
    expect(actions.children).toHaveLength(2);
    expect(actions.lastElementChild).toBe(byTestId('report-export-csv'));
    expect(actions.classList.contains('ml-auto')).toBe(true);
  });

  it('keeps Clear filters, Upload and Export together at the right end once a filter is applied', async () => {
    await renderView(true);
    await act(async () => byTestId<HTMLButtonElement>('report-status-failed').click());
    const actions = byTestId('report-actions');
    expect(actions.children).toHaveLength(3);
    expect(actions.firstElementChild).toBe(byTestId('report-clear-filters'));
    expect(actions.lastElementChild).toBe(byTestId('report-export-csv'));
    expect(actions.classList.contains('ml-auto')).toBe(true);
  });

  it('does not take focus from the branch input when pressed, so the press always lands', async () => {
    await renderView();
    const pressed = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    byTestId('report-export-csv').dispatchEvent(pressed);
    expect(pressed.defaultPrevented).toBe(true);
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
