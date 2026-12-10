import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let clockSkew = 0;
const realNow = performance.now.bind(performance);
performance.now = () => realNow() + clockSkew;
afterAll(() => { performance.now = realNow; });
function elapse(ms: number) { clockSkew += ms; }

const { act, createElement, StrictMode, useEffect, useRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { backdropDismissProps, useGuardedDismiss, useModalDismiss } = await import('./use-modal-dismiss');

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

  test('Shift+Tab from the focused container itself wraps to the last control', async () => {
    const { render } = await mount();
    await render(createElement(Dialog, { open: true }));
    const dialog = document.querySelector<HTMLElement>('[data-testid="dialog"]')!;
    dialog.tabIndex = -1;
    dialog.focus();
    expect(focusedTestId()).toBe('dialog');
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

describe('useGuardedDismiss', () => {
  let dismiss: () => void = () => {};

  function Guarded({ open }: { open: boolean }) {
    dismiss = useGuardedDismiss(open, onClose);
    return null;
  }

  test('ignores a dismissal in the first 500 ms after opening and passes it after', async () => {
    const { render } = await mount();
    await render(createElement(Guarded, { open: true }));
    dismiss();
    elapse(499);
    dismiss();
    expect(closes).toBe(0);
    elapse(1);
    dismiss();
    expect(closes).toBe(1);
  });

  test('ignores a dismissal before the dialog has opened', async () => {
    const { render } = await mount();
    await render(createElement(Guarded, { open: false }));
    elapse(1000);
    dismiss();
    expect(closes).toBe(0);
  });

  test('reopening starts the window again', async () => {
    const { render } = await mount();
    await render(createElement(Guarded, { open: true }));
    elapse(1000);
    await render(createElement(Guarded, { open: false }));
    await render(createElement(Guarded, { open: true }));
    dismiss();
    expect(closes).toBe(0);
    elapse(500);
    dismiss();
    expect(closes).toBe(1);
  });
});

describe('backdropDismissProps (BK-3104)', () => {
  function Backdrop() {
    return createElement('div', { 'data-testid': 'backdrop', ...backdropDismissProps(onClose) }, createElement('div', { 'data-testid': 'panel' }, createElement('input', { 'data-testid': 'field' })));
  }

  function at(id: string) { return document.querySelector(`[data-testid="${id}"]`) as HTMLElement; }

  async function gesture(down: string, up: string, clickOn: string | null) {
    await act(async () => {
      at(down).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      at(up).dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      if (clickOn) { at(clickOn).click(); }
    });
  }

  test('press and release on the backdrop close it', async () => {
    const { render } = await mount();
    await render(createElement(Backdrop));
    await gesture('backdrop', 'backdrop', 'backdrop');
    expect(closes).toBe(1);
  });

  test('a press inside the panel released on the backdrop keeps it open', async () => {
    const { render } = await mount();
    await render(createElement(Backdrop));
    await gesture('field', 'backdrop', 'backdrop');
    expect(closes).toBe(0);
  });

  test('a press on the backdrop released inside the panel keeps it open', async () => {
    const { render } = await mount();
    await render(createElement(Backdrop));
    await gesture('backdrop', 'field', 'backdrop');
    expect(closes).toBe(0);
  });

  test('a click inside the panel does not close it', async () => {
    const { render } = await mount();
    await render(createElement(Backdrop));
    await gesture('panel', 'panel', 'panel');
    expect(closes).toBe(0);
  });

  test('a click with no pointer events, as assistive tech sends it, closes it', async () => {
    const { render } = await mount();
    await render(createElement(Backdrop));
    await act(async () => { at('backdrop').click(); });
    expect(closes).toBe(1);
  });

  test('a rejected drag does not poison the next plain click', async () => {
    const { render } = await mount();
    await render(createElement(Backdrop));
    await gesture('field', 'backdrop', 'backdrop');
    await act(async () => { at('backdrop').click(); });
    expect(closes).toBe(1);
  });
});
