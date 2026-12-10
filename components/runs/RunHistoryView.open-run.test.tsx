import type { RunHistoryItem } from './RunHistoryView';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: () => {}, replace: () => {}, refresh: () => {} };
const workbench = { projectId: 'project-1' };
void mock.module('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/projects/storefront/tests/test-1/runs' }));
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({ useWorkbench: () => workbench }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { RunHistoryView } = await import('./RunHistoryView');

const RUN_ID = '0f3a9c21-7d44-4b10-9a55-6c2e1b8d0f77';
const FAILED_RUN: RunHistoryItem = {
  id: RUN_ID,
  status: 'failed',
  environment_id: 'environment-1',
  environment_name: 'Staging',
  executor_mode: 'ci',
  started_at: '2026-12-10T09:05:33.000Z',
  finished_at: '2026-12-10T09:07:00.000Z',
  commit: 'abc1234def',
  branch: 'main',
};
const OTHER_RUN: RunHistoryItem = { ...FAILED_RUN, id: 'aaaaaaaa-0000-4000-8000-000000000001', status: 'passed', started_at: '2026-12-09T09:05:00.000Z' };

const totals = { passed: 1, failed: 1, aborted: 0 };
const flakiness = { sample: 2, flips: 1, aborted_skipped: 0 };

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

async function renderView(projectSlug: string, items: RunHistoryItem[] = [FAILED_RUN, OTHER_RUN], repositoryUrl: string | null = 'https://github.com/acme/shop') {
  await act(async () => root.render(createElement(RunHistoryView, {
    testId: 'test-1',
    testTitle: 'Checkout regression',
    projectSlug,
    repositoryUrl,
    initialOutcome: null,
    initialPage: { items, totals, flakiness, next_cursor: null },
  })));
}

function byTestId<T extends HTMLElement>(id: string): T | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

describe('BK-2543 RunHistoryView opens a past Run', () => {
  it('links the 8-character Run identifier to the Run page with the full id on hover', async () => {
    await renderView('storefront');
    const link = byTestId<HTMLAnchorElement>(`run-history-open-${RUN_ID}`);
    expect(link?.getAttribute('href')).toBe(`/projects/storefront/runs/${RUN_ID}`);
    expect(link?.textContent).toBe('0f3a9c21');
    expect(link?.getAttribute('title')).toBe(RUN_ID);
  });

  it('names each link by Test, outcome and start so no two share a name', async () => {
    await renderView('storefront');
    const names = [...container.querySelectorAll('a[data-testid^="run-history-open-"]')].map(a => a.getAttribute('aria-label'));
    expect(names).toEqual([
      'Open run 0f3a9c21 of Checkout regression, Failed, started 2026-12-10 09:05:33',
      'Open run aaaaaaaa of Checkout regression, Passed, started 2026-12-09 09:05:00',
    ]);
  });

  it('contains the visible identifier in the accessible name', async () => {
    await renderView('storefront');
    const link = byTestId<HTMLAnchorElement>(`run-history-open-${RUN_ID}`);
    expect(link?.getAttribute('aria-label')).toContain(link?.textContent ?? '');
  });

  it('keeps the commit reference a separate anchor, outside the Run link', async () => {
    await renderView('storefront');
    const runLink = byTestId<HTMLAnchorElement>(`run-history-open-${RUN_ID}`);
    const commit = byTestId(`run-history-commit-${RUN_ID}`);
    expect(commit).not.toBeNull();
    expect(runLink?.contains(commit)).toBe(false);
    expect(commit?.closest('a[data-testid^="run-history-open-"]')).toBeNull();
  });

  it('puts no click handler and no link on the rest of the row', async () => {
    await renderView('storefront');
    const row = byTestId(`run-history-row-${RUN_ID}`);
    expect(row?.querySelectorAll('a[data-testid^="run-history-open-"]')).toHaveLength(1);
    expect(row?.getAttribute('onclick')).toBeNull();
    expect(row?.getAttribute('role')).toBeNull();
  });

  it('shows the identifier as plain text when the row has no project slug', async () => {
    await renderView('');
    expect(byTestId(`run-history-open-${RUN_ID}`)).toBeNull();
    expect(byTestId(`run-history-row-${RUN_ID}`)?.textContent).toContain('0f3a9c21');
  });
});
