import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ExplorerOverlay } = await import('./explorer-overlay');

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

async function setup(initialFocus = '[data-testid="cancel"]') {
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
            children: [
              createElement('select', { 'key': 's', 'data-testid': 'target', 'disabled': true }),
              createElement('button', { 'key': 'c', 'type': 'button', 'data-testid': 'confirm' }, 'Delete'),
              createElement('button', { 'key': 'x', 'type': 'button', 'data-testid': 'cancel' }, 'Cancel'),
            ],
          })
        : null);
    });
  };
  await render(true);
  cleanup.push(() => { void act(() => root.unmount()); });
  return { row, render };
}

describe('bK-2783 — explorer overlay focus', () => {
  test('opening it moves focus to the named control inside a modal dialog', async () => {
    await setup();
    expect(focusedTestId()).toBe('cancel');
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.getAttribute('aria-label')).toBe('Move module');
    expect(dialog?.contains(document.activeElement)).toBe(true);
  });

  test('a disabled first choice falls through to the next control in the list', async () => {
    await setup('[data-testid="target"]:not(:disabled), [data-testid="cancel"]');
    expect(focusedTestId()).toBe('cancel');
  });

  test('escape and a click on the scrim close it; a click inside does not', async () => {
    await setup();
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
    const { render } = await setup();
    expect(focusedTestId()).toBe('cancel');
    await render(false);
    expect(byTestId('move-module-modal')).toBeNull();
    expect(focusedTestId()).toBe('module-row-m1');
  });

  test('a row that is gone takes no focus and nothing throws', async () => {
    const { row, render } = await setup();
    row.remove();
    await render(false);
    expect(focusedTestId()).not.toBe('module-row-m1');
  });
});
