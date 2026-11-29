import type { ModuleTreeNode, UserStoryWithChildren } from '@lib/types';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pushes: string[] = [];
const router = { push: (href: string) => { pushes.push(href); }, refresh: () => {} };
void mock.module('next/navigation', () => ({
  useRouter: () => router,
}));

const AT = '2026-11-01T10:00:00+00:00';

function story(id: string, title: string, extra: Partial<UserStoryWithChildren> = {}): UserStoryWithChildren {
  return {
    id,
    module_id: 'm',
    project_id: 'p',
    title,
    description: null,
    external_id: null,
    external_url: null,
    status: 'draft',
    created_at: AT,
    archived_at: null,
    acceptance_criteria: [],
    atcs: [],
    ...extra,
  };
}

function mod(id: string, name: string, stories: UserStoryWithChildren[]): ModuleTreeNode {
  return {
    id,
    project_id: 'p',
    parent_module_id: null,
    path: id,
    name,
    position: 0,
    description: null,
    created_at: AT,
    archived_at: null,
    children: [],
    user_stories: stories,
    atcs: [],
  };
}

const STOREFRONT = [
  mod('checkout', 'Checkout', [
    story('us104', 'Password reset', { external_id: 'US-104' }),
    story('us118', 'Cart totals', { external_id: 'US-118', created_at: '2026-11-02T10:00:00+00:00' }),
  ]),
  mod('search', 'Search', [story('us127', 'Weekly digests', { external_id: 'US-127' })]),
];

const workbench = { tree: STOREFRONT, projectSlug: 'storefront' };
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({
  useWorkbench: () => workbench,
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { KEYBOARD_PICK_DELAY_MS, TraceabilityStoryPicker } = await import('@components/traceability/TraceabilityStoryPicker');

let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

interface PickerProps { userStoryId: string | null, scope: string | null }

function element(props: PickerProps) {
  return createElement(TraceabilityStoryPicker, { ...props, children: createElement('div', { 'data-testid': 'chain' }) });
}

async function render(props: PickerProps, tree: ModuleTreeNode[] = STOREFRONT) {
  workbench.tree = tree;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element(props));
  });
  mounted.push({ container, root });
  return { container, rerender: async (next: PickerProps) => act(async () => { root.render(element(next)); }) };
}

function picker(container: HTMLElement): HTMLSelectElement | null {
  return container.querySelector('[data-testid="traceability-story-picker"]');
}

function optionLabels(select: HTMLSelectElement): string[] {
  return [...select.querySelectorAll('option')].filter(o => o.value !== '').map(o => o.textContent ?? '');
}

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function key(select: HTMLSelectElement, name: string) {
  await act(async () => {
    select.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  });
}

async function arrowTo(select: HTMLSelectElement, value: string) {
  await key(select, 'ArrowDown');
  await choose(select, value);
}

async function wait(ms: number) {
  await act(async () => { await Bun.sleep(ms); });
}

afterEach(async () => {
  for (const { container, root } of mounted) {
    await act(async () => { root.unmount(); });
    container.remove();
  }
  mounted = [];
  pushes.length = 0;
});

describe('TraceabilityStoryPicker', () => {
  test('lists every live Story with a visible label and picks none until asked', async () => {
    const { container } = await render({ userStoryId: null, scope: null });
    const select = picker(container)!;

    expect(container.querySelector('label[for="traceability-story-picker"]')?.textContent).toBe('User story');
    expect(optionLabels(select)).toEqual(['US-104 Password reset', 'US-118 Cart totals', 'US-127 Weekly digests']);
    expect([...select.querySelectorAll('optgroup')].map(g => g.label)).toEqual(['Checkout', 'Search']);
    expect(select.value).toBe('');
    expect(container.querySelector('[data-testid="chain"]')).not.toBeNull();
  });

  test('shows the picked Story as selected', async () => {
    const { container } = await render({ userStoryId: 'us118', scope: null });
    expect(picker(container)!.value).toBe('us118');
  });

  test('picking writes only the Story and the scope into the address', async () => {
    const { container } = await render({ userStoryId: 'us104', scope: 'checkout' });
    await choose(picker(container)!, 'us118');
    expect(pushes).toEqual(['/projects/storefront/traceability?story=us118&scope=checkout']);
  });

  test('picking the Story already shown navigates nowhere', async () => {
    const { container } = await render({ userStoryId: 'us104', scope: null });
    await choose(picker(container)!, 'us104');
    expect(pushes).toEqual([]);
  });

  test('a Module scope lists only the Stories directly inside it', async () => {
    const { container } = await render({ userStoryId: null, scope: 'checkout' });
    expect(optionLabels(picker(container)!)).toEqual(['US-104 Password reset', 'US-118 Cart totals']);
  });

  test('an unknown scope is ignored and dropped from the next address', async () => {
    const { container } = await render({ userStoryId: null, scope: 'not-a-module' });
    const select = picker(container)!;
    expect(optionLabels(select)).toHaveLength(3);
    await choose(select, 'us127');
    expect(pushes).toEqual(['/projects/storefront/traceability?story=us127']);
  });

  test('a Story the picker does not list shows no selection', async () => {
    const { container } = await render({ userStoryId: 'archived-story', scope: null });
    expect(picker(container)!.value).toBe('');
    expect(container.querySelector('[data-testid="chain"]')).not.toBeNull();
  });

  test('a Project without live Stories reads that it has none and shows no picker', async () => {
    const { container } = await render({ userStoryId: null, scope: null }, [mod('empty', 'Empty', [story('gone', 'Gone', { archived_at: AT })])]);
    expect(picker(container)).toBeNull();
    expect(container.querySelector('[data-testid="chain"]')).toBeNull();
    expect(container.querySelector('[data-testid="traceability-no-stories"]')?.textContent).toBe('No user stories yetThis project has no user stories yet.');
  });

  test('a direct address in a Project without live Stories still shows its chain', async () => {
    const { container } = await render({ userStoryId: 'gone', scope: null }, []);
    expect(picker(container)).toBeNull();
    expect(container.querySelector('[data-testid="chain"]')).not.toBeNull();
  });

  test('follows the address when the Story changes, as on Back and Forward', async () => {
    const { container, rerender } = await render({ userStoryId: 'us104', scope: null });
    await rerender({ userStoryId: 'us127', scope: null });
    expect(picker(container)!.value).toBe('us127');
    await rerender({ userStoryId: null, scope: null });
    expect(picker(container)!.value).toBe('');
  });

  test('a pick that never lands leaves the committed Story selected', async () => {
    const { container } = await render({ userStoryId: 'us104', scope: null });
    await choose(picker(container)!, 'us118');
    expect(pushes).toEqual(['/projects/storefront/traceability?story=us118']);
    expect(picker(container)!.value).toBe('us104');
  });

  test('arrowing through the list opens only the Story it stops on', async () => {
    const { container } = await render({ userStoryId: 'us104', scope: null });
    const select = picker(container)!;
    await arrowTo(select, 'us118');
    await arrowTo(select, 'us127');
    expect(pushes).toEqual([]);
    expect(select.value).toBe('us127');
    await wait(KEYBOARD_PICK_DELAY_MS + 100);
    expect(pushes).toEqual(['/projects/storefront/traceability?story=us127']);
  });

  test('Enter opens the Story reached by keyboard at once', async () => {
    const { container } = await render({ userStoryId: 'us104', scope: null });
    const select = picker(container)!;
    await arrowTo(select, 'us118');
    await key(select, 'Enter');
    expect(pushes).toEqual(['/projects/storefront/traceability?story=us118']);
    await wait(KEYBOARD_PICK_DELAY_MS + 100);
    expect(pushes).toHaveLength(1);
  });

  test('leaving the picker opens the Story reached by keyboard', async () => {
    const { container } = await render({ userStoryId: 'us104', scope: null });
    const select = picker(container)!;
    await arrowTo(select, 'us127');
    await act(async () => { select.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(pushes).toEqual(['/projects/storefront/traceability?story=us127']);
  });

  test('arrowing back to the Story already shown navigates nowhere', async () => {
    const { container } = await render({ userStoryId: 'us104', scope: null });
    const select = picker(container)!;
    await arrowTo(select, 'us118');
    await arrowTo(select, 'us104');
    await wait(KEYBOARD_PICK_DELAY_MS + 100);
    expect(pushes).toEqual([]);
    expect(select.value).toBe('us104');
  });
});
