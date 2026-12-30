import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let refreshes = 0;
const router = { push: () => {}, refresh: () => { refreshes += 1; } };
void mock.module('next/navigation', () => ({ useRouter: () => router }));
void mock.module('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MoveModuleDialog } = await import('./move-module-dialog');

const MODULES = [
  { id: 'old', name: 'Old', path: 'old', parent_module_id: null },
  { id: 'child', name: 'Child', path: 'old/child', parent_module_id: 'old' },
  { id: 'new', name: 'New', path: 'new', parent_module_id: null },
  { id: 'other', name: 'Other', path: 'other', parent_module_id: null },
];
const REFUSAL = 'This move would leave 1 ATC outside its User Story\'s module branch: "Rejects an expired card". Move it to its User Story\'s module, then retry.';

const realFetch = globalThis.fetch;
let response: Response;
let bodies: unknown[] = [];
let moved = 0;
let container: HTMLElement;
let root: { render: (node: unknown) => void, unmount: () => void };

function byTestId(id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

async function choose(value: string) {
  await act(async () => {
    const select = byTestId('move-module-target') as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    byTestId('move-module-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

beforeEach(async () => {
  bodies = [];
  moved = 0;
  refreshes = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return response;
  }) as typeof fetch;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container) as unknown as typeof root;
  await act(async () => {
    root.render(createElement(MoveModuleDialog, { source: MODULES[1], modules: MODULES, onMoved: () => { moved += 1; } }));
  });
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  await act(async () => { root.unmount(); });
  container.remove();
});

describe('MoveModuleDialog', () => {
  test('names the ATCs that block the move and stays open', async () => {
    response = Response.json({ error: { code: 'validation_failed', message: REFUSAL, details: { reason: 'atc_outside_user_story_branch' } } }, { status: 422 });
    await choose('new');
    await submit();

    expect(bodies).toEqual([{ parent_module_id: 'new' }]);
    expect(byTestId('move-module-error')?.textContent).toBe(REFUSAL);
    expect(byTestId('move-module-error')?.getAttribute('role')).toBe('alert');
    expect(moved).toBe(0);
    expect(refreshes).toBe(0);

    await choose('other');
    expect(byTestId('move-module-error')).toBeNull();
    expect((byTestId('move-module-submit') as HTMLButtonElement).disabled).toBe(false);
  });

  test('closes and refreshes after a move', async () => {
    response = Response.json({ module: { id: 'child' } });
    await choose('new');
    await submit();

    expect(moved).toBe(1);
    expect(refreshes).toBe(1);
    expect(byTestId('move-module-error')).toBeNull();
  });
});
