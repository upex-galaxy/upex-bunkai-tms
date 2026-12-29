import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let refreshes = 0;
const router = { push: () => {}, refresh: () => { refreshes += 1; } };
void mock.module('next/navigation', () => ({
  useRouter: () => router,
}));
const toasts: string[] = [];
void mock.module('sonner', () => ({
  toast: { success: (message: string) => { toasts.push(message); }, error: () => {} },
}));
void mock.module('@app/(app)/atcs/actions', () => ({
  revalidateAfterArchiveChange: async () => {},
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { RestoreUserStoryDialog } = await import('./restore-user-story-dialog');

const STORY_ID = '11111111-1111-4111-8111-111111111111';
const realFetch = globalThis.fetch;
let responses: Array<Response | Error> = [];
let calls: string[] = [];
let restored = 0;
let cancelled = 0;
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function render() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(RestoreUserStoryDialog, {
      storyId: STORY_ID,
      storyTitle: 'Pay by card',
      onRestored: () => { restored += 1; },
      onCancel: () => { cancelled += 1; },
    }));
  });
  mounted.push({ container, root });
  return container;
}

function byTestId(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

async function click(element: HTMLElement | null) {
  await act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

beforeEach(() => {
  responses = [];
  calls = [];
  restored = 0;
  cancelled = 0;
  refreshes = 0;
  toasts.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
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

const RESTORED = { id: STORY_ID, title: 'Pay by card', changed: true, user_stories: 1, acceptance_criteria: 2, atcs: 2 };

function confirmButton(container: HTMLElement): HTMLButtonElement {
  return byTestId(container, 'restore-user-story-confirm') as HTMLButtonElement;
}

describe('RestoreUserStoryDialog', () => {
  test('names the story and says what comes back', async () => {
    const text = (await render()).textContent;
    expect(text).toContain('Restore user story');
    expect(text).toContain('Pay by card');
    expect(text).toContain('The acceptance criteria and ATCs its removal took down come back with it. Anything archived on its own before that stays archived.');
    expect(text).toContain('Restore story');
    expect(text).toContain('Cancel');
  });

  test('restores, reports what came back and refreshes', async () => {
    responses = [json({ restored: RESTORED })];
    const container = await render();

    await click(confirmButton(container));

    expect(calls).toEqual([`POST /api/v1/user-stories/${STORY_ID}/restore`]);
    expect(toasts).toEqual(['Restored "Pay by card" with 2 acceptance criteria and 2 ATCs.']);
    expect(refreshes).toBe(1);
    expect(restored).toBe(1);
  });

  test('says a story was already active instead of claiming a restore', async () => {
    responses = [json({ restored: { ...RESTORED, changed: false, user_stories: 0, acceptance_criteria: 0, atcs: 0 } })];
    const container = await render();

    await click(confirmButton(container));

    expect(toasts).toEqual(['"Pay by card" was already active.']);
    expect(restored).toBe(1);
  });

  test('disables both buttons and reads Restoring… while it saves', async () => {
    let answer: (response: Response) => void = () => {};
    globalThis.fetch = (async () => new Promise<Response>((resolve) => { answer = resolve; })) as unknown as typeof fetch;
    const container = await render();

    await click(confirmButton(container));

    expect(confirmButton(container).textContent).toBe('Restoring…');
    expect(confirmButton(container).disabled).toBe(true);
    expect((byTestId(container, 'restore-user-story-cancel') as HTMLButtonElement).disabled).toBe(true);

    await act(async () => { answer(json({ restored: RESTORED })); });
    expect(restored).toBe(1);
  });

  test('keeps a refusal on screen with its reason, and retries', async () => {
    responses = [
      json({ error: { code: 'conflict', message: 'An active user story already uses the key BK-999. Remove that story first, then retry.', details: { reason: 'story_key_collision' } } }, 409),
      json({ restored: RESTORED }),
    ];
    const container = await render();

    await click(confirmButton(container));

    const error = byTestId(container, 'restore-user-story-error');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(error?.textContent).toContain('Could not restore this user story. Nothing changed.');
    expect(error?.textContent).toContain('An active user story already uses the key BK-999. Remove that story first, then retry.');
    expect(confirmButton(container).textContent).toBe('Retry');
    expect(restored).toBe(0);
    expect(refreshes).toBe(0);

    await click(confirmButton(container));

    expect(calls).toHaveLength(2);
    expect(restored).toBe(1);
    expect(byTestId(container, 'restore-user-story-error')).toBeNull();
  });

  test('names a network failure instead of hanging', async () => {
    responses = [new Error('offline')];
    const container = await render();

    await click(confirmButton(container));

    expect(byTestId(container, 'restore-user-story-error')?.textContent).toContain('Network error.');
    expect(confirmButton(container).disabled).toBe(false);
  });

  test('cancels without calling the server', async () => {
    const container = await render();
    await click(byTestId(container, 'restore-user-story-cancel'));
    expect(cancelled).toBe(1);
    expect(calls).toEqual([]);
  });
});
