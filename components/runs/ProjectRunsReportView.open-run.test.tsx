import type { RunReportItem } from './ProjectRunsReportView';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const workbench = { tests: [], environments: [], canCreate: true, readOnly: false };
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({ useWorkbench: () => workbench }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ProjectRunsReportView } = await import('./ProjectRunsReportView');

function run(id: string, status: RunReportItem['status'], startedAt: string): RunReportItem {
  return {
    id,
    test_id: 'test-1',
    test_title: 'Checkout regression',
    module_id: null,
    module_name: null,
    environment_id: 'environment-1',
    environment_name: 'Staging',
    executor_mode: 'human',
    status,
    started_at: startedAt,
    finished_at: status === 'running' ? null : startedAt,
  };
}

const FAILED = run('0f3a9c21-7d44-4b10-9a55-6c2e1b8d0f77', 'failed', '2026-12-10T09:05:33.000Z');
const RUNNING = run('bbbbbbbb-0000-4000-8000-000000000002', 'running', '2026-12-10T10:00:00.000Z');
const TOTALS = { passed: 0, failed: 1, manual: 1, automated: 0 };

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
});

async function renderView(projectSlug: string) {
  await act(async () => root.render(createElement(ProjectRunsReportView, {
    projectId: 'project-1',
    projectSlug,
    modules: [],
    initialPage: { items: [FAILED, RUNNING], totals: TOTALS, scope: { has_runs: true, has_automated: false }, next_cursor: null },
  })));
}

function link(id: string): HTMLAnchorElement | null {
  return container.querySelector(`[data-testid="report-row-open-${id}"]`);
}

describe('BK-2543 ProjectRunsReportView opens a past Run', () => {
  it('links the Test title to the Run of its own row, not to the Test', async () => {
    await renderView('storefront');
    expect(link(FAILED.id)?.getAttribute('href')).toBe(`/projects/storefront/runs/${FAILED.id}`);
    expect(link(FAILED.id)?.textContent).toBe('Checkout regression');
  });

  it('links a running Run too', async () => {
    await renderView('storefront');
    expect(link(RUNNING.id)?.getAttribute('href')).toBe(`/projects/storefront/runs/${RUNNING.id}`);
  });

  it('names each link by Test, outcome and start', async () => {
    await renderView('storefront');
    expect(link(FAILED.id)?.getAttribute('aria-label')).toBe('Open run of Checkout regression, Failed, started 2026-12-10 09:05:33');
    expect(link(RUNNING.id)?.getAttribute('aria-label')).toBe('Open run of Checkout regression, Running, started 2026-12-10 10:00:00');
  });

  it('shows the title as plain text when there is no project slug', async () => {
    await renderView('');
    expect(link(FAILED.id)).toBeNull();
    expect(container.querySelector(`[data-testid="report-row-${FAILED.id}"]`)?.textContent).toContain('Checkout regression');
  });

  it('leaves the Run identifier cell as plain text', async () => {
    await renderView('storefront');
    expect(container.querySelectorAll(`[data-testid="report-row-${FAILED.id}"] a`)).toHaveLength(1);
  });
});
