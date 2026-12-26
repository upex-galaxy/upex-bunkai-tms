import { archiveBug, restoreBug } from '@lib/bugs/archive-client';
import { afterEach, describe, expect, test } from 'bun:test';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function answer(status: number, body: unknown): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return calls;
}

describe('BK-3309 archive client', () => {
  test('archives and restores through their own endpoints', async () => {
    const calls = answer(200, { changed: true, bug: { module: { archived_at: null } } });
    expect(await archiveBug('b1')).toEqual({ ok: true, changed: true, moduleArchived: false });
    await restoreBug('b1');
    expect(calls).toEqual(['POST /api/v1/bugs/b1/archive', 'POST /api/v1/bugs/b1/restore']);
  });

  test('reports a repeated call and an archived module', async () => {
    answer(200, { changed: false, bug: { module: { archived_at: '2026-12-01T00:00:00Z' } } });
    expect(await restoreBug('b1')).toEqual({ ok: true, changed: false, moduleArchived: true });
  });

  test('words a viewer refusal, a missing defect and a server refusal', async () => {
    answer(403, {});
    expect(await archiveBug('b1')).toEqual({ ok: false, errorMessage: 'You do not have permission to archive or restore defects in this workspace.' });
    answer(404, {});
    expect(await archiveBug('b1')).toEqual({ ok: false, errorMessage: 'This defect is no longer available.' });
    answer(409, { error: { message: 'This project is read-only.' } });
    expect(await archiveBug('b1')).toEqual({ ok: false, errorMessage: 'This project is read-only.' });
  });

  test('a network failure is an outcome, not a throw', async () => {
    globalThis.fetch = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await archiveBug('b1')).toEqual({ ok: false, errorMessage: 'Network error.' });
  });
});
