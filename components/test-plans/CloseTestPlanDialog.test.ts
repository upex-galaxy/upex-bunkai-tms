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

let closes = 0;
let cleanup: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanup) { fn(); }
  cleanup = [];
  closes = 0;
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
  test('moves focus to the first verdict when it opens', async () => {
    await mount();
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-testid')).toBe('close-plan-verdict-passed');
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
