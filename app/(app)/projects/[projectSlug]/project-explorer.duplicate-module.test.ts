import type { ArchivedModuleName } from '@lib/projects/workbench-tree-query';
import type { ModuleTreeNode } from '@lib/types';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let refreshes = 0;
const router = { push: () => {}, refresh: () => { refreshes += 1; } };
const searchParams = new URLSearchParams();
void mock.module('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => searchParams,
}));
const workbench = { testTagFilter: null, filteredTestIds: null, testTagLookupFailed: false, retryTestTagLookup: () => {} };
void mock.module('./workbench-context', () => ({
  useWorkbench: () => workbench,
}));
const toasts: string[] = [];
void mock.module('sonner', () => ({
  toast: { success: (message: string) => { toasts.push(message); }, error: () => {} },
}));
void mock.module('@app/(app)/atcs/actions', () => ({
  revalidateAfterArchiveChange: async () => {},
  revalidateAfterAtcBulkEdit: async () => {},
  revalidateAfterAtcCreated: async () => {},
}));

const { act, createElement } = await import('react');
void mock.module('next/link', () => ({
  default: ({ children, href, ...rest }: { children: never, href: string }) => createElement('a', { href, ...rest }, children),
}));

const { createRoot } = await import('react-dom/client');
const { ProjectExplorer } = await import('./project-explorer');

const AT = '2026-12-30T10:00:00+00:00';

function node(id: string, name: string, path: string, parent: string | null = null, children: ModuleTreeNode[] = []): ModuleTreeNode {
  return {
    id,
    project_id: 'p1',
    parent_module_id: parent,
    path,
    name,
    position: 0,
    description: null,
    created_at: AT,
    archived_at: null,
    children,
    user_stories: [],
    atcs: [],
  };
}

const CHILDREN = [node('billing', 'Billing', 'store/billing', 'store'), node('copy', 'Billing (copy)', 'store/billing-copy', 'store')];
const TREE = [node('store', 'Store', 'store', null, CHILDREN), node('root-copy', 'Billing (copy 2)', 'billing-copy-2')];
const AFTER = [node('store', 'Store', 'store', null, [...CHILDREN, node('new', 'Billing (copy 3)', 'store/billing-copy-3', 'store')])];

const CREATED = {
  module: { id: 'new', name: 'Billing (copy 3)' },
  counts: { modules: 2, user_stories: 1, acceptance_criteria: 2, atcs: 2, atcs_skipped: 1 },
};

interface Call { url: string, method?: string, body: string, key: string | null }

const realFetch = globalThis.fetch;
let responses: Array<Response | Error | Promise<Response>> = [];
let calls: Call[] = [];
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function render(canCreate = true, archivedModules: ArchivedModuleName[] = []) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const show = async (tree: ModuleTreeNode[]) => act(async () => {
    root.render(createElement(ProjectExplorer, { projectId: 'p1', projectSlug: 'web', projectName: 'Web', tree, archivedModules, canCreate }));
  });
  await show(TREE);
  mounted.push({ container, root });
  return { container, show };
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

async function openMenu(id: string) {
  await act(async () => {
    byTestId(`module-row-${id}`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
  });
}

async function openDialog(id = 'billing') {
  await openMenu(id);
  await click('ctx-duplicate');
}

async function click(id: string) {
  await act(async () => {
    byTestId(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

async function pressEscape() {
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    byTestId('duplicate-module-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

async function type(value: string) {
  const input = byTestId<HTMLInputElement>('duplicate-module-name')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  responses = [];
  calls = [];
  refreshes = 0;
  toasts.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: String(init?.body), key: new Headers(init?.headers).get('Idempotency-Key') });
    const next = responses.shift();
    if (next === undefined) { throw new Error('unexpected fetch'); }
    if (next instanceof Error) { throw next; }
    return next;
  }) as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const { container, root } of mounted) {
    await act(async () => { root.unmount(); });
    container.remove();
  }
  mounted = [];
});

describe('ProjectExplorer duplicates a Module (BK-3318)', () => {
  test('opens from the menu and from Cmd+D with the first free name focused and selected', async () => {
    await render();
    await openDialog();
    const input = byTestId<HTMLInputElement>('duplicate-module-name')!;
    expect(input.value).toBe('Billing (copy 2)');
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Billing (copy 2)'.length]);
    await click('duplicate-module-cancel');

    await openMenu('store');
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true, bubbles: true, cancelable: true }));
    });
    expect(byTestId('explorer-context-menu')).toBeNull();
    expect(byTestId<HTMLInputElement>('duplicate-module-name')!.value).toBe('Store (copy)');
  });

  test('skips a name an archived sibling holds with Show archived off, and ignores archived Modules elsewhere', async () => {
    await render(true, [
      { id: 'gone', parent_module_id: 'store', name: 'Billing (copy 2)', path: 'store/billing-copy-2' },
      { id: 'elsewhere', parent_module_id: null, name: 'Billing (copy 3)', path: 'billing-copy-3' },
    ]);
    expect(byTestId('explorer-include-archived')?.getAttribute('aria-pressed')).toBe('false');
    await openDialog();
    expect(byTestId<HTMLInputElement>('duplicate-module-name')!.value).toBe('Billing (copy 3)');
    expect(calls).toEqual([]);
  });

  test('Cancel and Escape close it and write nothing', async () => {
    await render();
    await openDialog();
    await click('duplicate-module-cancel');
    expect(byTestId('duplicate-module-modal')).toBeNull();

    await openDialog();
    await type('Other');
    await pressEscape();
    expect(byTestId('duplicate-module-modal')).toBeNull();
    expect(calls).toEqual([]);
  });

  test('sends no name while the field is untouched, then toasts, closes and selects the new Module', async () => {
    const { show } = await render();
    responses = [json(CREATED, 201)];
    await openDialog();
    await submit();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: '/api/v1/modules/billing/duplicate', method: 'POST', body: '{}' });
    expect(calls[0].key).toMatch(/^[\w-]{8,128}$/);
    expect(byTestId('duplicate-module-modal')).toBeNull();
    expect(toasts).toEqual(['Created "Billing (copy 3)" with 1 sub-module, 1 user story, 2 acceptance criteria and 2 ATCs. 1 ATC was left out because it could not keep its user story.']);
    expect(refreshes).toBe(1);

    await show(AFTER);
    expect(byTestId('module-row-new')!.getAttribute('aria-current')).toBe('true');
    expect(byTestId('module-row-billing')!.getAttribute('aria-current')).toBeNull();
  });

  test('sends an edited name literally, even one typed back to the suggestion', async () => {
    await render();
    responses = [json(CREATED, 201)];
    await openDialog();
    await type('Refunds');
    await type('Billing (copy 2)');
    await submit();
    expect(calls[0].body).toBe('{"new_name":"Billing (copy 2)"}');
  });

  test('blocks a second submit while the request runs', async () => {
    await render();
    let answer: (response: Response) => void = () => {};
    responses = [new Promise<Response>((resolve) => { answer = resolve; })];
    await openDialog();
    await submit();
    const button = byTestId<HTMLButtonElement>('duplicate-module-submit')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Duplicating…');
    await submit();
    expect(calls).toHaveLength(1);
    await act(async () => { answer(json(CREATED, 201)); });
    expect(byTestId('duplicate-module-modal')).toBeNull();
  });

  test('ignores Escape and a backdrop click while the request runs, and obeys them after a refusal', async () => {
    await render();
    let answer: (response: Response) => void = () => {};
    responses = [new Promise<Response>((resolve) => { answer = resolve; })];
    await openDialog();
    await submit();

    await pressEscape();
    await click('duplicate-module-modal');
    expect(byTestId('duplicate-module-modal')).not.toBeNull();

    await act(async () => { answer(json({ error: { code: 'internal_error', message: 'boom' } }, 500)); });
    expect(byTestId('duplicate-module-error')).not.toBeNull();
    await click('duplicate-module-modal');
    expect(byTestId('duplicate-module-modal')).toBeNull();

    await openDialog();
    await pressEscape();
    expect(byTestId('duplicate-module-modal')).toBeNull();
  });

  test('keeps the dialog open with the reason and the typed name on a 409 and a 422', async () => {
    await render();
    responses = [
      json({ error: { code: 'conflict', message: 'A module with this name already exists under the same parent.' } }, 409),
      json({ error: { code: 'validation_failed', message: 'This module has 201 items to copy and the limit is 200. Duplicate a smaller module.' } }, 422),
    ];
    await openDialog();
    await type('Billing (copy)');
    await submit();
    expect(byTestId('duplicate-module-error')?.textContent).toBe('A module with this name already exists under the same parent.');
    expect(byTestId<HTMLInputElement>('duplicate-module-name')!.value).toBe('Billing (copy)');
    expect(byTestId<HTMLButtonElement>('duplicate-module-submit')!.disabled).toBe(false);

    await type('Billing two');
    expect(byTestId('duplicate-module-error')).toBeNull();
    await submit();
    expect(byTestId('duplicate-module-error')?.textContent).toContain('201 items');
    expect(byTestId<HTMLInputElement>('duplicate-module-name')!.value).toBe('Billing two');
    expect(toasts).toEqual([]);
  });

  test('retries a lost answer with the same key, and a new name with a new one', async () => {
    await render();
    responses = [new Error('offline'), new Error('offline'), json(CREATED, 201)];
    await openDialog();
    await submit();
    expect(byTestId('duplicate-module-error')?.textContent).toBe('Network error.');
    await submit();
    await type('Refunds');
    await submit();
    expect(calls[1].key).toBe(calls[0].key);
    expect(calls[2].key).not.toBe(calls[0].key);
  });

  test('offers nothing to a member who cannot write', async () => {
    await render(false);
    await openMenu('billing');
    expect(byTestId('ctx-open')).not.toBeNull();
    expect(byTestId('ctx-duplicate')).toBeNull();
  });
});
