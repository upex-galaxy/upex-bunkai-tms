import type { PlanArchiveDeps } from '@lib/test-plans/archive-action';
import type { TestPlanArchiveResult } from '@lib/test-plans/archive-client';
import { runPlanArchiveAction } from '@lib/test-plans/archive-action';
import { setTestPlanArchived } from '@lib/test-plans/archive-client';
import { allPlansArchivedCopy, plansListHref, plansSubline } from '@lib/test-plans/archive-view';
import { afterEach, describe, expect, it } from 'bun:test';

describe('plansListHref', () => {
  it('combines the status filter with Show archived', () => {
    expect(plansListHref('checkout')).toBe('/projects/checkout/plans');
    expect(plansListHref('checkout', { status: 'closed' })).toBe('/projects/checkout/plans?status=closed');
    expect(plansListHref('checkout', { showArchived: true })).toBe('/projects/checkout/plans?archived=show');
    expect(plansListHref('checkout', { status: 'closed', showArchived: true })).toBe('/projects/checkout/plans?status=closed&archived=show');
  });
});

describe('list copy', () => {
  it('counts the rows shown and names the archived ones', () => {
    expect(plansSubline({ shownCount: 3, shownArchivedCount: 1 })).toBe('3 plans · 1 archived');
    expect(plansSubline({ shownCount: 1, shownArchivedCount: 0 })).toBe('1 plan');
  });

  it('says where the plans of an empty default list are', () => {
    expect(allPlansArchivedCopy(1, null)).toBe('The only test plan of this project is archived.');
    expect(allPlansArchivedCopy(4, null)).toBe('All 4 test plans of this project are archived.');
    expect(allPlansArchivedCopy(2, 'closed')).toBe('All 2 closed test plans of this project are archived.');
  });
});

interface Shown { kind: string, message: string, description?: string, action?: { label: string, onClick: () => void } }

async function run(archived: boolean, result: TestPlanArchiveResult) {
  const shown: Shown[] = [];
  const requests: string[] = [];
  const pushed: string[] = [];
  let refreshes = 0;
  let retries = 0;
  const deps: PlanArchiveDeps = {
    request: async (id, action) => {
      requests.push(`${id}:${action}`);
      return result;
    },
    success: (message, options) => { shown.push({ kind: 'success', message, ...options }); },
    error: (message, options) => { shown.push({ kind: 'error', message, ...options }); },
    push: (href) => { pushed.push(href); },
    refresh: () => { refreshes += 1; },
  };
  await runPlanArchiveAction({ testPlanId: 'p1', name: 'Sprint 12', archived, showArchivedHref: '/plans?archived=show' }, deps, () => { retries += 1; });
  shown[0]?.action?.onClick();
  return { shown: shown[0], requests, pushed, refreshes, retries };
}

describe('runPlanArchiveAction', () => {
  it('archives, names the plan and offers Show archived', async () => {
    const outcome = await run(false, { ok: true, changed: true });
    expect(outcome.requests).toEqual(['p1:archive']);
    expect(outcome.shown).toMatchObject({ kind: 'success', message: 'Archived “Sprint 12”.', action: { label: 'Show archived' } });
    expect(outcome.pushed).toEqual(['/plans?archived=show']);
    expect(outcome.refreshes).toBe(1);
  });

  it('restores and names the plan', async () => {
    const outcome = await run(true, { ok: true, changed: true });
    expect(outcome.requests).toEqual(['p1:restore']);
    expect(outcome.shown).toMatchObject({ kind: 'success', message: 'Restored “Sprint 12”.' });
    expect(outcome.refreshes).toBe(1);
  });

  it('does not claim a change somebody else already made', async () => {
    expect((await run(false, { ok: true, changed: false })).shown?.message).toBe('“Sprint 12” was already archived.');
    expect((await run(true, { ok: true, changed: false })).shown?.message).toBe('“Sprint 12” is already active.');
  });

  for (const [archived, message] of [
    [false, 'Could not archive “Sprint 12”. Nothing changed.'],
    [true, 'Could not restore “Sprint 12”. Nothing changed.'],
  ] as const) {
    it(`leaves the list alone and offers Try again: ${message}`, async () => {
      const outcome = await run(archived, { ok: false, forbidden: false, errorMessage: 'Network error.' });
      expect(outcome.shown).toMatchObject({ kind: 'error', message, description: 'Network error.', action: { label: 'Try again' } });
      expect(outcome.retries).toBe(1);
      expect(outcome.refreshes).toBe(0);
    });
  }

  it('offers no retry when the role is the reason', async () => {
    const outcome = await run(false, { ok: false, forbidden: true, errorMessage: 'no' });
    expect(outcome.shown?.message).toBe('Archiving and restoring test plans require the member role or higher.');
    expect(outcome.shown?.action).toBeUndefined();
  });
});

describe('setTestPlanArchived', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  function answer(response: () => Promise<Response>) {
    const calls: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url}`);
      return response();
    }) as unknown as typeof fetch;
    return calls;
  }

  it('posts to the action of the plan and reports whether it changed', async () => {
    const calls = answer(async () => Response.json({ test_plan: { changed: true } }));
    expect(await setTestPlanArchived('p1', 'archive')).toEqual({ ok: true, changed: true });
    expect(calls).toEqual(['POST /api/v1/test-plans/p1/archive']);
  });

  it('carries the server message and tells a role refusal apart', async () => {
    answer(async () => Response.json({ error: { message: 'Read-only.' } }, { status: 422 }));
    expect(await setTestPlanArchived('p1', 'restore')).toEqual({ ok: false, forbidden: false, errorMessage: 'Read-only.' });
    answer(async () => Response.json({ error: { message: 'No.' } }, { status: 403 }));
    expect(await setTestPlanArchived('p1', 'restore')).toMatchObject({ forbidden: true });
  });

  it('survives a lost connection', async () => {
    answer(async () => { throw new TypeError('offline'); });
    expect(await setTestPlanArchived('p1', 'archive')).toEqual({ ok: false, forbidden: false, errorMessage: 'Network error.' });
  });
});
