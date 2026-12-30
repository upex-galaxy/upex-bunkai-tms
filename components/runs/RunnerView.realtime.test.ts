import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: () => {}, refresh: () => {}, replace: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));

const workbench = { registerRunLabel: () => {} };
void mock.module('@app/(app)/projects/[projectSlug]/workbench-context', () => ({ useWorkbench: () => workbench }));

interface Listener { table: string, filter: string, notify: () => void }
let listeners: Listener[] = [];
const channel = {
  on: (_type: string, binding: { table: string, filter: string }, notify: () => void) => {
    listeners.push({ table: binding.table, filter: binding.filter, notify });
    return channel;
  },
};
const supabase = { channel: () => channel, removeChannel: async () => {}, realtime: {} };
void mock.module('@lib/supabase/client', () => ({ createClient: () => supabase }));
void mock.module('@lib/supabase/realtime-auth', () => ({ subscribeWithUserAuth: () => () => {} }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { RunnerView } = await import('@components/runs/RunnerView');
const { DEFAULT_REFETCH_DEBOUNCE_MS } = await import('@lib/runs/realtime-run-channel');

type RunDetail = Parameters<typeof RunnerView>[0]['run'];

function makeRun(over: Partial<RunDetail> = {}): RunDetail {
  const steps = [1, 2].map(position => ({
    id: `s${position}`,
    atc_step_id: null,
    position,
    content: `step ${position}`,
    input_data: null,
    expected: null,
    status: position === 1 ? 'failed' as const : 'passed' as const,
    note: null,
    evidence_url: null,
    executed_at: '2026-12-30T10:01:00Z',
  }));
  return {
    id: 'run1',
    workspace_id: 'w1',
    project_id: 'p1',
    test_id: 't1',
    environment_id: 'e1',
    environment_name: 'staging',
    status: 'running',
    abort_reason: null,
    executor_mode: 'agent',
    executor_user_id: 'someone-else',
    test_title: 'Checkout guest',
    version: 1,
    started_at: '2026-12-30T10:00:00Z',
    finished_at: null,
    created_at: '2026-12-30T10:00:00Z',
    updated_at: '2026-12-30T10:00:00Z',
    atc_count: 1,
    step_count: 2,
    module_id: null,
    module_name: 'Checkout',
    atcs: [{ id: 'ra1', atc_id: 'atc1', position: 1, atc_title: 'ATC 1', status: 'failed', steps }],
    ...over,
  };
}

const realFetch = globalThis.fetch;
let stored: RunDetail;
let reads: string[] = [];
let unmount: (() => void) | null = null;

beforeEach(() => {
  listeners = [];
  reads = [];
  stored = makeRun();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    reads.push(String(input));
    return new Response(JSON.stringify({ run: stored }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});

afterEach(() => {
  unmount?.();
  unmount = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
});

async function open(member: boolean) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(RunnerView, { run: makeRun(), projectSlug: 'shop', canMark: member, canAbort: member, canFinish: member }));
  });
  unmount = () => act(() => root.unmount());
  return container;
}

async function announceClose(closed: Partial<RunDetail>) {
  stored = makeRun({ finished_at: '2026-12-30T10:05:00Z', version: 2, ...closed });
  await act(async () => {
    for (const listener of listeners.filter(l => l.table === 'runs' && l.filter === 'id=eq.run1')) { listener.notify(); }
    await new Promise(resolve => setTimeout(resolve, DEFAULT_REFETCH_DEBOUNCE_MS + 50));
  });
}

const has = (container: HTMLElement, id: string) => container.querySelector(`[data-testid="${id}"]`) !== null;

describe('BK-3620: a run closed by someone else after every step has a result', () => {
  test('a member sees the abort without a reload and is no longer offered Finish and Abort', async () => {
    const container = await open(true);
    expect([has(container, 'runner-finish-button'), has(container, 'runner-abort-button')]).toEqual([true, true]);

    await announceClose({ status: 'aborted', abort_reason: 'The runner lost its connection' });

    expect(reads).toEqual(['/api/v1/runs/run1']);
    expect(container.textContent).toContain('The runner lost its connection');
    expect([has(container, 'runner-finish-button'), has(container, 'runner-abort-button')]).toEqual([false, false]);
  });

  test('a viewer sees the finished run without a reload', async () => {
    const container = await open(false);
    expect(has(container, 'runner-final-verdict')).toBe(false);

    await announceClose({ status: 'failed' });

    expect(has(container, 'runner-final-verdict')).toBe(true);
  });
});
