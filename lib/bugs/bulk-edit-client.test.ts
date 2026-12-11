import type { BugBulkEditReport } from '@lib/bugs/bulk-edit';
import type { BugBulkEditRequest } from '@lib/bugs/bulk-edit-client';
import { BUG_BULK_EDIT_TIMEOUT_MS, runBugBulkEdit } from '@lib/bugs/bulk-edit-client';
import { afterEach, describe, expect, test } from 'bun:test';

// BK-2098 — the request shape and the two kinds of failure (AC23). fetch is a double.

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

interface Sent { url: string, body: Record<string, unknown> }
const sent: Sent[] = [];

function stub(handler: () => Response | Promise<Response>): void {
  sent.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return handler();
  }) as typeof fetch;
}

const REQUEST: BugBulkEditRequest = {
  projectId: 'p1',
  items: [{ id: 'b1', version: 3 }, { id: 'b2', version: null }],
  change: { field: 'severity', severity: 'P2' },
};

const REPORT: BugBulkEditReport = { dry_run: true, field: 'severity', requested: 2, changed: 2, unchanged: 0, refused: 0, outcomes: [] };

describe('runBugBulkEdit', () => {
  test('posts the project, field, wire change, versions and the dry-run flag', async () => {
    stub(() => Response.json(REPORT));
    const result = await runBugBulkEdit(REQUEST, { dryRun: true });
    expect(sent[0].url).toBe('/api/v1/bugs/bulk-edit');
    expect(sent[0].body).toEqual({
      project_id: 'p1',
      field: 'severity',
      change: { severity: 'P2' },
      items: [{ id: 'b1', version: 3 }, { id: 'b2', version: null }],
      dry_run: true,
    });
    expect(result).toEqual({ ok: true, report: REPORT });
  });

  test('an error envelope is rejected with the server message', async () => {
    stub(() => Response.json({ error: { code: 'project_read_only', message: 'This project is read-only.' } }, { status: 422 }));
    expect(await runBugBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'rejected', status: 422, message: 'This project is read-only.' });
  });

  test('a 5xx envelope is a rejection on the preview and unknown on the write, which may have committed', async () => {
    stub(() => Response.json({ error: { code: 'internal_error', message: 'Failed to apply the change.' } }, { status: 500 }));
    expect(await runBugBulkEdit(REQUEST, { dryRun: true })).toEqual({ ok: false, kind: 'rejected', status: 500, message: 'Failed to apply the change.' });
    expect(await runBugBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
    stub(() => new Response('<html>Gateway Timeout</html>', { status: 504 }));
    expect(await runBugBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
  });

  test('a network failure or an unreadable 2xx is unknown, never success', async () => {
    stub(() => { throw new TypeError('network'); });
    expect(await runBugBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
    stub(() => new Response('not json', { status: 200 }));
    expect(await runBugBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
    stub(() => Response.json({ field: 'tags', requested: 1, changed: 1, unchanged: 0, refused: 0, outcomes: [] }));
    expect(await runBugBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
  });

  test('a request that never answers is aborted and reported as unknown, for the write and for the preview', async () => {
    let signal: AbortSignal | null = null;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      signal = init?.signal ?? null;
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as typeof fetch;
    for (const dryRun of [false, true]) {
      signal = null;
      expect(await runBugBulkEdit(REQUEST, { dryRun, timeoutMs: 20 })).toEqual({ ok: false, kind: 'unknown' });
      expect((signal as AbortSignal | null)?.aborted).toBe(true);
    }
  });

  test('a body that stalls after the headers is also unknown once the timeout fires', async () => {
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const stalled = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
        },
      });
      return Promise.resolve(new Response(stalled, { status: 200, headers: { 'content-type': 'application/json' } }));
    }) as typeof fetch;
    expect(await runBugBulkEdit(REQUEST, { dryRun: false, timeoutMs: 20 })).toEqual({ ok: false, kind: 'unknown' });
  });

  test('an answer inside the timeout is returned and the timer does not abort it afterwards', async () => {
    let signal: AbortSignal | null = null;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? null;
      return Response.json(REPORT);
    }) as typeof fetch;
    expect(await runBugBulkEdit(REQUEST, { dryRun: true, timeoutMs: 20 })).toEqual({ ok: true, report: REPORT });
    await new Promise(resolve => setTimeout(resolve, 40));
    expect((signal as AbortSignal | null)?.aborted).toBe(false);
  });

  test('the default timeout sits between a slow 200-item write and a dialog that feels stuck', () => {
    expect(BUG_BULK_EDIT_TIMEOUT_MS).toBe(45_000);
  });
});
