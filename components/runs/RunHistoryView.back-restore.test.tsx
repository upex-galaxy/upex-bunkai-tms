import type { RunHistoryItem } from './RunHistoryView';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, describe, expect, it, mock } from 'bun:test';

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

const OLD_RUN: RunHistoryItem = {
  id: '0f3a9c21-7d44-4b10-9a55-6c2e1b8d0f77',
  status: 'failed',
  environment_id: 'environment-1',
  environment_name: 'Staging',
  executor_mode: 'ci',
  started_at: '2026-12-10T09:05:33.000Z',
  finished_at: '2026-12-10T09:07:00.000Z',
};
const NEW_RUN: RunHistoryItem = { ...OLD_RUN, id: 'bbbbbbbb-0000-4000-8000-000000000002', started_at: '2026-12-11T09:05:00.000Z' };
const page = (items: RunHistoryItem[]) => ({ items, totals: { passed: 0, failed: items.length, aborted: 0 }, flakiness: { sample: 1, flips: 0, aborted_skipped: 0 }, next_cursor: null });

const requests: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => {
  requests.push(url);
  return new Response(JSON.stringify(page([NEW_RUN, OLD_RUN])), { status: 200 });
}) as unknown as typeof fetch;
afterAll(() => { globalThis.fetch = realFetch; });

async function mount(renderedAt: string) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(RunHistoryView, {
    testId: 'test-1',
    testTitle: 'Checkout regression',
    projectSlug: 'storefront',
    initialOutcome: 'failed' as const,
    initialPage: page([OLD_RUN]),
    renderedAt,
  })));
  return {
    rows: () => container.querySelectorAll('[data-testid^="run-history-row-"]').length,
    unmount: () => { act(() => root.unmount()); container.remove(); },
  };
}

describe('RunHistoryView restored by Back', () => {
  it('shows the server page as is the first time, then re-reads the filtered first page when the same render is mounted again', async () => {
    const first = await mount('render-1');
    expect(requests).toHaveLength(0);
    expect(first.rows()).toBe(1);
    first.unmount();

    const restored = await mount('render-1');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('outcome=failed');
    expect(restored.rows()).toBe(2);
    restored.unmount();

    const fresh = await mount('render-2');
    expect(requests).toHaveLength(1);
    fresh.unmount();
  });
});
