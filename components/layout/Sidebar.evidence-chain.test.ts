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
