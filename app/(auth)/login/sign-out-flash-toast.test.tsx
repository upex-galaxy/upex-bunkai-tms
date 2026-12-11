import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await GlobalRegistrator.unregister();
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shown: Array<{ kind: 'success' | 'plain', message: string }> = [];
const toastFn = Object.assign(
  (message: string) => { shown.push({ kind: 'plain', message }); },
  { success: (message: string) => { shown.push({ kind: 'success', message }); } },
);
void mock.module('sonner', () => ({ toast: toastFn }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SIGN_OUT_FLASH_KEY } = await import('@lib/account/sign-out');
const { SignOutFlashToast } = await import('./sign-out-flash-toast');

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  shown.length = 0;
  window.sessionStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function mount(): void {
  act(() => { root.render(createElement(SignOutFlashToast)); });
}

describe('SignOutFlashToast (BK-2706 AC-06, AC-07, AC-10, AC-11)', () => {
  it('shows nothing when no sign-out left a flash', () => {
    mount();
    expect(shown).toEqual([]);
  });

  it('shows the counted outcome once and removes the flash, so a reload shows nothing', () => {
    window.sessionStorage.setItem(SIGN_OUT_FLASH_KEY, JSON.stringify({ kind: 'everywhere', revoked: 3 }));
    mount();
    expect(shown).toEqual([{ kind: 'success', message: 'You were signed out everywhere. 3 tokens were revoked.' }]);
    expect(window.sessionStorage.getItem(SIGN_OUT_FLASH_KEY)).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    mount();
    expect(shown).toHaveLength(1);
  });

  it('shows the could-not-confirm outcomes as a plain message', () => {
    window.sessionStorage.setItem(SIGN_OUT_FLASH_KEY, JSON.stringify({ kind: 'unconfirmed' }));
    mount();
    expect(shown[0]).toEqual({
      kind: 'plain',
      message: 'You were signed out everywhere, but Bunkai could not confirm that every token was revoked. Sign in and check Settings > Tokens.',
    });
  });

  it('ignores a flash this app did not write', () => {
    window.sessionStorage.setItem(SIGN_OUT_FLASH_KEY, '{"kind":"everywhere","revoked":"many"}');
    mount();
    expect(shown).toEqual([]);
  });
});
