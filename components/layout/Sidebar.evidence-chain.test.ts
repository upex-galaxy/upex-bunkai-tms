import type { ModuleTreeNode, UserStoryWithChildren } from '@lib/types';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register({ url: 'http://localhost:3000/' });
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pushes: string[] = [];
const router = { push: (href: string) => { pushes.push(href); }, refresh: () => {} };
void mock.module('next/navigation', () => ({
  useRouter: () => router,
}));

const { act, createElement } = await import('react');
void mock.module('next/link', () => ({
  default: ({ children, href, ...rest }: { children: never, href: string }) => createElement('a', { href, ...rest }, children),
}));

const { createRoot } = await import('react-dom/client');
const { Sidebar } = await import('@components/layout/Sidebar');

const AT = '2026-11-05T10:30:00+00:00';

function story(id: string, archivedAt: string | null): UserStoryWithChildren {
  return {
    id,
    module_id: 'checkout',
    project_id: 'p',
    title: `Story ${id}`,
    description: null,
    external_id: null,
    external_url: null,
    status: 'draft',
    created_at: AT,
    archived_at: archivedAt,
    acceptance_criteria: [],
    atcs: [],
  };
}

const TREE: ModuleTreeNode[] = [{
  id: 'checkout',
  project_id: 'p',
  parent_module_id: null,
  path: 'checkout',
  name: 'Checkout',
  position: 0,
  description: null,
  created_at: AT,
  archived_at: null,
  children: [],
  user_stories: [story('live', null), story('gone', AT)],
  atcs: [],
}];

let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

async function render(canCreate: boolean) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(Sidebar, {
      projectSlug: 'storefront',
      projectName: 'Storefront',
      tree: TREE,
      canCreate,
      onEditUserStory: () => {},
      onDeleteUserStory: () => {},
      onManageCriteria: () => {},
    }));
  });
  mounted.push({ container, root });
  return container;
}

function byTestId(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

async function openStoryMenu(container: HTMLElement, storyId: string) {
  await act(async () => {
    byTestId(container, `story-row-${storyId}`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }));
  });
}

function menuItems(container: HTMLElement): (string | null)[] {
  return [...byTestId(container, 'explorer-context-menu')!.querySelectorAll('[role="menuitem"]')].map(i => i.getAttribute('data-testid'));
}

afterEach(async () => {
  for (const { container, root } of mounted) {
    await act(async () => { root.unmount(); });
    container.remove();
  }
  mounted = [];
  pushes.length = 0;
  window.history.replaceState(null, '', '/');
});

describe('Explorer User Story menu: View evidence chain', () => {
  test('a Viewer gets the entry next to Copy ID and it opens the Story chain', async () => {
    const container = await render(false);
    await openStoryMenu(container, 'live');

    expect(menuItems(container)).toEqual(['ctx-view-evidence-chain', 'ctx-copy-id']);
    await act(async () => {
      byTestId(container, 'ctx-view-evidence-chain')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(pushes).toEqual(['/projects/storefront/traceability?story=live']);
    expect(byTestId(container, 'explorer-context-menu')).toBeNull();
  });

  test('a Member gets the entry first, above the editing entries', async () => {
    const container = await render(true);
    await openStoryMenu(container, 'live');

    expect(menuItems(container)).toEqual(['ctx-view-evidence-chain', 'ctx-manage-criteria', 'ctx-edit', 'ctx-copy-id', 'ctx-remove']);
  });

  test('an archived Story keeps only Copy ID', async () => {
    const container = await render(true);
    await openStoryMenu(container, 'gone');

    expect(menuItems(container)).toEqual(['ctx-copy-id']);
  });

  test('choosing it on the Story already shown keeps its filters and navigates nowhere', async () => {
    window.history.replaceState(null, '', '/projects/storefront/traceability?story=live&result=fail');
    const container = await render(false);
    await openStoryMenu(container, 'live');
    await act(async () => {
      byTestId(container, 'ctx-view-evidence-chain')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(pushes).toEqual([]);
    expect(window.location.search).toBe('?story=live&result=fail');
  });
});

describe('Explorer context menu from the keyboard', () => {
  async function openFromKeyboard(container: HTMLElement, rowTestId: string) {
    const row = byTestId(container, rowTestId)!;
    row.focus();
    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 0, clientY: 0 }));
    });
    return row;
  }

  async function press(key: string) {
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  }

  function focusedTestId(): string | null {
    return document.activeElement?.getAttribute('data-testid') ?? null;
  }

  test('opening the menu moves focus to its first entry', async () => {
    const container = await render(true);
    await openFromKeyboard(container, 'story-row-live');

    expect(focusedTestId()).toBe('ctx-view-evidence-chain');
  });

  test('arrow keys, Home and End move between the entries and wrap', async () => {
    const container = await render(true);
    await openFromKeyboard(container, 'story-row-live');

    await press('ArrowDown');
    expect(focusedTestId()).toBe('ctx-manage-criteria');
    await press('End');
    expect(focusedTestId()).toBe('ctx-remove');
    await press('ArrowDown');
    expect(focusedTestId()).toBe('ctx-view-evidence-chain');
    await press('ArrowUp');
    expect(focusedTestId()).toBe('ctx-remove');
    await press('Home');
    expect(focusedTestId()).toBe('ctx-view-evidence-chain');
  });

  test('arrow keys skip an entry that cannot be chosen', async () => {
    const container = await render(true);
    await openFromKeyboard(container, 'module-row-checkout');

    expect(focusedTestId()).toBe('ctx-open');
    await press('ArrowDown');
    expect(focusedTestId()).toBe('ctx-copy-id');
  });

  test('Escape closes the menu and gives focus back to the row', async () => {
    const container = await render(true);
    await openFromKeyboard(container, 'story-row-live');

    await press('ArrowDown');
    await press('Escape');
    expect(byTestId(container, 'explorer-context-menu')).toBeNull();
    expect(focusedTestId()).toBe('story-row-live');
  });

  test('Tab closes the menu and gives focus back to the row', async () => {
    const container = await render(true);
    await openFromKeyboard(container, 'story-row-live');

    await press('Tab');
    expect(byTestId(container, 'explorer-context-menu')).toBeNull();
    expect(focusedTestId()).toBe('story-row-live');
  });

  test('a click outside closes the menu and gives focus back to the row', async () => {
    const container = await render(true);
    await openFromKeyboard(container, 'story-row-live');

    const overlay = byTestId(container, 'explorer-context-menu')!.previousElementSibling!;
    await act(async () => {
      overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(byTestId(container, 'explorer-context-menu')).toBeNull();
    expect(focusedTestId()).toBe('story-row-live');
  });

  test('choosing an entry leaves focus to what the entry opens, never the row behind it', async () => {
    const container = await render(true);
    await openFromKeyboard(container, 'story-row-live');

    await press('End');
    await act(async () => {
      byTestId(container, 'ctx-remove')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(byTestId(container, 'explorer-context-menu')).toBeNull();
    expect(focusedTestId()).not.toBe('story-row-live');
  });
});
