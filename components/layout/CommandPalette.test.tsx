import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

// BK-2548 — the command palette's Actions group: Create ATC and Create Test
// for the Project on screen, Show Bugs for each Module result, below the
// search results and hidden where creating is not allowed.

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let clockSkew = 0;
const realNow = performance.now.bind(performance);
performance.now = () => realNow() + clockSkew;
afterAll(() => { performance.now = realNow; });
function elapse(ms: number) { clockSkew += ms; }

const pushed: string[] = [];
const router = { push: (href: string) => { pushed.push(href); }, refresh: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));

const { act, StrictMode, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { CommandPalette } = await import('@components/layout/CommandPalette');
const { PaletteProjectProvider, usePublishPaletteProject } = await import('@components/layout/palette-project-context');

const PAYMENTS = '3f2b8c1e-9d4a-4b7e-8a61-2c5d9e0f7a13';
const BACK_OFFICE_PAYMENTS = '7a1c5e90-2b3d-4f68-9c0e-1d2e3f4a5b6c';
const TEST_ID = '9b1d2c3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e';

function row(entity_type: string, id: string, name: string, project_slug = 'storefront', project_name = 'Storefront') {
  return { entity_type, id, name, project_id: `p-${project_slug}`, project_slug, project_name, href: `/projects/${project_slug}/x/${id}` };
}

const realFetch = globalThis.fetch;
let searches: string[] = [];
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

afterEach(() => {
  mounted.forEach(({ container, root }) => {
    act(() => { root.unmount(); });
    container.remove();
  });
  mounted = [];
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  searches = [];
  pushed.length = 0;
});

function serve(respond: (q: string) => Response) {
  globalThis.fetch = (async (input: string) => {
    const q = new URL(input, 'http://localhost').searchParams.get('q') ?? '';
    searches.push(q);
    return respond(q);
  }) as unknown as typeof globalThis.fetch;
}

function json(data: unknown[]): Response {
  return new Response(JSON.stringify({ data, truncated: false }), { status: 200 });
}

function Publisher({ slug, canCreate }: { slug: string, canCreate: boolean }) {
  usePublishPaletteProject(slug, canCreate);
  return null;
}

let closes = 0;

function render(root: { render: (node: React.ReactNode) => void }, project: { slug: string, canCreate: boolean } | null) {
  act(() => {
    root.render(
      <PaletteProjectProvider>
        {project && <Publisher slug={project.slug} canCreate={project.canCreate} />}
        <CommandPalette open trigger={false} ownsHotkey={false} onOpenChange={(next) => { if (!next) { closes += 1; } }} />
      </PaletteProjectProvider>,
    );
  });
}

function openPalette(project: { slug: string, canCreate: boolean } | null) {
  closes = 0;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  render(root, project);
  mounted.push({ container, root });
  return root;
}

async function press(key: string) {
  const root = document.querySelector<HTMLElement>('[cmdk-root]');
  await act(async () => { root?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
}

function el(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function itemIds(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].map(item => item.dataset.testid ?? '');
}

function selectedId(): string | undefined {
  return document.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]')?.dataset.testid;
}

async function type(value: string, waitForSearch = true) {
  const input = document.querySelector<HTMLInputElement>('[cmdk-input]');
  if (!input) { throw new Error('palette input not rendered'); }
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  await act(async () => {
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  if (waitForSearch) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)); });
  }
}

const STOREFRONT_MEMBER = { slug: 'storefront', canCreate: true };

describe('create actions before typing (AC1)', () => {
  test('a member on a Project screen sees Create ATC then Create Test under the guidance, the first highlighted, with no search', () => {
    serve(() => json([]));
    openPalette(STOREFRONT_MEMBER);
    expect(el('command-palette-guidance')).not.toBeNull();
    expect(el('command-palette-actions')).not.toBeNull();
    expect(itemIds()).toEqual(['command-palette-action-create-atc', 'command-palette-action-create-test']);
    expect(selectedId()).toBe('command-palette-action-create-atc');
    expect(searches).toEqual([]);
  });

  test('a Viewer or a read-only Project gets no create action and no disabled stand-in (AC8)', () => {
    openPalette({ slug: 'storefront', canCreate: false });
    expect(el('command-palette-actions')).toBeNull();
    expect(itemIds()).toEqual([]);
    expect(el('command-palette-guidance')).not.toBeNull();
  });

  test('outside a Project there is no create action (AC8 8.3)', () => {
    openPalette(null);
    expect(el('command-palette-actions')).toBeNull();
  });
});

describe('running a create action (AC2, E8)', () => {
  test('clicking Create ATC closes the palette and opens the New ATC form of the Project', async () => {
    openPalette(STOREFRONT_MEMBER);
    await act(async () => { el('command-palette-action-create-atc')?.click(); });
    expect(pushed).toEqual(['/projects/storefront/atcs/new']);
    expect(closes).toBe(1);
  });

  test('Enter on the highlighted Create Test opens the New Test builder', async () => {
    openPalette(STOREFRONT_MEMBER);
    await type('test', false);
    await press('Enter');
    expect(pushed).toEqual(['/projects/storefront/tests/new']);
  });
});

describe('typing narrows the create actions (AC3, AC5)', () => {
  test('one character narrows without a search request', async () => {
    serve(() => json([]));
    openPalette(STOREFRONT_MEMBER);
    await type('c');
    expect(itemIds()).toEqual(['command-palette-action-create-atc', 'command-palette-action-create-test']);
    expect(searches).toEqual([]);
  });

  test('"zzzz" shows No results and no Actions group', async () => {
    serve(() => json([]));
    openPalette(STOREFRONT_MEMBER);
    await type('zzzz');
    expect(el('command-palette-no-results')?.textContent).toBe('No results for "zzzz"');
    expect(el('command-palette-actions')).toBeNull();
  });

  test('"create atc" with nothing found offers Create ATC, highlighted, and hides No results', async () => {
    serve(() => json([]));
    openPalette(STOREFRONT_MEMBER);
    await type('create atc');
    expect(searches).toEqual(['create atc']);
    expect(itemIds()).toEqual(['command-palette-action-create-atc']);
    expect(selectedId()).toBe('command-palette-action-create-atc');
    expect(el('command-palette-no-results')).toBeNull();
  });

  test('a Viewer typing "create atc" with nothing found sees No results (AC8 8.1)', async () => {
    serve(() => json([]));
    openPalette({ slug: 'storefront', canCreate: false });
    await type('create atc');
    expect(el('command-palette-no-results')).not.toBeNull();
  });
});

describe('results come before actions (AC4)', () => {
  test('the Tests group sits above the Actions group and its row is highlighted', async () => {
    serve(() => json([row('test', TEST_ID, 'Create account')]));
    openPalette(STOREFRONT_MEMBER);
    await type('create');
    expect(itemIds()).toEqual([
      `command-palette-result-test-${TEST_ID}`,
      'command-palette-action-create-atc',
      'command-palette-action-create-test',
    ]);
    expect(selectedId()).toBe(`command-palette-result-test-${TEST_ID}`);
  });
});

describe('show Bugs of a Module (AC6, AC7, AC9)', () => {
  test('one Show Bugs entry per Module result, naming its Project, opening its filtered Bug Reports', async () => {
    serve(() => json([
      row('module', PAYMENTS, 'Payments'),
      row('module', BACK_OFFICE_PAYMENTS, 'Payments', 'back-office', 'Back office'),
    ]));
    openPalette({ slug: 'storefront', canCreate: false });
    await type('Payments');
    expect(itemIds()).toEqual([
      `command-palette-result-module-${PAYMENTS}`,
      `command-palette-result-module-${BACK_OFFICE_PAYMENTS}`,
      `command-palette-action-bugs-${PAYMENTS}`,
      `command-palette-action-bugs-${BACK_OFFICE_PAYMENTS}`,
    ]);
    expect(el(`command-palette-action-bugs-${PAYMENTS}`)?.textContent).toBe('Show Bugs in Payments· Storefront');
    expect(el(`command-palette-action-bugs-${BACK_OFFICE_PAYMENTS}`)?.textContent).toBe('Show Bugs in Payments· Back office');
    await act(async () => { el(`command-palette-action-bugs-${BACK_OFFICE_PAYMENTS}`)?.click(); });
    expect(pushed).toEqual([`/projects/back-office/bugs?module=${BACK_OFFICE_PAYMENTS}`]);
    expect(closes).toBe(1);
  });
});

describe('search failure (AC11)', () => {
  test('the error and Retry show and the matching create actions stay choosable', async () => {
    serve(() => new Response('{}', { status: 500 }));
    openPalette(STOREFRONT_MEMBER);
    await type('create');
    expect(el('command-palette-error')).not.toBeNull();
    expect(el('command-palette-retry')).not.toBeNull();
    expect(itemIds()).toEqual(['command-palette-action-create-atc', 'command-palette-action-create-test']);
    await act(async () => { el('command-palette-action-create-test')?.click(); });
    expect(pushed).toEqual(['/projects/storefront/tests/new']);
  });
});

describe('keyboard (AC10)', () => {
  test('Arrow Down walks results then actions, wraps to the first entry, and Enter runs the highlighted one', async () => {
    serve(() => json([row('test', TEST_ID, 'Create account')]));
    openPalette(STOREFRONT_MEMBER);
    await type('create');
    await press('ArrowDown');
    expect(selectedId()).toBe('command-palette-action-create-atc');
    await press('ArrowDown');
    expect(selectedId()).toBe('command-palette-action-create-test');
    await press('ArrowDown');
    expect(selectedId()).toBe(`command-palette-result-test-${TEST_ID}`);
    await press('ArrowUp');
    expect(selectedId()).toBe('command-palette-action-create-test');
    await press('Enter');
    expect(pushed).toEqual(['/projects/storefront/tests/new']);
  });
});

describe('the Project on screen (AI Tech Lead rulings 1 and 2)', () => {
  test('create actions follow the Project the screen publishes and leave with it', () => {
    const root = openPalette(STOREFRONT_MEMBER);
    expect(itemIds()).toEqual(['command-palette-action-create-atc', 'command-palette-action-create-test']);
    render(root, { slug: 'back-office', canCreate: true });
    act(() => { el('command-palette-action-create-atc')?.click(); });
    expect(pushed).toEqual(['/projects/back-office/atcs/new']);
  });

  test('a screen that stops publishing takes the create actions with it', () => {
    const root = openPalette(STOREFRONT_MEMBER);
    render(root, null);
    expect(el('command-palette-actions')).toBeNull();
  });

  test('the actions-only list does not claim to hold search results', () => {
    openPalette(STOREFRONT_MEMBER);
    expect(el('command-palette-results')).toBeNull();
    expect(el('command-palette-actions-list')).not.toBeNull();
  });

  test('choosing the form already on screen just closes the palette', () => {
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:3000/projects/storefront/atcs/new');
    openPalette(STOREFRONT_MEMBER);
    act(() => { el('command-palette-action-create-atc')?.click(); });
    expect(pushed).toEqual([]);
    expect(closes).toBe(1);
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:3000/');
  });
});

function FocusHarness() {
  const [open, setOpen] = useState(false);
  return (
    <PaletteProjectProvider>
      <Publisher slug="storefront" canCreate />
      <button type="button" data-testid="sidebar-search" onClick={() => setOpen(true)}>Search or jump to</button>
      <button type="button" data-testid="other-control">Other</button>
      <CommandPalette trigger={false} open={open} onOpenChange={setOpen} />
    </PaletteProjectProvider>
  );
}

function mountFocusHarness(strict = false) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(strict ? <StrictMode><FocusHarness /></StrictMode> : <FocusHarness />); });
  mounted.push({ container, root });
}

async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
}

async function openWithClick() {
  el('sidebar-search')?.focus();
  await act(async () => { el('sidebar-search')?.click(); });
  await settle();
}

async function openWithHotkey() {
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })); });
  await settle();
}

async function escape() {
  const target = document.activeElement ?? document.body;
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await settle();
}

function focusedId(): string | null {
  return (document.activeElement as HTMLElement | null)?.dataset.testid ?? null;
}

describe('focus after the palette closes (BK-2874, E10)', () => {
  test('Escape gives focus back to the sidebar control that opened the palette', async () => {
    mountFocusHarness();
    await openWithClick();
    expect(el('command-palette')).not.toBeNull();
    await escape();
    expect(el('command-palette')).toBeNull();
    expect(focusedId()).toBe('sidebar-search');
  });

  test('Escape after Ctrl+K gives focus back to the control that had it', async () => {
    mountFocusHarness();
    el('other-control')?.focus();
    await openWithHotkey();
    expect(el('command-palette')).not.toBeNull();
    await escape();
    expect(focusedId()).toBe('other-control');
  });

  test('Escape after Ctrl+K with nothing focused moves focus to the sidebar control', async () => {
    mountFocusHarness();
    (document.activeElement as HTMLElement | null)?.blur();
    await openWithHotkey();
    await escape();
    expect(focusedId()).toBe('sidebar-search');
  });

  test('choosing an action does not hand focus back to the opener', async () => {
    mountFocusHarness();
    await openWithClick();
    await act(async () => { el('command-palette-action-create-atc')?.click(); });
    await settle();
    expect(pushed).toEqual(['/projects/storefront/atcs/new']);
    expect(document.activeElement).toBe(document.body);
  });

  test('choosing the form already on screen closes the palette and gives focus back to the opener', async () => {
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:3000/projects/storefront/atcs/new');
    mountFocusHarness();
    await openWithClick();
    await act(async () => { el('command-palette-action-create-atc')?.click(); });
    await settle();
    expect(pushed).toEqual([]);
    expect(focusedId()).toBe('sidebar-search');
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:3000/');
  });

  test('under StrictMode the open palette keeps focus in its input', async () => {
    mountFocusHarness(true);
    await openWithClick();
    expect(document.activeElement?.hasAttribute('cmdk-input')).toBe(true);
    await escape();
    expect(focusedId()).toBe('sidebar-search');
  });
});

describe('a click outside the panel (BK-3097)', () => {
  async function clickOn(target: Element | null, pressedOn: Element | null = target) {
    await act(async () => {
      pressedOn!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      pressedOn!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      (target as HTMLElement).click();
    });
    await settle();
  }

  test('closes the palette and gives focus back to the control that opened it', async () => {
    mountFocusHarness();
    await openWithClick();
    elapse(1000);
    await clickOn(el('command-palette'));
    expect(el('command-palette') === null).toBe(true);
    expect(focusedId()).toBe('sidebar-search');
  });

  test('the second click of a double click on the opener keeps it open', async () => {
    mountFocusHarness();
    await openWithClick();
    await clickOn(el('command-palette'));
    expect(el('command-palette') !== null).toBe(true);
  });

  test('a drag from inside the panel released on the dimmed area keeps it open', async () => {
    mountFocusHarness();
    await openWithClick();
    elapse(1000);
    await clickOn(el('command-palette'), document.querySelector('[cmdk-input]'));
    expect(el('command-palette') !== null).toBe(true);
  });

  test('a press on the dimmed area does not take focus from the search input', async () => {
    mountFocusHarness();
    await openWithClick();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => { el('command-palette')!.dispatchEvent(press); });
    expect(press.defaultPrevented).toBe(true);
  });
});
