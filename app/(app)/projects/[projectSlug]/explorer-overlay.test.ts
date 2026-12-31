import type { ReactElement } from 'react';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: () => {}, refresh: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));
void mock.module('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));
void mock.module('@app/(app)/atcs/actions', () => ({ revalidateAfterArchiveChange: async () => {}, revalidateAfterAtcCreated: async () => {}, revalidateAfterAtcBulkEdit: async () => {} }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { EXPLORER_INITIAL_FOCUS, ExplorerOverlay } = await import('./explorer-overlay');
const { DeleteModuleDialog } = await import('./delete-module-dialog');
const { DeleteUserStoryDialog } = await import('./delete-user-story-dialog');
const { MoveModuleDialog } = await import('./move-module-dialog');
const { MoveUserStoryDialog } = await import('./move-user-story-dialog');
const { CreateModuleForm } = await import('./create-module-form');
const { RenameModuleForm } = await import('./rename-module-form');
const { DuplicateModuleDialog } = await import('./duplicate-module-dialog');
const { RestoreModuleDialog } = await import('./restore-module-dialog');
const { RestoreUserStoryDialog } = await import('./restore-user-story-dialog');
const { UserStoryForm } = await import('./user-story-form');
const { AcceptanceCriteriaPanel } = await import('./acceptance-criteria-panel');
const { ImportFromJiraDialog } = await import('./import-from-jira-dialog');
const { CreateEnvironmentForm } = await import('./create-environment-form');
const { RenameEnvironmentForm } = await import('./rename-environment-form');
const { DeleteEnvironmentDialog } = await import('./delete-environment-dialog');

const realFetch = globalThis.fetch;
globalThis.fetch = (async () => new Promise(() => {})) as unknown as typeof globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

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

describe('bK-2791 — every other explorer overlay', () => {
  const noop = () => {};
  const cases: Array<[string, string, ReactElement, string]> = [
    ['new module', EXPLORER_INITIAL_FOCUS.createModule, createElement(CreateModuleForm, { projectId: 'p1', parentModuleId: null, onCreated: noop, onCancel: noop }), 'create-module-name'],
    ['rename module', EXPLORER_INITIAL_FOCUS.renameModule, createElement(RenameModuleForm, { moduleId: 'm1', initialName: 'Checkout', initialDescription: null, onUpdated: noop, onCancel: noop }), 'rename-module-name'],
    ['duplicate module', EXPLORER_INITIAL_FOCUS.duplicateModule, createElement(DuplicateModuleDialog, { moduleId: 'm1', moduleName: 'Checkout', siblings: [], onDuplicated: noop, onPendingChange: noop, onCancel: noop }), 'duplicate-module-name'],
    ['restore module', EXPLORER_INITIAL_FOCUS.restoreModule, createElement(RestoreModuleDialog, { moduleId: 'm1', moduleName: 'Checkout', onRestored: noop, onCancel: noop }), 'restore-module-cancel'],
    ['restore user story', EXPLORER_INITIAL_FOCUS.restoreStory, createElement(RestoreUserStoryDialog, { storyId: 's1', storyTitle: 'Pay by card', onRestored: noop, onCancel: noop }), 'restore-user-story-cancel'],
    ['move user story', EXPLORER_INITIAL_FOCUS.moveStory, createElement(MoveUserStoryDialog, { storyId: 's1', storyTitle: 'Pay by card', currentModuleId: 'm1', modules: [MODULE, OTHER], onMoved: noop, onPendingChange: noop, onCancel: noop }), 'move-user-story-target'],
    ['move user story with no destination', EXPLORER_INITIAL_FOCUS.moveStory, createElement(MoveUserStoryDialog, { storyId: 's1', storyTitle: 'Pay by card', currentModuleId: 'm1', modules: [MODULE], onMoved: noop, onPendingChange: noop, onCancel: noop }), 'move-user-story-cancel'],
    ['new user story', EXPLORER_INITIAL_FOCUS.userStory, createElement(UserStoryForm, { moduleId: 'm1', onSaved: noop, onCancel: noop }), 'user-story-title'],
    ['manage criteria', EXPLORER_INITIAL_FOCUS.manageCriteria, createElement(AcceptanceCriteriaPanel, { storyId: 's1', storyTitle: 'Checkout total', initialStatus: 'draft', onCancel: noop }), 'ac-new-title'],
    ['import from Jira', EXPLORER_INITIAL_FOCUS.importFromJira, createElement(ImportFromJiraDialog, { projectId: 'p1', onClose: noop }), 'import-jql'],
    ['new environment', EXPLORER_INITIAL_FOCUS.createEnvironment, createElement(CreateEnvironmentForm, { projectId: 'p1', onCreated: noop, onCancel: noop }), 'create-environment-name'],
    ['rename environment', EXPLORER_INITIAL_FOCUS.renameEnvironment, createElement(RenameEnvironmentForm, { environmentId: 'e1', initialName: 'Staging', onUpdated: noop, onCancel: noop }), 'rename-environment-name'],
    ['remove environment', EXPLORER_INITIAL_FOCUS.removeEnvironment, createElement(DeleteEnvironmentDialog, { environmentId: 'e1', environmentName: 'Staging', onDeleted: noop, onCancel: noop }), 'delete-environment-cancel'],
  ];

  for (const [name, initialFocus, dialog, expected] of cases) {
    test(`${name} opens on ${expected} and gives focus back to the explorer on close`, async () => {
      const { render } = await setup(initialFocus, dialog);
      expect(document.querySelector('[role="dialog"]')?.querySelector(initialFocus)?.getAttribute('data-testid')).toBe(expected);
      expect(focusedTestId()).toBe(expected);
      await render(false);
      expect(focusedTestId()).toBe('module-row-m1');
    });
  }

  test('a textarea is part of the Tab cycle, so Shift+Tab from the Jira query stays inside', async () => {
    await setup(EXPLORER_INITIAL_FOCUS.importFromJira, createElement(ImportFromJiraDialog, { projectId: 'p1', onClose: noop }));
    expect(focusedTestId()).toBe('import-jql');
    expect(await pressTab(true)).toBe(true);
  });
});
