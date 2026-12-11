import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: () => {}, refresh: () => {} };
void mock.module('next/navigation', () => ({
  useRouter: () => router,
}));
void mock.module('sonner', () => ({
  toast: { success: () => {}, error: () => {} },
}));
void mock.module('@components/markdown/markdown-editor', () => ({
  MarkdownEditor: () => null,
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { CreateModuleForm } = await import('./create-module-form');
const { RenameModuleForm } = await import('./rename-module-form');

// BK-3307 — the forms show the refusal for an archived sibling as the server words it.
const ARCHIVED_MESSAGE = '"Checkout" was archived in this parent. Restore it, rename it, or show archived rows to find it.';
const realFetch = globalThis.fetch;
let responses: Response[] = [];
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function archivedRefusal(): Response {
  return new Response(JSON.stringify({
    error: {
      code: 'conflict',
      message: ARCHIVED_MESSAGE,
      details: { reason: 'module_name_archived', archived_module_id: 'm1', archived_module_name: 'Checkout' },
    },
  }), { status: 409, headers: { 'content-type': 'application/json' } });
}

async function mount(element: ReturnType<typeof createElement>) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(element); });
  mounted.push({ container, root });
  return container;
}

function byTestId(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

async function submit(container: HTMLElement, testId: string) {
  await act(async () => {
    byTestId(container, testId)!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  responses = [];
  globalThis.fetch = (async () => {
    const next = responses.shift();
    if (next === undefined) { throw new Error('unexpected fetch'); }
    return next;
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const { container, root } of mounted) {
    await act(async () => { root.unmount(); });
    container.remove();
  }
  mounted = [];
});

describe('module_name_archived in the module forms', () => {
  test('the rename form shows the archived-sibling message in its error slot', async () => {
    responses = [archivedRefusal()];
    const container = await mount(createElement(RenameModuleForm, { moduleId: 'm2', initialName: 'Checkout', initialDescription: null }));

    await submit(container, 'rename-module-form');

    expect(byTestId(container, 'rename-module-error')?.textContent).toBe(ARCHIVED_MESSAGE);
  });

  test('the create form shows the archived-sibling message in its error slot', async () => {
    responses = [archivedRefusal()];
    const container = await mount(createElement(CreateModuleForm, { projectId: 'p1' }));
    const input = byTestId(container, 'create-module-name') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.bind(input);
    await act(async () => {
      setValue('Checkout');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await submit(container, 'create-module-form');

    expect(byTestId(container, 'create-module-error')?.textContent).toBe(ARCHIVED_MESSAGE);
  });
});
