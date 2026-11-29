import type { TestBulkEditReport } from '@lib/tests/bulk-edit';
import type { TestBulkEditRequest } from '@lib/tests/bulk-edit-client';
import { runTestBulkEdit, TEST_BULK_FORBIDDEN_COPY, TEST_BULK_SIGN_IN_COPY } from '@lib/tests/bulk-edit-client';
import { afterEach, describe, expect, test } from 'bun:test';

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

function envelope(code: string, message: string, status: number): Response {
  return Response.json({ error: { code, message } }, { status });
}

const REQUEST: TestBulkEditRequest = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  testIds: ['t1', 't2'],
  mode: 'add',
  tags: ['smoke', 'Login'],
};

const REPORT: TestBulkEditReport = { dry_run: true, mode: 'add', requested: 2, changed: 1, unchanged: 1, refused: 0, outcomes: [] };

describe('runTestBulkEdit', () => {
  test('always sends the Project workspace, the ids, the mode, the tags and the dry-run flag (S25, DEV-1)', async () => {
    stub(() => Response.json(REPORT));
    const result = await runTestBulkEdit(REQUEST, { dryRun: true });
    expect(sent[0]?.url).toBe('/api/v1/tests/bulk-edit');
    expect(sent[0]?.body).toEqual({
      workspace_id: REQUEST.workspaceId,
      test_ids: ['t1', 't2'],
      mode: 'add',
      tags: ['smoke', 'Login'],
      dry_run: true,
    });
    expect(result).toEqual({ ok: true, report: REPORT });

    await runTestBulkEdit(REQUEST, { dryRun: false });
    expect(sent[1]?.body.dry_run).toBe(false);
    expect(sent[1]?.body.workspace_id).toBe(REQUEST.workspaceId);
  });

  test('a 403 is a rejection that names the missing permission (S22, E26)', async () => {
    stub(() => envelope('insufficient_role', 'Requires a writer role.', 403));
    expect(await runTestBulkEdit(REQUEST, { dryRun: true })).toEqual({ ok: false, kind: 'rejected', status: 403, message: TEST_BULK_FORBIDDEN_COPY });
  });

  test('a 401 asks to sign in again and claims no write (E25)', async () => {
    stub(() => envelope('unauthorized', 'Authentication required.', 401));
    expect(await runTestBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'rejected', status: 401, message: TEST_BULK_SIGN_IN_COPY });
  });

  test('any other error envelope carries the server message (E24)', async () => {
    stub(() => envelope('validation_failed', 'At most 200 distinct Tests per request.', 422));
    expect(await runTestBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'rejected', status: 422, message: 'At most 200 distinct Tests per request.' });
  });

  test('a 5xx envelope is a rejection on the preview and unknown on the write, which may have committed', async () => {
    stub(() => envelope('internal_error', 'Failed to apply the change.', 500));
    expect(await runTestBulkEdit(REQUEST, { dryRun: true })).toEqual({ ok: false, kind: 'rejected', status: 500, message: 'Failed to apply the change.' });
    expect(await runTestBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
  });

  test('an error answer without the envelope is unknown, never nothing written (DEV-6)', async () => {
    stub(() => new Response('<html>Gateway Timeout</html>', { status: 504 }));
    expect(await runTestBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
  });

  test('a network failure or an unreadable 2xx is unknown (S23, S24)', async () => {
    stub(() => { throw new TypeError('network down'); });
    expect(await runTestBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
    stub(() => Response.json({ hello: 'world' }));
    expect(await runTestBulkEdit(REQUEST, { dryRun: false })).toEqual({ ok: false, kind: 'unknown' });
  });
});
