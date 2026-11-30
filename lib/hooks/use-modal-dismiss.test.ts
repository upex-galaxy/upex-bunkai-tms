import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement, StrictMode, useEffect, useRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useModalDismiss } = await import('./use-modal-dismiss');

let closes = 0;
const onClose = () => { closes += 1; };
let cleanup: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanup) { fn(); }
  cleanup = [];
  closes = 0;
  document.body.innerHTML = '';
});

function Dialog({ open }: { open: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalDismiss(open, onClose, ref);
  if (!open) { return null; }
  return createElement('div', { ref, 'role': 'dialog', 'data-testid': 'dialog' }, createElement('button', { 'type': 'button', 'data-testid': 'first' }, 'First'), createElement('button', { 'type': 'button', 'data-testid': 'last' }, 'Last'));
}

function FocusingDialog() {
  const ref = useRef<HTMLDivElement>(null);
  useModalDismiss(true, onClose, ref);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-testid="first"]')?.focus();
  }, []);
  return createElement('div', { ref, role: 'dialog' }, createElement('button', { 'type': 'button', 'data-testid': 'first' }, 'First'));
}

function focusedTestId(): string | null {
  return (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? null;
}

async function mount() {
  const trigger = document.createElement('button');
  trigger.setAttribute('data-testid', 'trigger');
  document.body.appendChild(trigger);
  trigger.focus();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  cleanup.push(() => { act(() => root.unmount()); });
  const render = async (node: ReturnType<typeof createElement> | null) => {
    await act(async () => { root.render(node); });
  };
  return { trigger, render };
}

function press(key: string, shiftKey = false) {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
}

describe('useModalDismiss', () => {
  test('Escape closes the dialog', async () => {
    const { render } = await mount();
    await render(createElement(Dialog, { open: true }));
    press('Escape');
    expect(closes).toBe(1);
  });

  test('Tab from the last control wraps to the first, Shift+Tab from the first to the last', async () => {
    const { render } = await mount();
    await render(createElement(Dialog, { open: true }));
    document.querySelector<HTMLElement>('[data-testid="last"]')!.focus();
    press('Tab');
    expect(focusedTestId()).toBe('first');
    press('Tab', true);
    expect(focusedTestId()).toBe('last');
  });

  test('closing through open=false gives focus back to the trigger', async () => {
    const { render } = await mount();
    await render(createElement(Dialog, { open: true }));
    document.querySelector<HTMLElement>('[data-testid="first"]')!.focus();
    await render(createElement(Dialog, { open: false }));
    expect(focusedTestId()).toBe('trigger');
  });

  test('a dialog its parent unmounts while open gives focus back to the trigger', async () => {
    const { render } = await mount();
    await render(createElement(Dialog, { open: true }));
    document.querySelector<HTMLElement>('[data-testid="first"]')!.focus();
    await render(null);
    expect(focusedTestId()).toBe('trigger');
  });

  test('a dialog that moves focus inside when it opens still gives focus back to the opener, under StrictMode too', async () => {
    const { render } = await mount();
    await render(createElement(StrictMode, null, createElement(FocusingDialog)));
    expect(focusedTestId()).toBe('first');
    await render(null);
    expect(focusedTestId()).toBe('trigger');
  });

  test('an unmount does not take focus back from where the parent already moved it', async () => {
    const { render } = await mount();
    const elsewhere = document.createElement('button');
    elsewhere.setAttribute('data-testid', 'elsewhere');
    document.body.appendChild(elsewhere);
    await render(createElement(Dialog, { open: true }));
    elsewhere.focus();
    await render(null);
    expect(focusedTestId()).toBe('elsewhere');
  });
});
