import type { AcceptanceCriterion, Atc, Module, UserStory } from '@lib/types';
import type { ChangeEvent } from 'react';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

// BK-3094 — the save shortcut on the saved ATC screen, rendered in happy-dom with Monaco stubbed. Not live-UI evidence.
GlobalRegistrator.register();
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await GlobalRegistrator.unregister();
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');

const events: string[] = [];
const ROUTER = { push: () => {}, refresh: () => { events.push('refresh'); }, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const WORKBENCH = { canCreate: true };
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER }));
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({ useWorkbench: () => WORKBENCH }));
void mock.module('@app/(app)/atcs/actions', () => ({ revalidateAfterArchiveChange: async () => {}, revalidateAfterAtcCreated: async () => {} }));
void mock.module('sonner', () => ({
  toast: {
    success: (message: string) => { events.push(`success ${message}`); },
    error: (message: string) => { events.push(`error ${message}`); },
  },
}));

function StepEditorStub({ language, value, onChange }: { language: string, value: string, onChange: (next: string) => void }) {
  return createElement('textarea', {
    'data-testid': `step-editor-${language}`,
    value,
    'onChange': (e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value),
  });
}
void mock.module('next/dynamic', () => ({ default: () => StepEditorStub }));

const { AtcEditor } = await import('@components/atcs/AtcEditor');

const realFetch = globalThis.fetch;
globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const PROJECT_ID = '00000000-0000-4000-8000-000000000001';
const MODULE_ID = '00000000-0000-4000-8000-000000000002';
const STORY_ID = '00000000-0000-4000-8000-000000000003';
const AC_ONE = '00000000-0000-4000-8000-000000000004';
const ATC_ID = '00000000-0000-4000-8000-000000000006';
const NOW = '2026-11-22T00:00:00Z';

const STORY: UserStory = {
  id: STORY_ID,
  module_id: MODULE_ID,
  project_id: PROJECT_ID,
  title: 'Pay with a saved card',
  description: null,
  external_id: 'US-42',
  external_url: null,
  status: 'ready_to_test',
  created_at: NOW,
  archived_at: null,
};
const AC: AcceptanceCriterion = { id: AC_ONE, user_story_id: STORY_ID, title: 'Card is charged', description: null, position: 1, created_at: NOW, archived_at: null };
const MODULE: Module = {
  id: MODULE_ID,
  project_id: PROJECT_ID,
  parent_module_id: null,
  path: 'checkout',
  name: 'checkout',
  position: 1,
  description: null,
  created_at: NOW,
  archived_at: null,
};
const ATC: Atc = {
  id: ATC_ID,
  project_id: PROJECT_ID,
  module_id: MODULE_ID,
  user_story_id: STORY_ID,
  slug: 'checkout/atc-20409822',
  title: 'Pay with a saved card',
  layer: 'UI',
  version: 1,
  status: 'pass',
  tags: [],
  technique: null,
  priority: null,
  created_at: NOW,
  updated_at: NOW,
  archived_at: null,
};

type SaveResult = { ok: true, affectedTestCount: number } | { ok: false, error: string };
let saves: string[] = [];
let release: (result: SaveResult) => void = () => {};
let failSave: (reason: Error) => void = () => {};
let pending: Promise<SaveResult>;
const onSave = async (input: { title: string }) => {
  saves.push(input.title);
  return pending;
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function mount(acIds: string[]) {
  await act(async () => {
    root.render(createElement(AtcEditor, {
      atc: ATC,
      module: MODULE,
      modulePath: 'checkout',
      initialSteps: [],
      initialAssertions: [],
      initialAcIds: acIds,
      stories: [STORY],
      storyAcs: { [STORY_ID]: [AC] },
      projectSlug: 'checkout',
      onSave,
    }));
  });
}

async function pressKey(init: KeyboardEventInit, target: EventTarget = document.body): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

function setTitle(value: string) {
  const input = container.querySelector('input') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  events.length = 0;
  saves = [];
  pending = new Promise<SaveResult>((resolve, reject) => { release = resolve; failSave = reject; });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { release({ ok: true, affectedTestCount: 0 }); });
  act(() => root.unmount());
  container.remove();
});

describe('saved ATC: save shortcut', () => {
  test('Ctrl+S saves the changed title once, with the button confirmation', async () => {
    await mount([AC_ONE]);
    await act(async () => { setTitle('Pay with a stored card'); });
    const first = await pressKey({ ctrlKey: true });
    await pressKey({ ctrlKey: true });
    await pressKey({ ctrlKey: true, repeat: true });
    expect(first.defaultPrevented).toBe(true);
    expect(saves).toEqual(['Pay with a stored card']);
    await act(async () => { release({ ok: true, affectedTestCount: 0 }); });
    expect(events.filter(e => e.startsWith('success'))).toHaveLength(1);
    expect(events).toContain('refresh');
  });

  test('works with the cursor inside the title field', async () => {
    await mount([AC_ONE]);
    await pressKey({ ctrlKey: true }, container.querySelector('input')!);
    expect(saves).toEqual(['Pay with a saved card']);
  });

  test('without a bound criterion nothing is saved and the button reason is shown', async () => {
    await mount([]);
    const event = await pressKey({ ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(saves).toEqual([]);
    expect(events).toEqual(['error Bind at least one Acceptance Criterion to enable Save']);
  });

  test('a 2-character title is refused with the title message', async () => {
    await mount([AC_ONE]);
    await act(async () => { setTitle('ab'); });
    await pressKey({ ctrlKey: true });
    expect(saves).toEqual([]);
    expect(events).toEqual(['error Title must be between 3 and 200 characters.']);
  });

  test('other chords are left alone', async () => {
    await mount([AC_ONE]);
    const shift = await pressKey({ ctrlKey: true, shiftKey: true });
    const alt = await pressKey({ ctrlKey: true, altKey: true });
    const bare = await pressKey({});
    expect([shift, alt, bare].map(e => e.defaultPrevented)).toEqual([false, false, false]);
    expect(saves).toEqual([]);
  });

  test('does nothing while the archive confirmation is open', async () => {
    await mount([AC_ONE]);
    await act(async () => { (container.querySelector('[data-testid="atc-editor-archive"]') as HTMLElement).click(); });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    const event = await pressKey({ ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(saves).toEqual([]);
    expect(document.querySelector('[data-testid="archive-atc-dialog"]')).not.toBeNull();
  });

  test('a failed save keeps the draft and a later press sends exactly one new save', async () => {
    await mount([AC_ONE]);
    await act(async () => { setTitle('Pay with a stored card'); });
    await pressKey({ ctrlKey: true });
    await pressKey({ ctrlKey: true });
    expect(saves).toHaveLength(1);
    await act(async () => { release({ ok: false, error: 'Boom.' }); });
    expect(events).toEqual(['error Boom.']);
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('Pay with a stored card');
    expect(saves).toHaveLength(1);
    pending = new Promise<SaveResult>((resolve) => { release = resolve; });
    await pressKey({ ctrlKey: true });
    expect(saves).toHaveLength(2);
  });

  test('a save that throws keeps the draft on the editor and allows one retry', async () => {
    await mount([AC_ONE]);
    await act(async () => { setTitle('Pay with a stored card'); });
    await pressKey({ ctrlKey: true });
    expect(saves).toHaveLength(1);
    await act(async () => { failSave(new Error('503')); });
    expect(events).toEqual(['error Could not save the ATC. Your edits are kept, try again.']);
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('Pay with a stored card');
    pending = new Promise<SaveResult>((resolve) => { release = resolve; });
    await pressKey({ ctrlKey: true });
    expect(saves).toHaveLength(2);
  });

  test('the Save ATC button shows the Ctrl keys and hint', async () => {
    await mount([AC_ONE]);
    const button = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Save ATC'))!;
    expect(Array.from(button.querySelectorAll('.kbd')).map(k => k.textContent)).toEqual(['Ctrl', 'S']);
    expect(button.getAttribute('title')).toBe('Save ATC (Ctrl+S)');
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Control+S');
    expect(Array.from(button.querySelectorAll('.kbd')).every(k => k.getAttribute('aria-hidden') === 'true')).toBe(true);
  });
});
