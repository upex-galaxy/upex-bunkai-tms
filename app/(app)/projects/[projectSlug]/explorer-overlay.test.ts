import type { ReactElement } from 'react';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: () => {}, refresh: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));
void mock.module('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));
void mock.module('@app/(app)/atcs/actions', () => ({ revalidateAfterArchiveChange: async () => {} }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { EXPLORER_INITIAL_FOCUS, ExplorerOverlay } = await import('./explorer-overlay');
const { DeleteModuleDialog } = await import('./delete-module-dialog');
const { DeleteUserStoryDialog } = await import('./delete-user-story-dialog');
const { MoveModuleDialog } = await import('./move-module-dialog');

let closes = 0;
const onClose = () => { closes += 1; };
let cleanup: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanup) { fn(); }
  cleanup = [];
  closes = 0;
  document.body.innerHTML = '';
});

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

function focusedTestId(): string | null {
  return (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? null;
}

const FAKE_DIALOG = [
  createElement('select', { 'key': 's', 'data-testid': 'target', 'disabled': true }),
  createElement('button', { 'key': 'c', 'type': 'button', 'data-testid': 'confirm' }, 'Delete'),
  createElement('button', { 'key': 'x', 'type': 'button', 'data-testid': 'cancel' }, 'Cancel'),
];

async function setup(initialFocus: string, children: ReactElement | ReactElement[] = FAKE_DIALOG) {
  const row = document.createElement('button');
  row.setAttribute('data-testid', 'module-row-m1');
  document.body.appendChild(row);
  row.focus();

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = async (open: boolean) => {
    await act(async () => {
      root.render(open
        ? createElement(ExplorerOverlay, {
            testId: 'move-module-modal',
            label: 'Move module',
            panelClassName: 'max-w-[420px]',
            initialFocus,
            returnFocusTo: () => document.querySelector<HTMLElement>('[data-testid="module-row-m1"]'),
            onClose,
            children,
          })
        : null);
    });
  };
  await render(true);
  cleanup.push(() => { void act(() => root.unmount()); });
  return { row, render };
}

async function pressTab(shiftKey: boolean): Promise<boolean> {
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
  await act(async () => { document.dispatchEvent(event); });
  return event.defaultPrevented;
}

const MODULE = { id: 'm1', name: 'Checkout', path: 'checkout', parent_module_id: null };
const OTHER = { id: 'm2', name: 'Payments', path: 'payments', parent_module_id: null };

describe('bK-2783 — explorer overlay focus', () => {
  test('opening it moves focus to the named control inside a modal dialog', async () => {
    await setup('[data-testid="cancel"]');
    expect(focusedTestId()).toBe('cancel');
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.getAttribute('aria-label')).toBe('Move module');
    expect(dialog?.contains(document.activeElement)).toBe(true);
  });

  test('a selector list focuses its first enabled match in document order', async () => {
    await setup('[data-testid="target"]:not(:disabled), [data-testid="cancel"]');
    expect(focusedTestId()).toBe('cancel');
  });

  test('escape and a click on the scrim close it; a click inside does not', async () => {
    await setup('[data-testid="cancel"]');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(closes).toBe(1);
    await act(async () => { byTestId('confirm')!.click(); });
    expect(closes).toBe(1);
    await act(async () => { byTestId('move-module-modal')!.click(); });
    expect(closes).toBe(2);
  });

  test('closing it gives focus back to the explorer row', async () => {
    const { render } = await setup('[data-testid="cancel"]');
    expect(focusedTestId()).toBe('cancel');
    await render(false);
    expect(byTestId('move-module-modal')).toBeNull();
    expect(focusedTestId()).toBe('module-row-m1');
  });

  test('a row that is gone takes no focus and closing does not throw', async () => {
    const { row, render } = await setup('[data-testid="cancel"]');
    row.remove();
    await render(false);
    expect(byTestId('move-module-modal')).toBeNull();
    expect(focusedTestId()).not.toBe('module-row-m1');
  });
});

describe('bK-2783 — the real explorer dialogs', () => {
  test('delete module opens on Cancel', async () => {
    await setup(EXPLORER_INITIAL_FOCUS.deleteModule, createElement(DeleteModuleDialog, {
      moduleId: 'm1',
      moduleName: 'Checkout',
      subModuleCount: 0,
      atcCount: 0,
      onCancel: () => {},
    }));
    expect(focusedTestId()).toBe('delete-module-cancel');
  });

  test('remove story opens on Cancel', async () => {
    await setup(EXPLORER_INITIAL_FOCUS.removeStory, createElement(DeleteUserStoryDialog, {
      storyId: 's1',
      storyTitle: 'Checkout total',
      onCancel: () => {},
    }));
    expect(focusedTestId()).toBe('delete-user-story-cancel');
  });

  test('move opens on the destination picker when there is a destination', async () => {
    await setup(EXPLORER_INITIAL_FOCUS.moveModule, createElement(MoveModuleDialog, {
      source: MODULE,
      modules: [MODULE, OTHER],
      onCancel: () => {},
    }));
    expect(focusedTestId()).toBe('move-module-target');
  });

  test('move with no destination opens on Cancel and Tab and Shift+Tab stay inside', async () => {
    await setup(EXPLORER_INITIAL_FOCUS.moveModule, createElement(MoveModuleDialog, {
      source: MODULE,
      modules: [MODULE],
      onCancel: () => {},
    }));
    expect(focusedTestId()).toBe('move-module-cancel');
    expect(await pressTab(true)).toBe(true);
    expect(focusedTestId()).toBe('move-module-cancel');
    expect(await pressTab(false)).toBe(true);
    expect(focusedTestId()).toBe('move-module-cancel');
  });
});
