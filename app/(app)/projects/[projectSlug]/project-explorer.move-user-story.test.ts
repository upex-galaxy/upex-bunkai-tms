import type { ModuleTreeNode, UserStoryWithChildren } from '@lib/types';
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

function node(id: string, name: string, path: string, parent: string | null = null, children: ModuleTreeNode[] = [], stories: UserStoryWithChildren[] = []): ModuleTreeNode {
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
    user_stories: stories,
    atcs: [],
  };
}

function story(moduleId: string, archivedAt: string | null = null): UserStoryWithChildren {
  return {
    id: 's1',
    module_id: moduleId,
    project_id: 'p1',
    title: 'Pay by card',
    description: null,
    external_id: null,
    external_url: null,
    status: 'draft',
    created_at: AT,
    archived_at: archivedAt,
    acceptance_criteria: [{ id: 'c1', user_story_id: 's1', title: 'Totals add up', description: null, position: 1, created_at: AT, archived_at: null }],
    atcs: [],
  };
}

function shop(cardsStories: UserStoryWithChildren[] = []): ModuleTreeNode {
  const cards = node('cards', 'Cards', 'shop/payments/cards', 'payments', [], cardsStories);
  return node('shop', 'Shop', 'shop', null, [node('payments', 'Payments', 'shop/payments', 'shop', [cards])]);
}

const BEFORE = [node('cart', 'Cart', 'cart', null, [], [story('cart')]), shop()];
const AFTER = [node('cart', 'Cart', 'cart'), shop([story('cards')])];
const MOVE = { user_story: { id: 's1', module_id: 'cards' }, changed: true, atcs_moved: 3, atcs_archived: 1 };

const realFetch = globalThis.fetch;
let responses: Array<Response | Error | Promise<Response>> = [];
let calls: { url: string, method?: string, body: unknown }[] = [];
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function refusal(message: string, status = 422): Response {
  return json({ error: { code: 'validation_failed', message } }, status);
}

function deferred() {
  let answer: (response: Response) => void = () => {};
  const promise = new Promise<Response>((resolve) => { answer = resolve; });
  return { promise, answer: async (response: Response) => act(async () => { answer(response); }) };
}

async function render(tree: ModuleTreeNode[] = BEFORE, canCreate = true) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const show = async (next: ModuleTreeNode[]) => act(async () => {
    root.render(createElement(ProjectExplorer, { projectId: 'p1', projectSlug: 'web', projectName: 'Web', tree: next, archivedModules: [], canCreate }));
  });
  await show(tree);
  mounted.push({ container, root });
  return { show };
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

async function click(id: string) {
  await act(async () => {
    byTestId(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

async function openMenu() {
  await act(async () => {
    byTestId('story-row-s1')!.focus();
    byTestId('story-row-s1')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
  });
}

async function openDialog() {
  await openMenu();
  await click('ctx-move');
}

async function pick(moduleId: string) {
  const select = byTestId<HTMLSelectElement>('move-user-story-target')!;
  await act(async () => {
    select.value = moduleId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    byTestId('move-user-story-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

async function pressEscape() {
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

function submitButton() {
  return byTestId<HTMLButtonElement>('move-user-story-submit')!;
}

beforeEach(() => {
  responses = [];
  calls = [];
  refreshes = 0;
  toasts.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: JSON.parse(String(init?.body)) });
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

describe('ProjectExplorer moves a User Story (BK-3349)', () => {
  test('offers Move to a writer on an active story, and to nobody else', async () => {
    await render();
    await openMenu();
    expect(byTestId('ctx-move')?.textContent).toBe('Move');
    await pressEscape();
    for (const { container, root } of mounted.splice(0)) {
      await act(async () => { root.unmount(); });
      container.remove();
    }

    await render(BEFORE, false);
    await openMenu();
    expect(byTestId('explorer-context-menu')).not.toBeNull();
    expect(byTestId('ctx-move')).toBeNull();
    await pressEscape();
    for (const { container, root } of mounted.splice(0)) {
      await act(async () => { root.unmount(); });
      container.remove();
    }

    await render([node('cart', 'Cart', 'cart', null, [], [story('cart', AT)]), shop()]);
    await openMenu();
    expect(byTestId('explorer-context-menu')).not.toBeNull();
    expect(byTestId('ctx-move')).toBeNull();
  });

  test('lists the other Modules by full path, without the current one', async () => {
    await render();
    await openDialog();
    const select = byTestId<HTMLSelectElement>('move-user-story-target')!;
    expect([...select.options].map(o => o.textContent)).toEqual(['Choose a destination…', 'Shop', 'Shop / Payments', 'Shop / Payments / Cards']);
    expect(document.activeElement).toBe(select);
    expect(submitButton().disabled).toBe(true);
    expect(byTestId('move-user-story-form')?.textContent).toContain('Pay by card');
  });

  test('says there is no valid destination and cannot be confirmed', async () => {
    await render([node('cart', 'Cart', 'cart', null, [], [story('cart')])]);
    await openDialog();
    const select = byTestId<HTMLSelectElement>('move-user-story-target')!;
    expect(select.disabled).toBe(true);
    expect(select.textContent).toBe('No valid destinations');
    expect(submitButton().disabled).toBe(true);
    await submit();
    expect(calls).toEqual([]);
  });

  test('states how many ATCs change Module before it can be confirmed', async () => {
    await render();
    const first = deferred();
    responses = [first.promise, json({ ...MOVE, atcs_moved: 0, atcs_archived: 0 })];
    await openDialog();
    await pick('cards');
    expect(calls).toEqual([{ url: '/api/v1/user-stories/s1/move', method: 'POST', body: { module_id: 'cards', dry_run: true } }]);
    expect(byTestId('move-user-story-count')?.textContent).toBe('Counting ATCs…');
    expect(submitButton().disabled).toBe(true);

    await first.answer(json(MOVE));
    expect(byTestId('move-user-story-count')?.textContent).toBe('3 ATCs will change module, 1 of them archived.');
    expect(submitButton().disabled).toBe(false);

    await pick('shop');
    expect(byTestId('move-user-story-count')?.textContent).toBe('0 ATCs will change module.');
  });

  test('ignores a preview that lands after another destination was picked', async () => {
    await render();
    const slow = deferred();
    responses = [slow.promise, json({ ...MOVE, atcs_moved: 1, atcs_archived: 0 })];
    await openDialog();
    await pick('cards');
    await pick('shop');
    await slow.answer(refusal('That module is archived. Pick an active module.'));
    expect(byTestId('move-user-story-count')?.textContent).toBe('1 ATC will change module.');
    expect(byTestId('move-user-story-error')).toBeNull();
  });

  test('Cancel and Escape close it, write nothing and give the focus back to the story', async () => {
    await render();
    responses = [json(MOVE)];
    await openDialog();
    await pick('cards');
    await click('move-user-story-cancel');
    expect(byTestId('move-user-story-modal')).toBeNull();
    expect(document.activeElement).toBe(byTestId('story-row-s1'));

    await openDialog();
    await pressEscape();
    expect(byTestId('move-user-story-modal')).toBeNull();
    expect(calls.map(c => c.body)).toEqual([{ module_id: 'cards', dry_run: true }]);
  });

  test('moves once, holds the dialog while it runs, then toasts and shows the story expanded in its new Module', async () => {
    const { show } = await render();
    const moving = deferred();
    responses = [json(MOVE), moving.promise];
    await openDialog();
    await pick('cards');
    await submit();
    expect(submitButton().disabled).toBe(true);
    expect(submitButton().textContent).toBe('Moving…');
    await submit();
    await pressEscape();
    await click('move-user-story-modal');
    expect(byTestId('move-user-story-modal')).not.toBeNull();
    expect(calls.slice(1).map(c => c.body)).toEqual([{ module_id: 'cards' }]);

    expect(byTestId('module-row-cards')).not.toBeNull();
    expect(byTestId('module-toggle-cards')?.getAttribute('aria-expanded')).toBeNull();
    await moving.answer(json(MOVE));
    expect(byTestId('move-user-story-modal')).toBeNull();
    expect(toasts).toEqual(['Moved "Pay by card" to Shop / Payments / Cards. 3 ATCs changed module.']);
    expect(refreshes).toBe(1);

    await show(AFTER);
    expect(document.querySelectorAll('[data-testid="story-row-s1"]')).toHaveLength(1);
    expect(byTestId('module-toggle-cards')?.getAttribute('aria-expanded')).toBe('true');
    expect(byTestId('story-row-s1')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(byTestId('story-row-s1'));
  });

  test('opens the collapsed Modules above the destination, once', async () => {
    const { show } = await render();
    await click('module-toggle-shop');
    expect(byTestId('module-row-payments')).toBeNull();
    responses = [json(MOVE), json(MOVE)];
    await openDialog();
    await pick('cards');
    await submit();
    await show(AFTER);
    expect(byTestId('story-row-s1')?.getAttribute('aria-expanded')).toBe('true');

    await click('module-toggle-shop');
    await click('module-toggle-shop');
    expect(byTestId('module-toggle-cards')?.getAttribute('aria-expanded') ?? 'collapsed').not.toBe('true');
  });

  test('keeps the dialog open with the reason on a refusal of the preview or of the move', async () => {
    await render();
    responses = [refusal('That module is archived. Pick an active module.'), json(MOVE), refusal('"Pay" would take an identifier.', 409), new Error('offline')];
    await openDialog();
    await pick('shop');
    expect(byTestId('move-user-story-error')?.textContent).toBe('That module is archived. Pick an active module.');
    expect(byTestId('move-user-story-count')?.textContent).toBe('');

    await pick('cards');
    expect(byTestId('move-user-story-error')).toBeNull();
    await submit();
    expect(byTestId('move-user-story-error')?.getAttribute('role')).toBe('alert');
    expect(byTestId('move-user-story-error')?.textContent).toBe('"Pay" would take an identifier.');
    expect(submitButton().disabled).toBe(false);
    await submit();
    expect(byTestId('move-user-story-error')?.textContent).toBe('Network error.');
    expect(toasts).toEqual([]);
    expect(refreshes).toBe(0);
    await pressEscape();
    expect(byTestId('move-user-story-modal')).toBeNull();
  });
});
