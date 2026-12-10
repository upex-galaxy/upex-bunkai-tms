import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

// BK-2784 - pasting a screenshot onto a step, rendered in happy-dom (the keyboard test's setup).
// The upload routes are a fetch double that follows the init -> PUT -> commit sequence. No
// browser runs here, so this is not live-UI evidence.
GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: () => {}, refresh: () => {}, replace: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));

const workbench = { registerRunLabel: () => {} };
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({ useWorkbench: () => workbench }));

const toasts: string[] = [];
void mock.module('sonner', () => ({
  toast: {
    success: (message: string) => { toasts.push(message); },
    info: (message: string) => { toasts.push(message); },
    error: (message: string) => { toasts.push(message); },
  },
}));

const channel = { on: () => channel };
const supabase = { channel: () => channel, removeChannel: async () => {}, realtime: {} };
void mock.module('@lib/supabase/client', () => ({ createClient: () => supabase }));
void mock.module('@lib/supabase/realtime-auth', () => ({ subscribeWithUserAuth: () => () => {} }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { RunnerView } = await import('@components/runs/RunnerView');
const { isMacPlatform } = await import('@lib/runs/runner-keyboard');
const { PASTE_NOT_ALLOWED_MESSAGE, PASTE_RUN_CLOSED_MESSAGE } = await import('@lib/runs/paste-evidence');

type RunDetail = Parameters<typeof RunnerView>[0]['run'];
type RunStep = RunDetail['atcs'][number]['steps'][number];
type Attachment = NonNullable<Parameters<typeof RunnerView>[0]['initialAttachments']>[number];

const PNG = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0x49, 0x44, 0x41, 0x54, 1, 2, 3, 0, 0, 0, 0]);
const PDF = new TextEncoder().encode('%PDF-1.7 not an image');
const MIB = 1024 * 1024;
const MOD_LABEL = isMacPlatform(navigator) ? '⌘' : 'Ctrl';

function step(atc: number, position: number): RunStep {
  return { id: `s${atc}${position}`, atc_step_id: null, position, content: `ATC ${atc} step ${position}`, input_data: null, expected: null, status: 'pending', note: null, evidence_url: null, executed_at: null };
}

function makeRun(status: RunDetail['status'] = 'running'): RunDetail {
  const atc = (n: number) => ({ id: `ra${n}`, atc_id: `atc${n}`, position: n, atc_title: `ATC ${n}`, status: 'pending' as const, steps: [1, 2, 3].map(p => step(n, p)) });
  return {
    id: 'run1',
    workspace_id: 'w1',
    project_id: 'p1',
    test_id: 't1',
    environment_id: 'e1',
    environment_name: 'staging',
    status,
    abort_reason: null,
    executor_mode: 'human',
    executor_user_id: 'me',
    test_title: 'RUN-1839',
    version: 1,
    started_at: '2026-11-23T10:00:00Z',
    finished_at: null,
    created_at: '2026-11-23T10:00:00Z',
    updated_at: '2026-11-23T10:00:00Z',
    atc_count: 2,
    step_count: 6,
    module_id: null,
    module_name: 'Checkout',
    atcs: [atc(1), atc(2)],
  };
}

function committed(id: string, stepId: string, filename: string, size: number): Attachment {
  return { id, run_id: 'run1', run_step_id: stepId, filename, content_type: 'image/png', byte_size: size, status: 'committed', created_by: 'me', created_at: '2026-12-10T10:00:00Z', committed_at: '2026-12-10T10:00:05Z' };
}

interface InitCall { stepId: string, body: { filename: string, content_type: string, byte_size: number } }

const realFetch = globalThis.fetch;
let initCalls: InitCall[] = [];
let allCalls: string[] = [];
let active = 0;
let maxActive = 0;
let initRefusal: ((n: number) => Response | null) | null = null;
let putFails = false;
let commitGate: (() => Promise<void>) | null = null;
let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) { await flush(); }
}

function props(run: RunDetail, extra: Record<string, unknown> = {}) {
  return { run, projectSlug: 'shop', canMark: true, canReportBug: true, canAttach: true, currentUserId: 'me', ...extra };
}

async function render(run: RunDetail, extra: Record<string, unknown> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(createElement(RunnerView, props(run, extra))); });
  mounted.push({ container, root });
  await flush();
  return { container, root, rerender: (next: RunDetail, more: Record<string, unknown> = extra) => act(() => { root.render(createElement(RunnerView, props(next, more))); }) };
}

function byId(container: HTMLElement, id: string): HTMLElement {
  const el = container.querySelector(`[data-testid="${id}"]`);
  if (!(el instanceof HTMLElement)) { throw new TypeError(`no element ${id}`); }
  return el;
}

function maybe(container: HTMLElement, id: string): Element | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

function cursorStep(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[aria-current="step"]')).map(el => el.getAttribute('data-testid') ?? '');
}

function png(name: string, size = PNG.length): File {
  const bytes = new Uint8Array(size);
  bytes.set(PNG);
  return new File([bytes], name, { type: 'image/png' });
}

function paste(target: EventTarget, files: File[], text: string | null = null): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const clipboard = {
    files,
    items: [],
    types: [...(files.length > 0 ? ['Files'] : []), ...(text === null ? [] : ['text/plain'])],
    getData: (format: string) => (format === 'text/plain' && text !== null ? text : ''),
  };
  Object.defineProperty(event, 'clipboardData', { value: clipboard });
  act(() => { target.dispatchEvent(event); });
  return event;
}

async function pasteAndSettle(target: EventTarget, files: File[], text: string | null = null) {
  const event = paste(target, files, text);
  await settle();
  return event;
}

function openMarkForm(container: HTMLElement) {
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true, cancelable: true })); });
  return container.querySelector<HTMLTextAreaElement>('textarea[id^="mark-note-"]');
}

beforeEach(() => {
  toasts.length = 0;
  initCalls = [];
  allCalls = [];
  active = 0;
  maxActive = 0;
  initRefusal = null;
  putFails = false;
  commitGate = null;
  let counter = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    allCalls.push(`${method} ${url}`);
    const initMatch = url.match(/\/steps\/([^/]+)\/attachments$/);
    if (initMatch && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as InitCall['body'];
      initCalls.push({ stepId: initMatch[1], body });
      const refusal = initRefusal?.(initCalls.length);
      if (refusal) { return refusal; }
      active += 1;
      maxActive = Math.max(maxActive, active);
      counter += 1;
      return json({ attachment: { id: `att${counter}`, run_step_id: initMatch[1] }, upload: { method: 'PUT', url: `https://storage.test/put/att${counter}`, headers: {} } }, 201);
    }
    if (url.startsWith('https://storage.test/put/')) {
      if (putFails) { throw new TypeError('network down'); }
      return new Response(null, { status: 200 });
    }
    const commitMatch = url.match(/\/steps\/([^/]+)\/attachments\/([^/]+)\/commit$/);
    if (commitMatch) {
      if (commitGate) { await commitGate(); }
      active -= 1;
      const call = initCalls[Number(commitMatch[2].replace('att', '')) - 1];
      return json({ attachment: committed(commitMatch[2], commitMatch[1], call?.body.filename ?? 'x.png', call?.body.byte_size ?? 1) });
    }
    if (method === 'DELETE') { active = Math.max(0, active - 1); return json({}); }
    return json({});
  }) as typeof fetch;
});

afterEach(() => {
  for (const { container, root } of mounted) {
    act(() => root.unmount());
    container.remove();
  }
  mounted = [];
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
});

describe('the target step', () => {
  test('a paste outside any step goes to the current step and shows its counter and the message', async () => {
    const { container } = await render(makeRun());
    const event = await pasteAndSettle(document.body, [png('image.png')]);
    expect(event.defaultPrevented).toBe(true);
    expect(initCalls.map(c => c.stepId)).toEqual(['s11']);
    expect(byId(container, 'runner-step-attach-count-1-1').textContent).toBe('1 / 10');
    expect(toasts).toEqual(['Pasted image added to ATC 1, step 1']);
  });

  test('the step holding the focus wins and the current step does not move', async () => {
    const { container } = await render(makeRun());
    const inside = byId(container, 'runner-step-attach-1-2');
    inside.focus();
    await pasteAndSettle(inside, [png('image.png')]);
    expect(initCalls.map(c => c.stepId)).toEqual(['s12']);
    expect(cursorStep(container)).toEqual(['runner-step-1-1']);
    expect(toasts).toEqual(['Pasted image added to ATC 1, step 2']);
  });

  test('the message names the ATC and the step the screen draws on a later ATC', async () => {
    const { container } = await render(makeRun());
    const inside = byId(container, 'runner-step-attach-2-3');
    await pasteAndSettle(inside, [png('image.png')]);
    expect(initCalls.map(c => c.stepId)).toEqual(['s23']);
    expect(toasts).toEqual(['Pasted image added to ATC 2, step 3']);
  });

  test('a pasted image behaves like an attached one: it opens full size and the step keeps its result', async () => {
    const { container } = await render(makeRun());
    await pasteAndSettle(document.body, [png('checkout-error.png')]);
    const open = container.querySelector<HTMLElement>('[data-testid^="runner-step-attachment-open-"]');
    expect(open?.getAttribute('aria-label')).toBe('Open checkout-error.png');
    expect(container.querySelector('[data-testid^="runner-step-attachment-remove-"]')).not.toBeNull();
    expect(byId(container, 'runner-step-1-1').textContent).not.toContain('Passed');
  });
});

describe('pasting while typing in a step', () => {
  test('plain text pastes as text and nothing is attached', async () => {
    const { container } = await render(makeRun());
    const note = openMarkForm(container)!;
    const event = await pasteAndSettle(note, [], 'some text');
    expect(event.defaultPrevented).toBe(false);
    expect(allCalls).toEqual([]);
    expect(toasts).toEqual([]);
  });

  test('an image together with plain text pastes the text and attaches nothing', async () => {
    const { container } = await render(makeRun());
    const note = openMarkForm(container)!;
    const event = await pasteAndSettle(note, [png('image.png')], 'some text');
    expect(event.defaultPrevented).toBe(false);
    expect(allCalls).toEqual([]);
  });

  test('an image without text attaches to that step and leaves the field unchanged', async () => {
    const { container } = await render(makeRun());
    const note = openMarkForm(container)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, 'kept');
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pasteAndSettle(note, [png('image.png')]);
    expect(initCalls.map(c => c.stepId)).toEqual(['s11']);
    expect(note.value).toBe('kept');
  });

  test('the Evidence link field takes an image-only paste the same way', async () => {
    const { container } = await render(makeRun());
    openMarkForm(container);
    const link = container.querySelector<HTMLInputElement>('input[id^="mark-evidence-"]')!;
    await pasteAndSettle(link, [png('image.png')]);
    expect(initCalls.map(c => c.stepId)).toEqual(['s11']);
    expect(link.value).toBe('');
  });

  test('an editable field outside any step keeps the browser paste', async () => {
    const { container } = await render(makeRun());
    const outside = document.createElement('textarea');
    document.body.appendChild(outside);
    const event = await pasteAndSettle(outside, [png('image.png')]);
    expect(event.defaultPrevented).toBe(false);
    expect(allCalls).toEqual([]);
    expect(container).toBeDefined();
  });
});

describe('outside any field', () => {
  test('text only changes nothing and shows no message', async () => {
    await render(makeRun());
    const event = await pasteAndSettle(document.body, [], 'just text');
    expect(event.defaultPrevented).toBe(false);
    expect(allCalls).toEqual([]);
    expect(toasts).toEqual([]);
  });

  test('an image copied with text attaches the image', async () => {
    await render(makeRun());
    await pasteAndSettle(document.body, [png('image.png')], 'alt text');
    expect(initCalls).toHaveLength(1);
  });
});

describe('accepted and refused content', () => {
  test('a PDF is refused in the step with the frozen copy and no request', async () => {
    const { container } = await render(makeRun());
    await pasteAndSettle(document.body, [new File([PDF], 'report.pdf', { type: 'application/pdf' })]);
    expect(allCalls).toEqual([]);
    expect(byId(container, 'runner-step-attach-error-1-1').textContent).toContain('Only PNG, JPEG or WebP images are accepted.');
    expect(byId(container, 'runner-step-attach-count-1-1').textContent).toBe('0 / 10');
    expect(toasts).toEqual([]);
  });

  test('10 MiB attaches and 10 MiB plus one byte is refused', async () => {
    const { container } = await render(makeRun());
    await pasteAndSettle(document.body, [png('image.png', 10 * MIB)]);
    expect(initCalls.map(c => c.body.byte_size)).toEqual([10 * MIB]);
    await pasteAndSettle(document.body, [png('big.png', (10 * MIB) + 1)]);
    expect(initCalls).toHaveLength(1);
    expect(byId(container, 'runner-step-attach-error-1-1').textContent).toContain('Images must be 10 MiB or smaller.');
  });

  test('an animated image is refused with the animated copy', async () => {
    const { container } = await render(makeRun());
    const apng = Uint8Array.from([...PNG.slice(0, 33), 0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4C, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    await pasteAndSettle(document.body, [new File([apng], 'anim.png', { type: 'image/png' })]);
    expect(allCalls).toEqual([]);
    expect(byId(container, 'runner-step-attach-error-1-1').textContent).toContain('Animated images are not supported.');
  });

  test('three images at 9 of 10: the first attaches, the other two are refused with the step copy', async () => {
    initRefusal = n => (n > 1 ? json({ error: { message: 'This step already holds the maximum evidence (10 images or 50 MiB).' } }, 409) : null);
    const nine = Array.from({ length: 9 }, (_, i) => committed(`pre${i}`, 's11', `pre${i}.png`, 10));
    const { container } = await render(makeRun(), { initialAttachments: nine });
    await pasteAndSettle(document.body, [png('a.png'), png('b.png'), png('c.png')]);
    expect(initCalls).toHaveLength(3);
    expect(byId(container, 'runner-step-attach-count-1-1').textContent).toBe('10 / 10');
    expect(container.querySelectorAll('[data-testid="runner-step-attach-error-1-1"]')).toHaveLength(2);
    expect(container.textContent).toContain('This step already holds the maximum evidence (10 images or 50 MiB).');
    expect(toasts).toEqual(['Pasted image added to ATC 1, step 1']);
  });

  test('the Run quota copy from the server is shown as received', async () => {
    initRefusal = () => json({ error: { message: 'This Run already holds the maximum evidence (250 MiB).' } }, 409);
    const { container } = await render(makeRun());
    await pasteAndSettle(document.body, [png('a.png')]);
    expect(byId(container, 'runner-step-attach-error-1-1').textContent).toContain('This Run already holds the maximum evidence (250 MiB).');
  });

  test('a dropped connection shows why it failed and holds no new image', async () => {
    putFails = true;
    const { container } = await render(makeRun());
    await pasteAndSettle(document.body, [png('a.png')]);
    expect(byId(container, 'runner-step-attach-error-1-1').textContent).toContain('Could not reach the server. Nothing was saved. Try again.');
    expect(byId(container, 'runner-step-attach-count-1-1').textContent).toBe('0 / 10');
    expect(toasts).toEqual([]);
  });
});

describe('names', () => {
  test('unnamed images get the UTC name and -2, and a real name is kept', async () => {
    await render(makeRun());
    await pasteAndSettle(document.body, [png('image.png'), png(''), png('checkout-error.png')]);
    const names = initCalls.map(c => c.body.filename);
    expect(names[0]).toMatch(/^pasted-screenshot-\d{8}-\d{6}\.png$/);
    expect(names[1]).toBe(names[0].replace('.png', '-2.png'));
    expect(names[2]).toBe('checkout-error.png');
    expect(toasts).toEqual(['3 pasted images added to ATC 1, step 1']);
  });
});

describe('when paste is silenced or refused', () => {
  test('any open dialog silences paste', async () => {
    await render(makeRun());
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    const event = await pasteAndSettle(document.body, [png('image.png')]);
    expect(event.defaultPrevented).toBe(false);
    expect(allCalls).toEqual([]);
    expect(toasts).toEqual([]);
  });

  test('a closed Run attaches nothing and says why', async () => {
    await render(makeRun('passed'));
    await pasteAndSettle(document.body, [png('image.png')]);
    expect(allCalls).toEqual([]);
    expect(toasts).toEqual([PASTE_RUN_CLOSED_MESSAGE]);
    expect(PASTE_RUN_CLOSED_MESSAGE).toBe('This run is already closed and cannot accept new evidence.');
  });

  test('a viewer attaches nothing and says why', async () => {
    await render(makeRun(), { canAttach: false });
    await pasteAndSettle(document.body, [png('image.png')]);
    expect(allCalls).toEqual([]);
    expect(toasts).toEqual([PASTE_NOT_ALLOWED_MESSAGE]);
    expect(PASTE_NOT_ALLOWED_MESSAGE).toBe('You cannot attach evidence on this run.');
  });
});

describe('uploads in flight', () => {
  test('a second paste joins the queue and no two uploads run at once', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    commitGate = async () => gate;
    const { container } = await render(makeRun());
    paste(document.body, [png('a.png')]);
    await settle(3);
    paste(document.body, [png('b.png')]);
    await settle(3);
    expect(maxActive).toBe(1);
    expect(initCalls).toHaveLength(1);
    expect(byId(container, 'runner-step-attach-1-1').hasAttribute('disabled')).toBe(true);
    commitGate = null;
    release();
    await settle(12);
    expect(initCalls).toHaveLength(2);
    expect(maxActive).toBe(1);
    expect(byId(container, 'runner-step-attach-count-1-1').textContent).toBe('2 / 10');
  });

  test('a Run that closes in the middle keeps what committed and does not attempt the rest', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    commitGate = async () => gate;
    const { container, rerender } = await render(makeRun());
    paste(document.body, [png('a.png'), png('b.png'), png('c.png')]);
    await settle(3);
    rerender(makeRun('passed'));
    await settle(2);
    commitGate = null;
    release();
    await settle(12);
    expect(initCalls).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid^="runner-step-attachment-open-"]')).toHaveLength(1);
    expect(maybe(container, 'runner-step-attach-error-1-1')).toBeNull();
  });
});

describe('the paste hint', () => {
  test('the legend shows it to a member on a running Run, with the platform modifier', async () => {
    const { container } = await render(makeRun());
    const legend = byId(container, 'runner-shortcut-legend').textContent ?? '';
    expect(legend).toContain(`${MOD_LABEL}V`);
    expect(legend).toContain('paste screenshot');
  });

  test('the legend hides it from a viewer and on a closed Run', async () => {
    const viewer = await render(makeRun(), { canAttach: false });
    expect(byId(viewer.container, 'runner-shortcut-legend').textContent).not.toContain('paste screenshot');
    const closed = await render(makeRun('passed'));
    expect(byId(closed.container, 'runner-shortcut-legend').textContent).not.toContain('paste screenshot');
  });

  test('the Attach button tooltip names pasting', async () => {
    const { container } = await render(makeRun());
    expect(byId(container, 'runner-step-attach-1-1').getAttribute('title')).toBe('Attach an image, or paste a screenshot');
  });
});
