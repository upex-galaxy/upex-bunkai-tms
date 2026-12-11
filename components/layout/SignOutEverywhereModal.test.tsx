import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await GlobalRegistrator.unregister();
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SignOutEverywhereModal } = await import('./SignOutEverywhereModal');

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let confirms = 0;
let closes = 0;

beforeEach(() => {
  confirms = 0;
  closes = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(open: boolean, submitting = false): void {
  act(() => {
    root.render(createElement(SignOutEverywhereModal, {
      open,
      submitting,
      onConfirm: () => { confirms += 1; },
      onClose: () => { closes += 1; },
    }));
  });
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (key: string, init: KeyboardEventInit = {}) => {
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init })); });
};

describe('SignOutEverywhereModal (BK-2706 AC-04, AC-05, AC-08, AC-13)', () => {
  it('renders nothing while closed', () => {
    render(false);
    expect(byId('sign-out-everywhere-modal')).toBeNull();
  });

  it('shows the frozen copy as a labelled, described, modal alertdialog', () => {
    render(true);
    const dialog = byId('sign-out-everywhere-modal')!;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Sign out everywhere');
    const description = document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent ?? '';
    expect(description).toBe(
      'You will be signed out of Bunkai on every device, and all your active personal access tokens, in every workspace, will be revoked. Any CLI, CI job or agent using them stops authenticating immediately. This cannot be undone: issue new tokens afterwards.',
    );
    expect(byId('sign-out-everywhere-confirm')?.textContent).toBe('Sign out everywhere and revoke tokens');
    expect(byId('sign-out-everywhere-cancel')?.textContent).toBe('Cancel');
  });

  it('puts focus on Cancel and sends nothing on open', async () => {
    render(true);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(document.activeElement).toBe(byId('sign-out-everywhere-cancel'));
    expect(confirms).toBe(0);
    expect(closes).toBe(0);
  });

  it('closes on Cancel and on Escape without confirming', () => {
    render(true);
    act(() => { byId('sign-out-everywhere-cancel')!.click(); });
    press('Escape');
    expect(closes).toBe(2);
    expect(confirms).toBe(0);
  });

  it('closes when the backdrop is clicked after the opening double-click window', async () => {
    render(true);
    await new Promise(resolve => setTimeout(resolve, 520));
    const backdrop = byId('sign-out-everywhere-modal')!.parentElement!;
    act(() => { backdrop.click(); });
    expect(closes).toBe(1);
    expect(confirms).toBe(0);
  });

  it('confirms through the danger button', () => {
    render(true);
    act(() => { byId('sign-out-everywhere-confirm')!.click(); });
    expect(confirms).toBe(1);
  });

  it('while the request runs disables both buttons, relabels the confirm and ignores every dismissal', async () => {
    render(true, true);
    const confirm = byId('sign-out-everywhere-confirm') as HTMLButtonElement;
    const cancel = byId('sign-out-everywhere-cancel') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
    expect(confirm.textContent).toBe('Signing out…');
    press('Escape');
    await new Promise(resolve => setTimeout(resolve, 520));
    act(() => { byId('sign-out-everywhere-modal')!.parentElement!.click(); });
    expect(closes).toBe(0);
  });

  it('keeps Tab and Shift+Tab inside the dialog', () => {
    render(true);
    const confirm = byId('sign-out-everywhere-confirm')!;
    const cancel = byId('sign-out-everywhere-cancel')!;
    cancel.focus();
    press('Tab');
    expect(document.activeElement).toBe(confirm);
    press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(cancel);
  });
});
