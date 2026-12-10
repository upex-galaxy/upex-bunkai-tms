import type { ModuleTreeNode, UserStoryWithChildren } from '@lib/types';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register({ url: 'http://localhost:3000/' });
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: () => {}, refresh: () => {} };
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

const STORY: UserStoryWithChildren = {
  id: 'live',
  module_id: 'checkout',
  project_id: 'p',
  title: 'Story live',
  description: null,
  external_id: null,
  external_url: null,
  status: 'draft',
  created_at: AT,
  archived_at: null,
  acceptance_criteria: [],
  atcs: [],
};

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
  user_stories: [STORY],
  atcs: [],
}];

const calls: string[] = [];
const copied: string[] = [];
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: { writeText: async (text: string) => { copied.push(text); } },
});

let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

async function render() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(Sidebar, {
      projectSlug: 'storefront',
      projectName: 'Storefront',
      tree: TREE,
      canCreate: true,
      onRenameModule: () => { calls.push('rename'); },
      onEditUserStory: () => { calls.push('edit'); },
      onDeleteUserStory: () => { calls.push('remove'); },
    }));
  });
  mounted.push({ container, root });
  return container;
}

function byTestId(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

async function openMenu(container: HTMLElement, rowTestId: string) {
  const row = byTestId(container, rowTestId)!;
  row.focus();
  await act(async () => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 0, clientY: 0 }));
  });
}

async function press(init: KeyboardEventInit) {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  });
}

afterEach(async () => {
  for (const { container, root } of mounted) {
    await act(async () => { root.unmount(); });
    container.remove();
  }
  mounted = [];
  calls.length = 0;
  copied.length = 0;
});

describe('Explorer context menu: the shortcuts it prints do what they say', () => {
  test('E edits the User story', async () => {
    const container = await render();
    await openMenu(container, 'story-row-live');
    await press({ key: 'e' });
    expect(calls).toEqual(['edit']);
    expect(byTestId(container, 'explorer-context-menu')).toBeNull();
  });

  test('Backspace removes the User story and F2 renames the Module', async () => {
    const container = await render();
    await openMenu(container, 'story-row-live');
    await press({ key: 'Backspace' });
    expect(calls).toEqual(['remove']);

    await openMenu(container, 'module-row-checkout');
    await press({ key: 'F2' });
    expect(calls).toEqual(['remove', 'rename']);
  });

  test('Cmd+C and Ctrl+C copy the ID', async () => {
    const container = await render();
    await openMenu(container, 'story-row-live');
    await press({ key: 'c', metaKey: true });
    expect(copied).toEqual(['live']);

    await openMenu(container, 'story-row-live');
    await press({ key: 'c', ctrlKey: true });
    expect(copied).toEqual(['live', 'live']);
  });

  test('a key with no entry, or an entry that is disabled, leaves the menu open', async () => {
    const container = await render();
    await openMenu(container, 'module-row-checkout');
    await press({ key: 'd', metaKey: true });
    await press({ key: 'x' });
    expect(calls).toEqual([]);
    expect(byTestId(container, 'explorer-context-menu')).not.toBeNull();
  });
});
