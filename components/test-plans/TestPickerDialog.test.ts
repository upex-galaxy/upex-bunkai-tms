import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const realFetch = globalThis.fetch;
globalThis.fetch = (async () => new Promise(() => {})) as unknown as typeof globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { TestPickerDialog } = await import('./TestPickerDialog');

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
    root.render(createElement(TestPickerDialog, {
      open: true,
      onClose: () => { closes += 1; },
      planId: 'p1',
      projectId: 'pr1',
      existingTestIds: new Set<string>(),
      onAdded: () => {},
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

describe('BK-2794 — Add tests keyboard behaviour', () => {
  test('moves focus to the search field when it opens', async () => {
    await mount();
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-testid')).toBe('test-picker-search');
  });

  test('Escape closes it while the search is empty and nothing is selected', async () => {
    await mount();
    await pressEscape();
    expect(closes).toBe(1);
  });

  test('Escape keeps it open once a search was typed, so the search is not thrown away', async () => {
    const container = await mount();
    const input = container.querySelector<HTMLInputElement>('[data-testid="test-picker-search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'checkout');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pressEscape();
    expect(closes).toBe(0);
    expect(input.value).toBe('checkout');
  });
});
