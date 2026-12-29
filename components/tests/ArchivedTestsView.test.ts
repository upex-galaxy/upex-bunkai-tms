import type { ArchivedTestRow } from '@lib/tests/project-tests';
import type { ArchivedTestsViewProps } from './ArchivedTestsView';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { formatActivityTime } from '@lib/activity/view';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let refreshes = 0;
let revalidations = 0;
let revalidateFails = false;
const router = { push: () => {}, refresh: () => { refreshes += 1; } };
void mock.module('next/navigation', () => ({ useRouter: () => router }));
const toasts: string[] = [];
void mock.module('sonner', () => ({
  toast: { success: (message: string) => { toasts.push(message); }, error: () => {} },
}));
void mock.module('@app/(app)/atcs/actions', () => ({
  revalidateAfterArchiveChange: async () => {
    revalidations += 1;
    if (revalidateFails) { throw new Error('offline'); }
  },
}));

const { act, createElement } = await import('react');
void mock.module('next/link', () => ({
  default: ({ children, href, ...rest }: { children: never, href: string }) => createElement('a', { href, ...rest }, children),
}));

const { createRoot } = await import('react-dom/client');
const { ArchivedTestsView } = await import('./ArchivedTestsView');

const SMOKE: ArchivedTestRow = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Smoke - guest checkout',
  created_at: '2026-11-01T10:00:00+00:00',
  step_count: 3,
  tags: ['smoke'],
  automation_status: 'manual-only',
  archivedAt: '2026-12-01T09:30:00+00:00',
  archivedByLabel: 'Diego',
};
const REFUND: ArchivedTestRow = {
  ...SMOKE,
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Refund flow',
  tags: [],
  archivedAt: '2026-12-15T09:30:00+00:00',
  archivedByLabel: 'Unknown',
};

const realFetch = globalThis.fetch;
let requests: string[] = [];
let respond: () => Response | Promise<Response> = () => json({}, 500);
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function restored(changed: boolean): Response {
  return json({ test: { id: SMOKE.id, title: SMOKE.title, archived_at: null, archived_by: null, changed } });
}

async function render(overrides: Partial<ArchivedTestsViewProps> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const draw = async (props: Partial<ArchivedTestsViewProps>) => {
    await act(async () => {
      root.render(createElement(ArchivedTestsView, { projectSlug: 'checkout', rows: [REFUND, SMOKE], error: null, canRestore: true, ...props }));
    });
  };
  await draw(overrides);
  mounted.push({ container, root });
  return { container, draw };
}

function el(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

function rowIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('tbody tr')).map(tr => (tr.getAttribute('data-testid') ?? '').replace('tests-archived-row-', ''));
}

function restoreButton(container: HTMLElement, row: ArchivedTestRow): HTMLButtonElement {
  return el(container, `tests-archived-restore-${row.id}`) as HTMLButtonElement;
}

async function settle(action: () => void) {
  await act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  refreshes = 0;
  revalidations = 0;
  revalidateFails = false;
  toasts.length = 0;
  requests = [];
  respond = () => restored(true);
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${path}`);
    return respond();
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const { container, root } of mounted) {
    await act(async () => { root.unmount(); });
    container.remove();
  }
  mounted = [];
});

describe('BK-3308 the archived Tests view', () => {
  test('lists each archived Test with who, when, and a link to its page, in the order given', async () => {
    const { container } = await render();
    expect(rowIds(container)).toEqual([REFUND.id, SMOKE.id]);
    const row = el(container, `tests-archived-row-${SMOKE.id}`) as HTMLElement;
    expect(el(row, 'tests-archived-by')?.textContent).toBe('Diego');
    expect(el(row, 'tests-archived-at')?.textContent).toBe(formatActivityTime(SMOKE.archivedAt));
    expect(el(row, `tests-archived-open-${SMOKE.id}`)?.getAttribute('href')).toBe(`/projects/checkout/tests/${SMOKE.id}`);
    expect(row.querySelector('.status-chip')?.textContent).toBe('Archived');
    expect(el(container, 'tests-archived-count')?.textContent).toBe('2 archived Tests');
  });

  test('wraps the header strip and never shrinks it, so the view choice stays whole (BK-3538)', async () => {
    const { container } = await render();
    const strip = el(container, 'tests-list-view-toggle')?.parentElement;
    expect(strip?.classList.contains('flex-wrap')).toBe(true);
    expect(strip?.classList.contains('shrink-0')).toBe(true);
  });

  test('folds every column but Restore under the name while the explorer squeezes the table (BK-3538)', async () => {
    const { container } = await render();
    const folds = (node: Element) => ['hidden', 'sm:table-cell', 'md:max-xl:hidden'].every(name => node.classList.contains(name));
    const headers = Array.from(container.querySelectorAll('thead th'));
    const cells = Array.from((el(container, `tests-archived-row-${SMOKE.id}`) as HTMLElement).children);

    expect(headers.map(th => [th.textContent, folds(th)])).toEqual([
      ['Name', false],
      ['Chain', true],
      ['Tags', true],
      ['Archived', true],
      ['Restore', false],
    ]);
    expect(cells.map(folds)).toEqual([false, true, true, true, false]);
    expect(cells[4].contains(restoreButton(container, SMOKE))).toBe(true);

    const foldedLine = el(cells[0] as HTMLElement, 'tests-archived-by-compact')?.parentElement?.parentElement;
    expect(foldedLine?.classList.contains('sm:hidden')).toBe(true);
    expect(foldedLine?.classList.contains('md:max-xl:flex')).toBe(true);
    expect(foldedLine?.textContent).toContain('3 ATCs');
    expect(foldedLine?.textContent).toContain('smoke');
    expect(foldedLine?.textContent).toContain('Diego');
  });

  test('marks Archived as the current choice and offers Active, with no filter, sort or selection', async () => {
    const { container } = await render();
    expect(el(container, 'tests-list-view-archived')?.getAttribute('aria-current')).toBe('page');
    expect(el(container, 'tests-list-view-active')?.getAttribute('aria-current')).toBeNull();
    expect(el(container, 'tests-list-view-active')?.getAttribute('href')).toBe('/projects/checkout/tests');
    expect(container.querySelector('input[type="checkbox"], [aria-sort], [data-testid="tests-automation-filter"]')).toBeNull();
  });

  test('a reader sees the rows and no Restore', async () => {
    const { container } = await render({ canRestore: false });
    expect(rowIds(container)).toHaveLength(2);
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });

  test('a restore names the Test, drops the row at once and re-reads the project', async () => {
    const { container } = await render();
    await settle(() => { restoreButton(container, SMOKE).click(); });
    expect(requests).toEqual([`POST /api/v1/tests/${SMOKE.id}/restore`]);
    expect(rowIds(container)).toEqual([REFUND.id]);
    expect(el(container, 'tests-archived-count')?.textContent).toBe('1 archived Test');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('Restored “Smoke - guest checkout”');
    expect([revalidations, refreshes]).toEqual([1, 1]);
  });

  test('a failed revalidate does not turn a done restore into a failure', async () => {
    revalidateFails = true;
    const { container } = await render();
    await settle(() => { restoreButton(container, SMOKE).click(); });
    expect(rowIds(container)).toEqual([REFUND.id]);
    expect(el(container, 'tests-archived-restore-error')).toBeNull();
    expect(refreshes).toBe(1);
  });

  test('a Test someone else restored first leaves without an error', async () => {
    respond = () => restored(false);
    const { container } = await render();
    await settle(() => { restoreButton(container, SMOKE).click(); });
    expect(rowIds(container)).toEqual([REFUND.id]);
    expect(el(container, 'tests-archived-restore-error')).toBeNull();
    expect(toasts).toEqual(['“Smoke - guest checkout” was already active. Nothing changed.']);
  });

  test('a failed restore keeps the row, says why and retries from the same button', async () => {
    respond = () => json({ error: { code: 'internal_error', message: 'database unavailable' } }, 500);
    const { container } = await render();
    await settle(() => { restoreButton(container, SMOKE).click(); });
    const error = el(el(container, `tests-archived-row-${SMOKE.id}`) as HTMLElement, 'tests-archived-restore-error');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(error?.textContent).toContain('Could not restore this Test. Nothing changed.');
    expect(error?.textContent).toContain('database unavailable');
    expect(restoreButton(container, SMOKE).textContent).toBe('Retry');
    expect(restoreButton(container, SMOKE).disabled).toBe(false);
    expect([toasts.length, refreshes]).toEqual([0, 0]);

    respond = () => restored(true);
    await settle(() => { restoreButton(container, SMOKE).click(); });
    expect(rowIds(container)).toEqual([REFUND.id]);
    expect(toasts).toHaveLength(1);
  });

  test('two quick clicks send one restore', async () => {
    let answer: (response: Response) => void = () => {};
    respond = async () => new Promise<Response>((resolve) => { answer = resolve; });
    const { container } = await render();
    await settle(() => {
      restoreButton(container, SMOKE).click();
      restoreButton(container, SMOKE).click();
    });
    expect(requests).toHaveLength(1);
    expect(restoreButton(container, SMOKE).textContent).toBe('Restoring…');
    expect(restoreButton(container, REFUND).disabled).toBe(true);
    await settle(() => { answer(restored(true)); });
    expect(rowIds(container)).toEqual([REFUND.id]);
    expect(restoreButton(container, REFUND).disabled).toBe(false);
  });

  test('restoring the last one shows the empty state with a way back, and focus stays on the page', async () => {
    const { container } = await render({ rows: [SMOKE] });
    restoreButton(container, SMOKE).focus();
    await settle(() => { restoreButton(container, SMOKE).click(); });
    expect(el(container, 'tests-archived-empty')?.textContent).toContain('No archived Tests');
    expect(el(container, 'tests-archived-back')?.getAttribute('href')).toBe('/projects/checkout/tests');
    expect(document.activeElement).toBe(container.querySelector('h1'));
  });

  test('a Test archived again after its restore is listed with the new date and person', async () => {
    const { container, draw } = await render({ rows: [SMOKE] });
    await settle(() => { restoreButton(container, SMOKE).click(); });
    await draw({ rows: [SMOKE] });
    expect(rowIds(container)).toEqual([]);
    await draw({ rows: [{ ...SMOKE, archivedAt: '2026-12-20T08:00:00+00:00', archivedByLabel: 'Mateo' }] });
    expect(rowIds(container)).toEqual([SMOKE.id]);
    expect(el(container, 'tests-archived-by')?.textContent).toBe('Mateo');
  });

  test('a failed read is an error with Retry, never an empty list', async () => {
    const { container } = await render({ rows: [], error: 'connection reset' });
    const block = el(container, 'tests-archived-error');
    expect(block?.textContent).toContain('Could not load the archived Tests.');
    expect(block?.textContent).toContain('connection reset');
    expect(el(container, 'tests-archived-empty')).toBeNull();
    expect(el(container, 'tests-archived-count')).toBeNull();
    await settle(() => { el(container, 'tests-archived-retry')?.click(); });
    expect(refreshes).toBe(1);
  });
});
