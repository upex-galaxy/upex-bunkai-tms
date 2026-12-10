import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

// BK-1993 — the Rename workspace dialog, driven in a DOM with a stubbed `fetch`.
// Router and toast doubles are ONE object each for the whole file (GUARDED-TESTS).
// No browser and no server: NOT live-UI evidence.
GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refreshes: number[] = [];
const toasts: string[] = [];
const ROUTER = { push: () => {}, refresh: () => { refreshes.push(1); }, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const TOAST = { success: (message: string) => { toasts.push(message); }, error: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
void mock.module('sonner', () => ({ toast: TOAST }));

const { act, createElement, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { RenameWorkspaceModal } = await import('./RenameWorkspaceModal');

const TARGET = { id: '00000000-0000-4000-8000-000000000001', slug: 'acme-qa', name: 'Acme QA' };
let closes = 0;
const onClose = () => { closes += 1; };

interface Sent { url: string, method: string, body: unknown }
const sent: Sent[] = [];
let respond: () => Promise<Response> = async () => Response.json({ workspace: { name: 'x' } });
const realFetch = globalThis.fetch;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  sent.length = 0;
  refreshes.length = 0;
  toasts.length = 0;
  closes = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined });
    return respond();
  }) as typeof fetch;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = realFetch;
});

function render() {
  act(() => root.render(createElement(RenameWorkspaceModal, { workspace: TARGET, onClose })));
}

function Harness() {
  const [target, setTarget] = useState<typeof TARGET | null>(null);
  return createElement(
    'div',
    null,
    createElement('button', { 'data-testid': 'opener', 'onClick': () => setTarget(TARGET) }, 'Rename'),
    createElement(RenameWorkspaceModal, { workspace: target, onClose: () => setTarget(null) }),
  );
}

const $ = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const input = () => $('rename-workspace-input') as HTMLInputElement;

function type(value: string) {
  act(() => {
    Reflect.set(HTMLInputElement.prototype, 'value', value, input());
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function save() {
  await act(async () => {
    $('rename-workspace-submit')!.click();
  });
}

async function settle() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

describe('RenameWorkspaceModal', () => {
  it('prefills the current name and shows the counter', () => {
    render();
    expect(input().value).toBe('Acme QA');
    expect($('rename-workspace-counter')?.textContent).toBe('7/80');
  });

  it('saves the trimmed name, confirms once, closes and refreshes the page (AC 1.1)', async () => {
    respond = async () => Response.json({ workspace: { name: 'Acme Quality' } });
    render();
    type('  Acme Quality  ');
    await save();
    await settle();

    expect(sent).toEqual([{ url: `/api/v1/workspaces/${TARGET.id}`, method: 'PATCH', body: { name: 'Acme Quality' } }]);
    expect(toasts).toEqual(['Workspace renamed']);
    expect(closes).toBe(1);
    expect(refreshes).toHaveLength(1);
  });

  it.each([
    ['', 'Workspace name cannot be empty'],
    ['     ', 'Workspace name cannot be empty'],
    ['A'.repeat(81), 'Workspace name must be 80 characters or fewer'],
    ['Acme\tQA', 'Workspace name cannot contain line breaks, tabs or hidden formatting characters'],
  ])('refuses %j without sending anything (AC 2.1, 2.2, E12)', async (value, message) => {
    render();
    type(value);
    await save();

    expect(sent).toEqual([]);
    expect($('rename-workspace-error')?.textContent).toBe(message);
    expect(closes).toBe(0);
  });

  it('accepts 80 emoji and counts them as 80 (E8)', async () => {
    render();
    type('😀'.repeat(80));
    expect($('rename-workspace-counter')?.textContent).toBe('80/80');
    await save();
    await settle();

    expect(sent).toHaveLength(1);
  });

  it('keeps the dialog open with the retry message when the save fails (AC 4.2)', async () => {
    respond = async () => new Response('{}', { status: 503 });
    render();
    type('Acme Quality v2');
    await save();
    await settle();

    expect($('rename-workspace-error')?.textContent).toBe('Could not save. Check your connection and try again.');
    expect(closes).toBe(0);
    expect(refreshes).toHaveLength(0);
    expect(input().value).toBe('Acme Quality v2');
  });

  it('explains the refusal when the rename is no longer allowed (E7)', async () => {
    respond = async () => new Response('{}', { status: 403 });
    render();
    type('Acme Quality');
    await save();
    await settle();

    expect($('rename-workspace-error')?.textContent).toBe('You can no longer rename this workspace.');
    expect(closes).toBe(0);
  });

  it('sends one request when Save is activated twice quickly (E13)', async () => {
    let release: (response: Response) => void = () => {};
    respond = async () => new Promise<Response>((resolve) => { release = resolve; });
    render();
    type('Acme Quality');
    await act(async () => {
      $('rename-workspace-submit')!.click();
      $('rename-workspace-submit')!.click();
    });
    await act(async () => {
      release(Response.json({ workspace: { name: 'Acme Quality' } }));
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(sent).toHaveLength(1);
    expect(toasts).toEqual(['Workspace renamed']);
  });

  it('links the input to its error and counter', () => {
    render();
    expect(input().getAttribute('aria-describedby')).toBe('rename-workspace-error rename-workspace-counter');
    expect(document.getElementById('rename-workspace-error')).not.toBeNull();
    expect(document.getElementById('rename-workspace-counter')).not.toBeNull();
  });

  it('returns focus to the Rename button after Cancel', async () => {
    act(() => root.render(createElement(Harness)));
    const opener = $('opener')!;
    act(() => { opener.focus(); });
    await act(async () => { opener.click(); });
    expect(document.activeElement).toBe(input());

    await act(async () => { $('rename-workspace-cancel')!.click(); });
    expect($('rename-workspace-modal')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('renders nothing without a target', () => {
    act(() => root.render(createElement(RenameWorkspaceModal, { workspace: null, onClose })));
    expect($('rename-workspace-modal')).toBeNull();
  });
});
