import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

// BK-507 — selection, the bulk bar and the confirmation as the ATC table wires
// them, rendered in happy-dom (the ArchiveAtcDialog.test.ts setup). The workbench
// is a double held in ONE module-level object, so every render sees the same
// reference (a fresh object per render once made a sibling suite run 46 minutes).
// This is not live-UI evidence: no browser runs here.
GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let clockSkew = 0;
const realNow = performance.now.bind(performance);
performance.now = () => realNow() + clockSkew;
afterAll(() => { performance.now = realNow; });
function elapse(ms: number) { clockSkew += ms; }

const { EMPTY_ATC_LIST_FILTERS } = await import('@lib/atcs/list-filters');

let refreshes = 0;
const router = { push: () => {}, refresh: () => { refreshes += 1; } };
void mock.module('next/navigation', () => ({ useRouter: () => router }));
void mock.module('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string, children?: unknown }) => createElementLater('a', { href, ...rest }, children),
}));
void mock.module('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));
let revalidateGate: Promise<void> = Promise.resolve();
void mock.module('@app/(app)/atcs/actions', () => ({
  revalidateAfterArchiveChange: async () => {},
  revalidateAfterAtcBulkEdit: async () => { await revalidateGate; },
}));

const workbench = {
  atcFilters: EMPTY_ATC_LIST_FILTERS,
  setAtcFilters: () => {},
  resetAtcFilters: () => {},
  canCreate: true,
  projectId: 'proj-1',
  tree: [] as unknown[],
};
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({
  useWorkbench: () => workbench,
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { AtcTable } = await import('@components/atcs/AtcTable');

function createElementLater(type: string, props: Record<string, unknown>, children: unknown) {
  return createElement(type, props, children as never);
}

function row(n: number, layer: 'UI' | 'API' = 'UI') {
  return {
    id: `atc-${n}`,
    project_id: 'proj-1',
    module_id: 'm1',
    user_story_id: 's1',
    slug: `m/atc-${String(n).padStart(8, '0')}`,
    title: `ATC number ${n}`,
    layer,
    version: n,
    status: 'not_run',
    tags: [],
    technique: null,
    priority: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    archived_at: null,
    module_path: 'root/m1',
  };
}

const FOUR = [row(1, 'UI'), row(2, 'UI'), row(3, 'API'), row(4, 'API')];

const realFetch = globalThis.fetch;
let bodies: Array<Record<string, unknown>> = [];
let respond: (body: Record<string, unknown>) => Response = () => new Response('{}');
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void, render: (el: never) => void } }> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

function mount(rows: unknown[]) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const element = () => createElement(AtcTable, { atcs: rows as never, projectSlug: 'demo' });
  act(() => { root.render(element()); });
  mounted.push({ container, root: root as never });
  return { container, rerender: () => act(() => { root.render(element()); }) };
}

function byId(c: HTMLElement, id: string) { return c.querySelector(`[data-testid="${id}"]`); }
function all(c: HTMLElement, id: string) { return [...c.querySelectorAll(`[data-testid="${id}"]`)]; }
function click(el: Element | null) {
  if (!el) { throw new Error('element not found'); }
  act(() => { (el as HTMLElement).click(); });
}
// React tracks an input's value through the node's own setter, so a test must go
// through the prototype's native one for the change to register.
function setNativeValue(el: Element, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value') as { set?: (this: Element, v: string) => void } | undefined;
  descriptor?.set?.call(el, value);
}

function choose(el: Element | null, value: string) {
  if (!el) { throw new Error('select not found'); }
  act(() => {
    setNativeValue(el, value);
    el.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}

function report(outcomes: Array<[string, 'changed' | 'unchanged' | 'refused', string | null]>, dryRun: boolean) {
  const list = outcomes.map(([id, kind, reason]) => ({ atc_id: id, slug: id, title: `Title ${id}`, outcome: kind, reason, version: 1 }));
  return {
    dry_run: dryRun,
    field: 'layer',
    requested: list.length,
    changed: list.filter(o => o.outcome === 'changed').length,
    unchanged: list.filter(o => o.outcome === 'unchanged').length,
    refused: list.filter(o => o.outcome === 'refused').length,
    outcomes: list,
  };
}

beforeEach(() => {
  revalidateGate = Promise.resolve();
  bodies = [];
  refreshes = 0;
  workbench.canCreate = true;
  workbench.atcFilters = EMPTY_ATC_LIST_FILTERS;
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

describe('selecting ATCs', () => {
  test('rows select one by one with a live count, and the bar appears only while something is selected', async () => {
    const { container } = mount(FOUR);
    expect(byId(container, 'atc-bulk-bar')).toBeNull();
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('');

    click(all(container, 'atc-row-select')[0]);
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('1 selected');
    expect(byId(container, 'atc-bulk-bar')).not.toBeNull();
    expect((byId(container, 'atc-select-all') as HTMLInputElement).indeterminate).toBe(true);

    click(all(container, 'atc-row-select')[1]);
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('2 selected');

    click(all(container, 'atc-row-select')[0]);
    click(all(container, 'atc-row-select')[1]);
    expect(byId(container, 'atc-bulk-bar')).toBeNull();
  });

  test('BK-3210: on a compact screen the bar and the table pane share one vertical scroll and the pane is capped, with its header pinned inside it; otherwise only the pane scrolls', () => {
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[3]);
    const list = container.firstElementChild as HTMLElement;
    const bar = byId(container, 'atc-bulk-bar') as HTMLElement;
    const pane = (container.querySelector('table') as HTMLElement).parentElement as HTMLElement;

    expect(list.contains(bar)).toBe(true);
    expect(list.classList.contains('overflow-hidden')).toBe(true);
    expect(list.classList.contains('compact:overflow-y-auto')).toBe(true);

    expect(pane.parentElement).toBe(list);
    expect([...pane.classList].filter(c => c.startsWith('overflow-'))).toEqual(['overflow-auto']);
    expect(pane.classList.contains('flex-1')).toBe(true);
    expect(pane.classList.contains('compact:flex-none')).toBe(true);
    expect(pane.classList.contains('compact:max-h-[70dvh]')).toBe(true);
    expect(pane.querySelector('thead tr')?.classList.contains('sticky')).toBe(true);
  });

  test('BK-3210: the bar scrolls itself into view when it appears, so a selection made after scrolling is seen', () => {
    const calls: unknown[] = [];
    const proto = HTMLElement.prototype as { scrollIntoView: unknown };
    const original = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) { calls.push([this.getAttribute('data-testid'), arg]); };
    try {
      const { container } = mount(FOUR);
      expect(calls).toEqual([]);
      click(all(container, 'atc-row-select')[3]);
      expect(calls).toEqual([['atc-bulk-bar', { block: 'nearest' }]]);
      click(all(container, 'atc-row-select')[2]);
      expect(calls).toHaveLength(1);
    }
    finally {
      proto.scrollIntoView = original;
    }
  });

  test('the header checkbox selects everything shown, and a second click clears it', async () => {
    const { container } = mount(FOUR);
    click(byId(container, 'atc-select-all'));
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('4 selected');
    expect((byId(container, 'atc-select-all') as HTMLInputElement).checked).toBe(true);
    click(byId(container, 'atc-select-all'));
    expect(byId(container, 'atc-bulk-bar')).toBeNull();
  });

  test('E12: a read-only member gets no checkbox column and no bar', async () => {
    workbench.canCreate = false;
    const { container } = mount(FOUR);
    expect(byId(container, 'atc-select-all')).toBeNull();
    expect(all(container, 'atc-row-select')).toHaveLength(0);
    expect(byId(container, 'atc-selection-count')).toBeNull();
    expect(byId(container, 'atc-bulk-bar')).toBeNull();
  });

  test('E6: changing a filter after select-all keeps the selection and reports the hidden rows', async () => {
    const { container, rerender } = mount(FOUR);
    click(byId(container, 'atc-select-all'));
    workbench.atcFilters = { ...EMPTY_ATC_LIST_FILTERS, layer: 'API' };
    rerender();
    expect(all(container, 'atc-row-select')).toHaveLength(2);
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('4 selected');
    expect(byId(container, 'atc-bulk-hidden')?.textContent).toContain('2 selected ATCs are hidden');
  });

  test('E14: above the ceiling the review is refused before any confirmation, naming the ceiling', async () => {
    const many = Array.from({ length: 201 }, (_, i) => row(i + 1));
    const { container } = mount(many);
    click(byId(container, 'atc-select-all'));
    expect(byId(container, 'atc-bulk-ceiling')?.textContent).toContain('200');
    choose(byId(container, 'atc-bulk-field'), 'layer');
    choose(byId(container, 'atc-bulk-layer'), 'API');
    expect((byId(container, 'atc-bulk-review') as HTMLButtonElement).disabled).toBe(true);
    expect(bodies).toHaveLength(0);
  });
});

describe('the bulk bar and the confirmation', () => {
  test('Review stays disabled until the change is valid; tags normalise and the confirmation names the change and the count', async () => {
    respond = body => json(report([['atc-1', 'changed', null], ['atc-2', 'changed', null]], body.dry_run === true));
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[0]);
    click(all(container, 'atc-row-select')[1]);
    expect((byId(container, 'atc-bulk-review') as HTMLButtonElement).disabled).toBe(true);

    const input = byId(container, 'atc-bulk-tags') as HTMLInputElement;
    act(() => {
      setNativeValue(input, ' Smoke, SMOKE , two  words ');
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    expect((byId(container, 'atc-bulk-review') as HTMLButtonElement).disabled).toBe(false);

    click(byId(container, 'atc-bulk-review'));
    await flush();
    expect(byId(container, 'atc-bulk-change')?.textContent).toBe('Add tags “smoke”, “two words”');
    expect(byId(container, 'atc-bulk-count')?.textContent).toBe('2 ATCs');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ project_id: 'proj-1', field: 'tags', dry_run: true, change: { op: 'add', tags: ['smoke', 'two words'] } });
    expect(bodies[0].items).toEqual([{ id: 'atc-1', version: 1 }, { id: 'atc-2', version: 2 }]);
  });

  test('BK-2448: Technique is offered fifth-of-five with the canonical options, and Review needs a chosen option', async () => {
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[0]);
    const field = byId(container, 'atc-bulk-field') as HTMLSelectElement;
    expect([...field.options].map(o => o.textContent)).toEqual(['Tags', 'Module', 'Layer', 'Technique', 'Priority']);
    choose(field, 'technique');
    const technique = byId(container, 'atc-bulk-technique') as HTMLSelectElement;
    expect([...technique.options].map(o => o.textContent)).toEqual([
      'Choose a technique…',
      'Equivalence Partitioning',
      'Boundary Value Analysis',
      'State Transition',
      'Decision Table',
      'Pairwise',
      'Not specified (clear)',
    ]);
    expect((byId(container, 'atc-bulk-review') as HTMLButtonElement).disabled).toBe(true);
    choose(technique, 'Pairwise');
    expect((byId(container, 'atc-bulk-review') as HTMLButtonElement).disabled).toBe(false);
  });

  test.each([
    ['Decision Table', 'Decision Table', 'Set technique to Decision Table'],
    ['__clear__', null, 'Clear the technique'],
  ])('BK-2448: choosing %s sends technique %p and the confirmation reads "%s"', async (option, sent, words) => {
    respond = body => json({ ...report([['atc-1', 'changed', null]], body.dry_run === true), field: 'technique' });
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[0]);
    choose(byId(container, 'atc-bulk-field'), 'technique');
    choose(byId(container, 'atc-bulk-technique'), option);
    click(byId(container, 'atc-bulk-review'));
    await flush();
    expect(byId(container, 'atc-bulk-change')?.textContent).toBe(words);
    expect(bodies[0]).toMatchObject({ field: 'technique', dry_run: true, change: { technique: sent } });
  });

  test('after a partial failure the selection narrows to the refused ATCs and the list refreshes', async () => {
    respond = body => json(body.dry_run === true
      ? report([['atc-1', 'changed', null], ['atc-2', 'refused', 'stale_version']], true)
      : report([['atc-1', 'changed', null], ['atc-2', 'refused', 'stale_version']], false));
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[0]);
    click(all(container, 'atc-row-select')[1]);
    choose(byId(container, 'atc-bulk-field'), 'layer');
    choose(byId(container, 'atc-bulk-layer'), 'API');
    click(byId(container, 'atc-bulk-review'));
    await flush();
    click(byId(container, 'atc-bulk-apply'));
    await flush();
    expect(byId(container, 'atc-bulk-refusals')).not.toBeNull();
    click(byId(container, 'atc-bulk-done'));
    expect(byId(container, 'atc-bulk-modal')).toBeNull();
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('1 selected');
    expect(refreshes).toBe(1);
  });

  test('Esc after a partial failure is Done: the selection still narrows to the refused ATCs', async () => {
    respond = body => json(report([['atc-1', 'changed', null], ['atc-2', 'refused', 'stale_version']], body.dry_run === true));
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[0]);
    click(all(container, 'atc-row-select')[1]);
    choose(byId(container, 'atc-bulk-field'), 'layer');
    choose(byId(container, 'atc-bulk-layer'), 'API');
    click(byId(container, 'atc-bulk-review'));
    await flush();
    click(byId(container, 'atc-bulk-apply'));
    await flush();
    act(() => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(byId(container, 'atc-bulk-modal')).toBeNull();
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('1 selected');
  });

  test('Escape while the answered write is still being recorded does not close the dialog', async () => {
    let release: () => void = () => {};
    revalidateGate = new Promise<void>((resolve) => { release = resolve; });
    respond = body => json(report([['atc-1', 'changed', null], ['atc-2', 'refused', 'stale_version']], body.dry_run === true));
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[0]);
    click(all(container, 'atc-row-select')[1]);
    choose(byId(container, 'atc-bulk-field'), 'layer');
    choose(byId(container, 'atc-bulk-layer'), 'API');
    click(byId(container, 'atc-bulk-review'));
    await flush();
    click(byId(container, 'atc-bulk-apply'));
    await flush();
    act(() => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(byId(container, 'atc-bulk-modal')).not.toBeNull();
    release();
    await flush();
    expect(byId(container, 'atc-bulk-result')).not.toBeNull();
  });

  test('Escape after an unanswered write is Refresh, never Cancel', async () => {
    respond = body => (body.dry_run === true
      ? json(report([['atc-1', 'changed', null]], true))
      : json({ error: { code: 'internal_error', message: 'Lost.' } }, 500));
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[0]);
    choose(byId(container, 'atc-bulk-field'), 'layer');
    choose(byId(container, 'atc-bulk-layer'), 'API');
    click(byId(container, 'atc-bulk-review'));
    await flush();
    click(byId(container, 'atc-bulk-apply'));
    await flush();
    expect(byId(container, 'atc-bulk-unknown')).not.toBeNull();
    act(() => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(byId(container, 'atc-bulk-modal')).toBeNull();
    expect(refreshes).toBe(1);
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('1 selected');
  });

  test('E10: a rejected write keeps the whole selection', async () => {
    respond = body => (body.dry_run === true
      ? json(report([['atc-1', 'changed', null], ['atc-2', 'changed', null]], true))
      : json({ error: { code: 'validation_failed', message: 'Too many.' } }, 422));
    const { container } = mount(FOUR);
    click(all(container, 'atc-row-select')[0]);
    click(all(container, 'atc-row-select')[1]);
    choose(byId(container, 'atc-bulk-field'), 'layer');
    choose(byId(container, 'atc-bulk-layer'), 'API');
    click(byId(container, 'atc-bulk-review'));
    await flush();
    click(byId(container, 'atc-bulk-apply'));
    await flush();
    elapse(1000);
    click(byId(container, 'atc-bulk-close'));
    expect(byId(container, 'atc-bulk-modal')).toBeNull();
    expect(byId(container, 'atc-selection-count')?.textContent).toBe('2 selected');
  });
});
