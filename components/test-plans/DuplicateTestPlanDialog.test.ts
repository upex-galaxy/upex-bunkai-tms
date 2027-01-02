import type { TestPlanDetail } from './TestPlanDetailView';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pushed: string[] = [];
const toasts: { title: string, description?: string }[] = [];
const ROUTER = { push: (href: string) => { pushed.push(href); }, refresh: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
void mock.module('sonner', () => ({
  toast: { success: (title: string, options?: { description?: string }) => { toasts.push({ title, description: options?.description }); }, error: () => {} },
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { TestPlanDetailView } = await import('./TestPlanDetailView');

interface Call { url: string, key: string | null, body: unknown }
const calls: Call[] = [];
let answer: () => Promise<Response>;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string, init: RequestInit) => {
  calls.push({ url, key: new Headers(init.headers).get('idempotency-key'), body: JSON.parse(init.body as string) });
  return answer();
}) as unknown as typeof fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const PLAN: TestPlanDetail = {
  id: 'p1',
  projectId: 'proj',
  projectSlug: 'checkout',
  name: 'Release 1',
  description: 'Regression of R1',
  goal: 'R1',
  status: 'closed',
  creatorLabel: 'mateo@x.test',
  createdAtLabel: '2026-11-01',
  verdict: 'passed',
  summary: null,
  closedByLabel: 'mateo@x.test',
  closedAtIso: '2026-11-10T12:00:00Z',
  archivedAt: null,
  archivedByLabel: '',
};

let unmount = () => {};
afterEach(() => {
  unmount();
  calls.length = 0;
  pushed.length = 0;
  toasts.length = 0;
  document.body.innerHTML = '';
});

function find<T extends HTMLElement>(testId: string): T | null {
  return document.querySelector<T>(`[data-testid="${testId}"]`);
}

async function click(testId: string) {
  await act(async () => { find(testId)!.click(); });
}

async function type(testId: string, value: string) {
  const field = find<HTMLInputElement>(testId)!;
  const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function escape() {
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
}

async function openDialog() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(TestPlanDetailView, { testPlan: PLAN, initialTests: [], progress: null, canEdit: true, canClose: false }));
  });
  unmount = () => { act(() => root.unmount()); };
  await click('test-plan-detail-duplicate-button');
}

function values() {
  return ['name', 'goal', 'description'].map(field => find<HTMLInputElement>(`duplicate-test-plan-${field}`)!.value);
}

function created(leftOut: number) {
  return async () => Response.json({ test_plan: { id: 'p2', name: 'Release 2' }, copied_count: 3, left_out_count: leftOut }, { status: 201 });
}

function refused(status: number, error: Record<string, unknown>) {
  return async () => Response.json({ error }, { status });
}

describe('Duplicate test plan dialog (BK-3350)', () => {
  test('comes prefilled, sends the edited values and lands on the new plan', async () => {
    await openDialog();
    expect(values()).toEqual(['Copy of Release 1', 'R1', 'Regression of R1']);
    expect(document.activeElement).toBe(find('duplicate-test-plan-name'));

    answer = created(0);
    await type('duplicate-test-plan-name', '  Release   2 ');
    await type('duplicate-test-plan-goal', '');
    await click('duplicate-test-plan-submit');

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/v1/test-plans/p1/duplicate');
    expect(calls[0].key).toMatch(/^[\w-]{8,128}$/);
    expect(calls[0].body).toEqual({ name: 'Release 2', goal: '', description: 'Regression of R1' });
    expect(pushed).toEqual(['/projects/checkout/plans/p2']);
    expect(toasts).toEqual([{ title: 'Created “Release 2”', description: undefined }]);
    expect(find('duplicate-test-plan-dialog')).toBeNull();
  });

  test('says how many archived Tests were left out', async () => {
    await openDialog();
    answer = created(1);
    await click('duplicate-test-plan-submit');
    expect(toasts[0].description).toBe('1 archived Test was left out');
  });

  test('Cancel and Escape create nothing, and the next open starts from the source', async () => {
    await openDialog();
    for (const leave of [async () => click('duplicate-test-plan-cancel'), escape]) {
      await type('duplicate-test-plan-name', 'Edited');
      await leave();
      expect(find('duplicate-test-plan-dialog')).toBeNull();
      expect(document.activeElement).toBe(find('test-plan-detail-duplicate-button'));
      await click('test-plan-detail-duplicate-button');
      expect(values()[0]).toBe('Copy of Release 1');
    }
    expect(calls).toEqual([]);
  });

  test('a taken name keeps the typed values, and an edit gets a new key', async () => {
    await openDialog();
    answer = refused(409, { code: 'conflict', message: 'raw', details: { reason: 'test_plan_name_taken' } });
    await type('duplicate-test-plan-name', 'release 2');
    await click('duplicate-test-plan-submit');
    expect(find('duplicate-test-plan-error')!.textContent).toBe('A test plan with this name already exists.');
    expect(values()).toEqual(['release 2', 'R1', 'Regression of R1']);
    expect(pushed).toEqual([]);

    await type('duplicate-test-plan-name', 'Release 3');
    expect(find('duplicate-test-plan-error')).toBeNull();
    await click('duplicate-test-plan-submit');
    expect(calls[1].key).not.toBe(calls[0].key);
  });

  test('a retry after a lost answer reuses the key', async () => {
    await openDialog();
    answer = async () => { throw new Error('offline'); };
    await click('duplicate-test-plan-submit');
    await click('duplicate-test-plan-submit');
    expect(calls).toHaveLength(2);
    expect(calls[1].key).toBe(calls[0].key);
  });

  test('a blank or too long name shows the name rule and disables the button', async () => {
    await openDialog();
    for (const name of ['   ', 'x'.repeat(101)]) {
      await type('duplicate-test-plan-name', name);
      expect(find('duplicate-test-plan-name-hint')!.textContent).toBe('Name must be between 1 and 100 characters.');
      expect(find<HTMLButtonElement>('duplicate-test-plan-submit')!.disabled).toBe(true);
    }
  });

  test('cannot be closed while the request runs', async () => {
    await openDialog();
    answer = async () => new Promise<Response>(() => {});
    await click('duplicate-test-plan-submit');
    expect(find('duplicate-test-plan-submit')!.textContent).toBe('Duplicating…');
    await escape();
    expect(find('duplicate-test-plan-dialog')).not.toBeNull();
    expect(find<HTMLButtonElement>('duplicate-test-plan-cancel')!.disabled).toBe(true);
  });
});
