import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

// Hook doubles are ONE module-level object each, so every render sees the same reference.
GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let clockSkew = 0;
const realNow = performance.now.bind(performance);
performance.now = () => realNow() + clockSkew;
afterAll(() => { performance.now = realNow; });
function elapse(ms: number) { clockSkew += ms; }

const events: string[] = [];
const router = { push: () => {}, refresh: () => { events.push('refresh'); } };
const searchParams = new URLSearchParams();
void mock.module('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/projects/demo/tests',
  useSearchParams: () => searchParams,
}));
void mock.module('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string, children?: unknown }) => createElementLater('a', { href, ...rest }, children),
}));
const toasts: string[] = [];
let revalidateGate: Promise<void> = Promise.resolve();
void mock.module('sonner', () => ({ toast: { success: (m: string) => { toasts.push(m); }, error: () => {} } }));
void mock.module('@app/(app)/atcs/actions', () => ({
  revalidateAfterArchiveChange: async () => {},
  revalidateAfterAtcBulkEdit: async () => {},
  revalidateAfterAtcCreated: async () => {},
  revalidateAfterTestBulkEdit: async () => {
    events.push('revalidate');
    await revalidateGate;
  },
}));

function test_(n: number, tags: string[] = []) {
  return { id: `t${n}`, title: `Test ${n}`, created_at: `2026-11-${String(10 + (n % 15)).padStart(2, '0')}T00:00:00Z`, step_count: 1, tags, automation_status: 'manual-only' as const };
}

const workbench = {
  projectSlug: 'demo',
  workspaceId: '11111111-1111-4111-8111-111111111111',
  tests: [test_(1), test_(2), test_(3), test_(4)] as ReturnType<typeof test_>[],
  canCreate: true,
  testTagFilter: null as string | null,
  filteredTestIds: null as string[] | null,
  testTagLookupFailed: false,
  retryTestTagLookup: () => { events.push('lookup'); },
  tagInput: '',
  setTagInput: () => {},
  setTestTagFilter: () => {},
};
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({
  useWorkbench: () => workbench,
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: ProjectTestsListPage } = await import('@app/(app)/projects/[projectSlug]/tests/(list)/active-tests-list');

function createElementLater(type: string, props: Record<string, unknown>, children: unknown) {
  return createElement(type, props, children as never);
}

const realFetch = globalThis.fetch;
let bodies: Array<Record<string, unknown>> = [];
let respond: (body: Record<string, unknown>) => Response | Promise<Response> = () => new Response('{}');
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function report(outcomes: Array<[string, 'changed' | 'unchanged' | 'refused', string | null]>, dryRun: boolean) {
  return {
    dry_run: dryRun,
    mode: 'add',
    requested: outcomes.length,
    changed: outcomes.filter(o => o[1] === 'changed').length,
    unchanged: outcomes.filter(o => o[1] === 'unchanged').length,
    refused: outcomes.filter(o => o[1] === 'refused').length,
    outcomes: outcomes.map(([id, kind, reason]) => ({ test_id: id, outcome: kind, reason, tags: null, version: 1 })),
  };
}

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(createElement(ProjectTestsListPage)); });
  mounted.push({ container, root: root as never });
  return { container, rerender: () => act(() => { root.render(createElement(ProjectTestsListPage)); }) };
}

function byId(c: HTMLElement, id: string) { return c.querySelector(`[data-testid="${id}"]`); }
function click(el: Element | null) {
  if (!el) { throw new Error('element not found'); }
  act(() => { (el as HTMLElement).click(); });
}
function setNativeValue(el: Element, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value') as { set?: (this: Element, v: string) => void } | undefined;
  descriptor?.set?.call(el, value);
}
function type(c: HTMLElement, value: string) {
  const input = byId(c, 'tests-bulk-tags') as HTMLInputElement;
  act(() => {
    setNativeValue(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}
function select(c: HTMLElement, ...ns: number[]) {
  for (const n of ns) { click(byId(c, `tests-list-select-t${n}`)); }
}
function reviewDisabled(c: HTMLElement): boolean {
  return (byId(c, 'tests-bulk-review') as HTMLButtonElement).disabled;
}
async function review(c: HTMLElement, tags: string) {
  type(c, tags);
  click(byId(c, 'tests-bulk-review'));
  await flush();
  elapse(1000);
}

beforeEach(() => {
  bodies = [];
  events.length = 0;
  toasts.length = 0;
  workbench.canCreate = true;
  workbench.tests = [test_(1), test_(2), test_(3), test_(4)];
  workbench.filteredTestIds = null;
  workbench.testTagFilter = null;
  workbench.tagInput = '';
  respond = () => new Response('{}');
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    return respond(body);
  }) as typeof fetch;
});

afterEach(() => {
  for (const { container, root } of mounted) {
    act(() => root.unmount());
    container.remove();
  }
  mounted = [];
  globalThis.fetch = realFetch;
});

describe('selecting Tests', () => {
  test('S1, S3: labelled row checkboxes and a select-all; the bar and the live count appear with a selection', () => {
    const { container } = mount();
    expect(byId(container, 'tests-list-select-t1')?.getAttribute('aria-label')).toBe('Select Test 1');
    expect(byId(container, 'tests-select-all')).not.toBeNull();
    expect(byId(container, 'tests-bulk-bar')).toBeNull();
    expect(byId(container, 'tests-selection-count')?.getAttribute('aria-live')).toBe('polite');

    select(container, 1, 2);
    expect(byId(container, 'tests-bulk-selected')?.textContent).toBe('2 Tests');
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('2 selected');
    expect(byId(container, 'tests-bulk-mode')).not.toBeNull();
    expect(byId(container, 'tests-bulk-clear')).not.toBeNull();
  });

  test('E38, BK-3098: on a compact screen the bar and the table share one scroll region with the header pinned; otherwise only the table pane scrolls', () => {
    const { container } = mount();
    select(container, 4);
    const list = byId(container, 'tests-list') as HTMLElement;
    const bar = byId(container, 'tests-bulk-bar') as HTMLElement;
    const pane = (byId(container, 'tests-list-table') as HTMLElement).parentElement as HTMLElement;

    expect(list.contains(bar)).toBe(true);
    expect(list.classList.contains('overflow-hidden')).toBe(true);
    expect(list.classList.contains('compact:overflow-y-auto')).toBe(true);
    expect(list.classList.contains('compact:overflow-x-auto')).toBe(true);
    expect(list.classList.contains('overflow-y-auto')).toBe(false);

    expect(pane.parentElement).toBe(list);
    expect([...pane.classList].filter(c => c.startsWith('overflow-') || c === 'min-h-0' || c === 'flex-1')).toEqual(['min-h-0', 'flex-1', 'overflow-auto']);
    expect(pane.classList.contains('compact:flex-none')).toBe(true);
    expect(pane.classList.contains('compact:overflow-visible')).toBe(true);
    expect(pane.classList.contains('sm:overflow-auto')).toBe(false);
    expect(pane.querySelector('thead')?.classList.contains('sticky')).toBe(true);
  });

  test('BK-3213: the bar scrolls itself into view when it appears, so a selection made after scrolling is seen', () => {
    const calls: unknown[] = [];
    const proto = HTMLElement.prototype as { scrollIntoView: unknown };
    const original = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) { calls.push([this.getAttribute('data-testid'), arg]); };
    try {
      const { container } = mount();
      expect(calls).toEqual([]);
      select(container, 4);
      expect(calls).toEqual([['tests-bulk-bar', { block: 'nearest' }]]);
      select(container, 3);
      expect(calls).toHaveLength(1);
    }
    finally {
      proto.scrollIntoView = original;
    }
  });

  test('S2: a Viewer gets no checkbox, no select-all, no count and no bar', () => {
    workbench.canCreate = false;
    const { container } = mount();
    expect(byId(container, 'tests-list-select-t1')).toBeNull();
    expect(byId(container, 'tests-select-all')).toBeNull();
    expect(byId(container, 'tests-selection-count')).toBeNull();
    expect(byId(container, 'tests-bulk-bar')).toBeNull();
  });

  test('S4, E35: Clear selection removes the bar and puts focus on the select-all checkbox', () => {
    const { container } = mount();
    select(container, 1, 2);
    (byId(container, 'tests-bulk-clear') as HTMLElement).focus();
    click(byId(container, 'tests-bulk-clear'));
    expect(byId(container, 'tests-bulk-bar')).toBeNull();
    expect(document.activeElement).toBe(byId(container, 'tests-select-all'));
  });

  test('S6, S7, E14, E15: select-all acts on the rows shown and the selection outlives the tag filter', () => {
    workbench.filteredTestIds = ['t1', 't2', 't3'];
    workbench.testTagFilter = 'smoke';
    workbench.tagInput = 'smoke';
    const { container, rerender } = mount();
    click(byId(container, 'tests-select-all'));
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('3 selected');
    select(container, 3);
    expect((byId(container, 'tests-select-all') as HTMLInputElement).indeterminate).toBe(true);

    workbench.filteredTestIds = ['t1'];
    rerender();
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('2 selected');
    expect(byId(container, 'tests-bulk-hidden')?.textContent).toBe('1 selected Test is hidden by the current filters. The change applies to it too.');

    click(byId(container, 'tests-select-all'));
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('1 selected');

    workbench.filteredTestIds = ['t4'];
    rerender();
    select(container, 4);
    workbench.filteredTestIds = ['t1'];
    rerender();
    expect(byId(container, 'tests-bulk-hidden')?.textContent).toBe('All 2 selected Tests are hidden by the current filters. The change applies to them too.');
    workbench.tagInput = '';
  });

  test('S8, S10: invalid tags and more than 200 Tests cannot be reviewed', () => {
    workbench.tests = Array.from({ length: 201 }, (_, i) => test_(i + 1));
    const { container } = mount();
    select(container, 1);
    expect(reviewDisabled(container)).toBe(true);
    expect(byId(container, 'tests-bulk-tags-problem')).toBeNull();
    type(container, ' , , ');
    expect(byId(container, 'tests-bulk-tags-problem')?.textContent).toBe('Enter at least one tag.');
    type(container, 'x'.repeat(51));
    expect(byId(container, 'tests-bulk-tags-problem')?.textContent).toBe('A tag can be at most 50 characters.');
    type(container, 'smoke');
    expect(reviewDisabled(container)).toBe(false);

    click(byId(container, 'tests-select-all'));
    expect(byId(container, 'tests-bulk-ceiling')?.textContent).toBe('You can bulk-edit at most 200 Tests at a time. Deselect 1 to continue.');
    expect(reviewDisabled(container)).toBe(true);
    select(container, 7);
    expect(reviewDisabled(container)).toBe(false);
    expect(bodies).toHaveLength(0);
  });
});

describe('the confirmation and the outcome', () => {
  test('S11, S25: the preview names the change, sends the Project workspace and lists refusals by name', async () => {
    respond = () => json(report([['t1', 'changed', null], ['t2', 'unchanged', null], ['t3', 'refused', 'tags_limit_exceeded']], true));
    const { container } = mount();
    select(container, 1, 2, 3);
    await review(container, ' Smoke ,');
    expect(bodies[0]).toEqual({ workspace_id: workbench.workspaceId, test_ids: ['t1', 't2', 't3'], mode: 'add', tags: ['smoke'], dry_run: true });
    expect(byId(container, 'tests-bulk-change')?.textContent).toBe('Add tag “smoke”');
    expect(byId(container, 'tests-bulk-count')?.textContent).toBe('3 Tests');
    expect(byId(container, 'tests-bulk-n-changed')?.textContent).toBe('1 will change');
    expect(byId(container, 'tests-bulk-refusal-tags_limit_exceeded')?.textContent).toContain('Test 3');
    expect((byId(container, 'tests-bulk-apply') as HTMLButtonElement).textContent).toBe('Apply to 1 Test');
  });

  test('S13: Cancel writes nothing, keeps the selection and returns focus to Review change', async () => {
    respond = () => json(report([['t1', 'changed', null]], true));
    const { container } = mount();
    select(container, 1);
    type(container, 'smoke');
    (byId(container, 'tests-bulk-review') as HTMLElement).focus();
    click(byId(container, 'tests-bulk-review'));
    await flush();
    elapse(1000);
    click(byId(container, 'tests-bulk-cancel'));
    expect(byId(container, 'tests-bulk-modal')).toBeNull();
    expect(bodies).toHaveLength(1);
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('1 selected');
    expect(document.activeElement).toBe(byId(container, 'tests-bulk-review'));
  });

  test('E23: a double click on Review change opens one confirmation and sends one preview', async () => {
    respond = () => json(report([['t1', 'changed', null]], true));
    const { container } = mount();
    select(container, 1);
    type(container, 'dbl1');
    click(byId(container, 'tests-bulk-review'));
    click(byId(container, 'tests-bulk-modal'));
    expect((byId(container, 'tests-bulk-apply') as HTMLButtonElement).disabled).toBe(true);
    await flush();
    expect(byId(container, 'tests-bulk-modal')).not.toBeNull();
    expect(bodies).toHaveLength(1);
    expect((byId(container, 'tests-bulk-apply') as HTMLButtonElement).textContent).toBe('Apply to 1 Test');

    elapse(1000);
    click(byId(container, 'tests-bulk-modal'));
    expect(byId(container, 'tests-bulk-modal')).toBeNull();
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('1 selected');
  });

  test('E23: Enter twice on Review change keeps the confirmation open; the second Enter lands on Cancel', async () => {
    respond = () => json(report([['t1', 'changed', null]], true));
    const { container } = mount();
    select(container, 1);
    type(container, 'dbl1');
    (byId(container, 'tests-bulk-review') as HTMLElement).focus();
    click(byId(container, 'tests-bulk-review'));
    expect(document.activeElement).toBe(byId(container, 'tests-bulk-cancel'));
    click(document.activeElement);
    await flush();
    expect(byId(container, 'tests-bulk-modal')).not.toBeNull();
    expect(bodies).toHaveLength(1);

    elapse(1000);
    click(byId(container, 'tests-bulk-cancel'));
    expect(byId(container, 'tests-bulk-modal')).toBeNull();
    expect(bodies).toHaveLength(1);
  });

  test('S14: a change that modifies nothing cannot be applied', async () => {
    respond = () => json(report([['t1', 'unchanged', null]], true));
    const { container } = mount();
    select(container, 1);
    await review(container, 'smoke');
    expect(byId(container, 'tests-bulk-nothing')?.textContent).toBe('Nothing to change.');
    expect((byId(container, 'tests-bulk-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  test('S15, S21, PO-1, PO-5: one write, a success line, the selection cleared and the list and filter refreshed', async () => {
    let writes = 0;
    respond = (body) => {
      if (body.dry_run === false) { writes += 1; }
      return json(report([['t1', 'changed', null], ['t2', 'unchanged', null]], body.dry_run === true));
    };
    const { container } = mount();
    select(container, 1, 2);
    await review(container, 'smoke');
    const apply = byId(container, 'tests-bulk-apply');
    click(apply);
    click(apply);
    await flush();
    expect(writes).toBe(1);
    expect(toasts).toEqual(['1 Test changed. 1 already as requested.']);
    expect(byId(container, 'tests-bulk-modal')).toBeNull();
    expect(byId(container, 'tests-bulk-bar')).toBeNull();
    expect(events).toEqual(['revalidate', 'refresh', 'lookup']);
    expect(document.activeElement).toBe(byId(container, 'tests-select-all'));
  });

  test('S18, E35: when the refreshed filter empties the list, focus moves on to the toolbar tag box', async () => {
    const tagBox = document.createElement('input');
    tagBox.setAttribute('data-testid', 'test-tag-filter');
    document.body.appendChild(tagBox);
    workbench.filteredTestIds = ['t1', 't2'];
    workbench.testTagFilter = 'smoke';
    workbench.tagInput = 'smoke';
    respond = body => json(report([['t1', 'changed', null], ['t2', 'changed', null]], body.dry_run === true));
    const { container, rerender } = mount();
    click(byId(container, 'tests-select-all'));
    await review(container, 'smoke');
    click(byId(container, 'tests-bulk-apply'));
    await flush();
    expect(document.activeElement).toBe(byId(container, 'tests-select-all'));

    workbench.filteredTestIds = [];
    rerender();
    expect(byId(container, 'tests-list-no-match')).not.toBeNull();
    expect(document.activeElement).toBe(tagBox);
    tagBox.remove();
    workbench.tagInput = '';
  });

  test('S19, S20: with refusals the report stays until Done, then only the refused Tests stay selected', async () => {
    respond = body => json(report([['t1', 'changed', null], ['t2', 'refused', 'tags_limit_exceeded'], ['t3', 'refused', 'archived']], body.dry_run === true));
    const { container, rerender } = mount();
    select(container, 1, 2, 3);
    await review(container, 'smoke');
    click(byId(container, 'tests-bulk-apply'));
    await flush();
    expect(byId(container, 'tests-bulk-result')).not.toBeNull();
    expect(byId(container, 'tests-bulk-refusals')?.textContent).toContain('The changes that succeeded were kept.');
    expect(document.activeElement).toBe(byId(container, 'tests-bulk-done'));
    click(byId(container, 'tests-bulk-done'));
    expect(byId(container, 'tests-bulk-modal')).toBeNull();
    expect(events).toEqual(['revalidate', 'refresh', 'lookup']);
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('2 selected');

    workbench.tests = workbench.tests.filter(t => t.id !== 't3');
    rerender();
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('1 selected');
    expect((byId(container, 'tests-list-select-t2') as HTMLInputElement).checked).toBe(true);
  });

  test('S24: an unanswered write is reported as unknown and Refresh keeps the selection', async () => {
    respond = (body) => {
      if (body.dry_run === true) { return json(report([['t1', 'changed', null], ['t2', 'changed', null]], true)); }
      throw new TypeError('network down');
    };
    const { container } = mount();
    select(container, 1, 2);
    await review(container, 'smoke');
    click(byId(container, 'tests-bulk-apply'));
    await flush();
    expect(byId(container, 'tests-bulk-unknown')?.textContent).toContain('Some changes may have been applied');
    click(byId(container, 'tests-bulk-refresh'));
    expect(events).toEqual(['revalidate', 'refresh', 'lookup']);
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('2 selected');
  });

  test('S24: Escape after an unanswered write is Refresh, never Cancel', async () => {
    respond = (body) => {
      if (body.dry_run === true) { return json(report([['t1', 'changed', null]], true)); }
      return json({ error: { code: 'internal_error', message: 'Lost.' } }, 500);
    };
    const { container } = mount();
    select(container, 1);
    await review(container, 'smoke');
    click(byId(container, 'tests-bulk-apply'));
    await flush();
    expect(byId(container, 'tests-bulk-unknown')).not.toBeNull();
    expect(document.activeElement).toBe(byId(container, 'tests-bulk-refresh'));
    act(() => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(byId(container, 'tests-bulk-modal')).toBeNull();
    expect(events).toEqual(['revalidate', 'refresh', 'lookup']);
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('1 selected');
  });

  test('Escape while the answered write is still being recorded does not close the dialog', async () => {
    let release: () => void = () => {};
    revalidateGate = new Promise<void>((resolve) => { release = resolve; });
    respond = body => json(report([['t1', 'changed', null], ['t2', 'refused', 'archived']], body.dry_run === true));
    const { container } = mount();
    select(container, 1);
    await review(container, 'smoke');
    click(byId(container, 'tests-bulk-apply'));
    await flush();
    act(() => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(byId(container, 'tests-bulk-modal')).not.toBeNull();
    release();
    await flush();
    revalidateGate = Promise.resolve();
    expect(byId(container, 'tests-bulk-result')).not.toBeNull();
  });

  test('S22: a refused preview says nothing changed and why, and Apply stays unavailable', async () => {
    respond = () => json({ error: { code: 'insufficient_role', message: 'Requires write access.' } }, 403);
    const { container } = mount();
    select(container, 1);
    await review(container, 'smoke');
    expect(byId(container, 'tests-bulk-preview-failed')?.textContent).toBe('Nothing changed.You do not have permission to edit Tests in this project.');
    expect((byId(container, 'tests-bulk-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  test('E24: a rejected write shows the server message and keeps the whole selection', async () => {
    respond = body => (body.dry_run === true
      ? json(report([['t1', 'changed', null], ['t2', 'changed', null]], true))
      : json({ error: { code: 'validation_failed', message: 'At most 200 distinct Tests per request.' } }, 422));
    const { container } = mount();
    select(container, 1, 2);
    await review(container, 'smoke');
    click(byId(container, 'tests-bulk-apply'));
    await flush();
    expect(byId(container, 'tests-bulk-server-message')?.textContent).toBe('At most 200 distinct Tests per request.');
    expect(document.activeElement).toBe(byId(container, 'tests-bulk-retry'));
    click(byId(container, 'tests-bulk-close'));
    expect(byId(container, 'tests-selection-count')?.textContent).toBe('2 selected');
    expect(events).toEqual([]);
  });
});
