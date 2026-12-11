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

async function mount(): Promise<void> {
  act(() => { root.render(createElement(SignOutFlashToast)); });
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('SignOutFlashToast (BK-2706 AC-06, AC-07, AC-10, AC-11)', () => {
  it('shows nothing when no sign-out left a flash', async () => {
    await mount();
    expect(shown).toEqual([]);
  });

  it('shows the counted outcome once and removes the flash, so a reload shows nothing', async () => {
    window.sessionStorage.setItem(SIGN_OUT_FLASH_KEY, JSON.stringify({ kind: 'everywhere', revoked: 3 }));
    await mount();
    expect(shown).toEqual([{ kind: 'success', message: 'You were signed out everywhere. 3 tokens were revoked.' }]);
    expect(window.sessionStorage.getItem(SIGN_OUT_FLASH_KEY)).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    expect(shown).toHaveLength(1);
  });

  it('keeps the flash until the toast has been raised', async () => {
    window.sessionStorage.setItem(SIGN_OUT_FLASH_KEY, JSON.stringify({ kind: 'everywhere', revoked: 1 }));
    act(() => { root.render(createElement(SignOutFlashToast)); });
    expect(shown).toEqual([]);
    expect(window.sessionStorage.getItem(SIGN_OUT_FLASH_KEY)).not.toBeNull();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(shown).toHaveLength(1);
    expect(window.sessionStorage.getItem(SIGN_OUT_FLASH_KEY)).toBeNull();
  });

  it('shows the could-not-confirm outcomes as a plain message', async () => {
    window.sessionStorage.setItem(SIGN_OUT_FLASH_KEY, JSON.stringify({ kind: 'unconfirmed' }));
    await mount();
    expect(shown[0]).toEqual({
      kind: 'plain',
      message: 'You were signed out everywhere, but Bunkai could not confirm that every token was revoked. Sign in and check Settings > Tokens.',
    });
  });

  it('ignores a flash this app did not write', async () => {
    window.sessionStorage.setItem(SIGN_OUT_FLASH_KEY, '{"kind":"everywhere","revoked":"many"}');
    await mount();
    expect(shown).toEqual([]);
  });
});
