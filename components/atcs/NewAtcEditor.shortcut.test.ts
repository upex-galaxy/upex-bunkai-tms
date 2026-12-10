import type { AcceptanceCriterion, UserStory } from '@lib/types';
import type { ChangeEvent } from 'react';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

// BK-3094 — the save shortcut on the new ATC screen, rendered in happy-dom. The create endpoint is a fetch double; no browser runs here.
GlobalRegistrator.register();
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await GlobalRegistrator.unregister();
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');

const events: string[] = [];
const ROUTER = {
  push: (href: string) => { events.push(`push ${href}`); },
  refresh: () => { events.push('refresh'); },
};
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER }));
void mock.module('sonner', () => ({
  toast: { success: (message: string) => { events.push(`toast ${message}`); }, error: () => {} },
}));
void mock.module('@app/(app)/atcs/actions', () => ({
  revalidateAfterAtcCreated: async () => { events.push('revalidate'); },
}));

function StepEditorStub({ language, value, onChange }: { language: string, value: string, onChange: (next: string) => void }) {
  return createElement('textarea', {
    'data-testid': `step-editor-${language}`,
    value,
    'onChange': (e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value),
  });
}
void mock.module('next/dynamic', () => ({ default: () => StepEditorStub }));

const { NewAtcEditor } = await import('./NewAtcEditor');

const PROJECT_ID = '00000000-0000-4000-8000-000000000001';
const MODULE_ID = '00000000-0000-4000-8000-000000000002';
const STORY_ID = '00000000-0000-4000-8000-000000000003';
const AC_ID = '00000000-0000-4000-8000-000000000004';
const ATC_ID = '00000000-0000-4000-8000-000000000005';
const NOW = '2026-11-25T00:00:00Z';

const STORY: UserStory = {
  id: STORY_ID,
  module_id: MODULE_ID,
  project_id: PROJECT_ID,
  title: 'Guest checkout',
  description: null,
  external_id: 'US-7',
  external_url: null,
  status: 'ready_to_test',
  created_at: NOW,
  archived_at: null,
};
const AC: AcceptanceCriterion = { id: AC_ID, user_story_id: STORY_ID, title: 'Totals add up', description: null, position: 1, created_at: NOW, archived_at: null };

const realFetch = globalThis.fetch;
let pending: Promise<Response>;
let releasePending: (value: Response) => void = () => {};
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function mountEditor(title: string) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(NewAtcEditor, {
      projectSlug: 'checkout',
      modules: [{ id: MODULE_ID, path: 'checkout', name: 'checkout' }],
      stories: [STORY],
      storyAcs: { [STORY_ID]: [AC] },
      initialStoryId: STORY_ID,
      initialAcIds: [AC_ID],
      initialModuleId: MODULE_ID,
    }));
  });
  mounted.push({ container, root });
  await act(async () => {
    type(container.querySelector('[data-testid="new-atc-title"]') as HTMLInputElement, title);
    type(container.querySelector('[data-testid="step-editor-markdown"]') as HTMLTextAreaElement, '01. Open the cart');
  });
  return container;
}

async function pressKey(init: KeyboardEventInit, target: EventTarget = document.body): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

beforeEach(() => {
  events.length = 0;
  let release: (value: Response) => void = () => {};
  pending = new Promise<Response>((resolve) => { release = resolve; });
  releasePending = release;
  globalThis.fetch = (async () => {
    events.push('post');
    return pending;
  }) as unknown as typeof fetch;
});

afterEach(() => {
  for (const { container, root } of mounted) {
    act(() => root.unmount());
    container.remove();
  }
  mounted = [];
  globalThis.fetch = realFetch;
});

const CREATED = () => new Response(JSON.stringify({ atc: { id: ATC_ID } }), { status: 201, headers: { 'content-type': 'application/json' } });

describe('new ATC: save shortcut', () => {
  test('Ctrl+S creates exactly one ATC and blocks the browser save page', async () => {
    await mountEditor('Totals add up at checkout');
    const first = await pressKey({ ctrlKey: true });
    expect(first.defaultPrevented).toBe(true);
    const second = await pressKey({ ctrlKey: true });
    const held = await pressKey({ ctrlKey: true, repeat: true });
    expect(second.defaultPrevented).toBe(true);
    expect(held.defaultPrevented).toBe(true);
    await act(async () => { releasePending(CREATED()); });
    expect(events.filter(e => e === 'post')).toEqual(['post']);
    expect(events).toContain(`push /projects/checkout/atcs/${ATC_ID}`);
  });

  test('works from inside a field', async () => {
    const container = await mountEditor('Totals add up at checkout');
    await pressKey({ ctrlKey: true }, container.querySelector('[data-testid="new-atc-title"]')!);
    expect(events).toEqual(['post']);
  });

  test('a refused save writes nothing, says why and still blocks the browser', async () => {
    const container = await mountEditor('ab');
    const event = await pressKey({ ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(events).toEqual([]);
    expect(container.querySelector('[data-testid="new-atc-error"]')?.textContent).toBe('Title must be between 3 and 200 characters.');
  });

  test('ignores a bare S, Shift and Alt chords and leaves the browser alone', async () => {
    await mountEditor('Totals add up at checkout');
    const bare = await pressKey({});
    const shift = await pressKey({ ctrlKey: true, shiftKey: true });
    const alt = await pressKey({ ctrlKey: true, altKey: true });
    expect([bare, shift, alt].map(e => e.defaultPrevented)).toEqual([false, false, false]);
    expect(events).toEqual([]);
  });

  test('does nothing while a dialog is open, yet still blocks the browser', async () => {
    await mountEditor('Totals add up at checkout');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    const event = await pressKey({ ctrlKey: true });
    dialog.remove();
    expect(event.defaultPrevented).toBe(true);
    expect(events).toEqual([]);
  });

  test('a failed save keeps the draft and allows an explicit retry only', async () => {
    const container = await mountEditor('Totals add up at checkout');
    await pressKey({ ctrlKey: true });
    await pressKey({ ctrlKey: true });
    expect(events).toEqual(['post']);
    await act(async () => { releasePending(new Response(JSON.stringify({ error: { code: 'internal', message: 'Boom.' } }), { status: 500, headers: { 'content-type': 'application/json' } })); });
    expect(events).toEqual(['post']);
    expect((container.querySelector('[data-testid="new-atc-title"]') as HTMLInputElement).value).toBe('Totals add up at checkout');
    expect(container.querySelector('[data-testid="new-atc-error"]')?.textContent).toBe('Boom.');
    await pressKey({ ctrlKey: true });
    expect(events).toEqual(['post', 'post']);
  });

  test('both the button chips and its hint follow the computer', async () => {
    const container = await mountEditor('Totals add up at checkout');
    const button = container.querySelector('[data-testid="new-atc-submit"]') as HTMLElement;
    expect(Array.from(button.querySelectorAll('.kbd')).map(k => k.textContent)).toEqual(['Ctrl', 'S']);
    expect(button.getAttribute('title')).toBe('Create ATC (Ctrl+S)');
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Control+S');
    expect(Array.from(button.querySelectorAll('.kbd')).every(k => k.getAttribute('aria-hidden') === 'true')).toBe(true);
  });

  test('stops listening once the editor is gone', async () => {
    await mountEditor('Totals add up at checkout');
    for (const { container, root } of mounted) {
      act(() => root.unmount());
      container.remove();
    }
    mounted = [];
    const event = await pressKey({ ctrlKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(events).toEqual([]);
  });
});
