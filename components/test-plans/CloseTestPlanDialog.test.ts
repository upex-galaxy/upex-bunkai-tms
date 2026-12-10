import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: () => {}, refresh: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { CloseTestPlanDialog } = await import('./CloseTestPlanDialog');

let clockSkew = 0;
const realNow = performance.now.bind(performance);
performance.now = () => realNow() + clockSkew;
afterAll(() => { performance.now = realNow; });

let fetchCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  fetchCalls += 1;
  return new Promise<Response>(() => {});
}) as unknown as typeof fetch;
afterAll(() => { globalThis.fetch = realFetch; });

let closes = 0;
let cleanup: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanup) { fn(); }
  cleanup = [];
  closes = 0;
  fetchCalls = 0;
  clockSkew = 0;
  document.body.innerHTML = '';
});

async function mount(): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(CloseTestPlanDialog, {
      open: true,
      onClose: () => { closes += 1; },
      planId: 'p1',
      planName: 'Release 1.2 regression',
      notRunCount: 0,
      onClosed: () => {},
    }));
  });
  cleanup.push(() => { act(() => root.unmount()); });
  return container;
}

async function pressEscape() {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

describe('BK-2794 — Close plan keyboard behaviour', () => {
  test('opens with focus on the dialog and no verdict chosen, so a second Enter or Space chooses nothing', async () => {
    await mount();
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-testid')).toBe('close-plan-dialog');
    for (const option of ['passed', 'failed']) {
      expect(document.querySelector(`[data-testid="close-plan-verdict-${option}"]`)!.getAttribute('aria-checked')).toBe('false');
    }
  });

  test('Shift+Tab from the dialog itself wraps to its last control instead of leaving it', async () => {
    await mount();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-testid')).toBe('close-plan-confirm');
  });

  test('a click outside keeps it open while a summary is typed, even after the double-click window', async () => {
    const container = await mount();
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-testid="close-plan-summary"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Known gap in checkout');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    clockSkew += 1000;
    await act(async () => { container.querySelector<HTMLElement>('.fixed.inset-0')!.click(); });
    expect(closes).toBe(0);
    expect(container.querySelector('[data-testid="close-plan-dialog"]')).not.toBeNull();
  });

  test('a click outside closes it once the double-click window passed and nothing was entered', async () => {
    const container = await mount();
    await act(async () => { container.querySelector<HTMLElement>('.fixed.inset-0')!.click(); });
    expect(closes).toBe(0);
    clockSkew += 1000;
    await act(async () => { container.querySelector<HTMLElement>('.fixed.inset-0')!.click(); });
    expect(closes).toBe(1);
  });

  test('confirming without a verdict asks for one and sends nothing', async () => {
    const container = await mount();
    await act(async () => { container.querySelector<HTMLElement>('[data-testid="close-plan-confirm"]')!.click(); });
    expect(fetchCalls).toBe(0);
    expect(container.querySelector('[data-testid="close-plan-error"]')?.textContent).toContain('Select a verdict');
  });

  test('confirming twice with a verdict sends one request', async () => {
    const container = await mount();
    await act(async () => { container.querySelector<HTMLElement>('[data-testid="close-plan-verdict-failed"]')!.click(); });
    const confirm = container.querySelector<HTMLElement>('[data-testid="close-plan-confirm"]')!;
    await act(async () => {
      confirm.click();
      confirm.click();
    });
    expect(fetchCalls).toBe(1);
  });

  test('Escape closes it while nothing was chosen or typed', async () => {
    await mount();
    await pressEscape();
    expect(closes).toBe(1);
  });

  test('Escape keeps it open once a verdict was chosen, like a click outside', async () => {
    const container = await mount();
    await act(async () => {
      container.querySelector<HTMLElement>('[data-testid="close-plan-verdict-failed"]')!.click();
    });
    await pressEscape();
    expect(closes).toBe(0);
  });
});
