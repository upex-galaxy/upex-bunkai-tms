import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WORKBENCH = { tree: [], projectSlug: 'storefront' };
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({ useWorkbench: () => WORKBENCH }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ProjectCoverageView } = await import('./ProjectCoverageView');

const PAYLOAD = {
  kpis: { ac_total: 2, ac_bound: 1, ac_executed: 1, modules_total: 1, modules_fully_covered: 0 },
  modules: [{ module_id: 'm1', module_name: 'Checkout', ac_total: 2, ac_uncovered: 1, ac_not_run: 0, ac_executed: 1, status: 'uncovered' as const }],
  no_coverage: [],
};

describe('bK-2786 — the Coverage table never widens the page', () => {
  test('the visually hidden Trace header stays inside the table scroll container', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(createElement(ProjectCoverageView, { initialPayload: PAYLOAD })); });

    const label = [...container.querySelectorAll('th .sr-only')].find(el => el.textContent === 'Traceability');
    expect(label).toBeDefined();
    const scroller = label!.closest('.overflow-x-auto');
    expect(scroller).not.toBeNull();
    expect(scroller!.classList.contains('relative')).toBe(true);

    await act(async () => { root.unmount(); });
  });
});
