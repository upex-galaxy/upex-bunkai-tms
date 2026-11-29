import type { TestBulkEditReport, TestBulkTagMode } from '@lib/tests/bulk-edit';
import { TEST_BULK_TAG_MODES } from '@lib/tests/bulk-edit';

// BK-2474 — the browser-side call behind the Tests list confirmation and the
// write, the shape of `lib/atcs/bulk-edit-client.ts`. `rejected` means the API
// answered with its error envelope, so nothing was written. `unknown` means no
// usable answer arrived (a network drop, a gateway page, a 2xx that is not a
// report), so the write may have happened and the UI must not say otherwise.

export const TEST_BULK_SIGN_IN_COPY = 'Your session has expired. Sign in again to continue.';
export const TEST_BULK_FORBIDDEN_COPY = 'You do not have permission to edit Tests in this project.';

export interface TestBulkEditRequest {
  workspaceId: string
  testIds: string[]
  mode: TestBulkTagMode
  tags: string[]
}

export type TestBulkEditCallResult
  = | { ok: true, report: TestBulkEditReport }
    | { ok: false, kind: 'rejected', status: number, message: string }
    | { ok: false, kind: 'unknown' };

interface ApiErrorBody {
  error?: { code?: unknown, message?: unknown }
}

function isReport(value: unknown): value is TestBulkEditReport {
  if (value === null || typeof value !== 'object') { return false; }
  const v = value as Record<string, unknown>;
  return typeof v.requested === 'number'
    && typeof v.changed === 'number'
    && typeof v.unchanged === 'number'
    && typeof v.refused === 'number'
    && (TEST_BULK_TAG_MODES as readonly unknown[]).includes(v.mode)
    && Array.isArray(v.outcomes);
}

function rejectionMessage(status: number, message: unknown): string {
  if (status === 401) { return TEST_BULK_SIGN_IN_COPY; }
  if (status === 403) { return TEST_BULK_FORBIDDEN_COPY; }
  return typeof message === 'string' && message !== '' ? message : 'The server did not say why.';
}

export async function runTestBulkEdit(request: TestBulkEditRequest, options: { dryRun: boolean }): Promise<TestBulkEditCallResult> {
  let response: Response;
  try {
    response = await fetch('/api/v1/tests/bulk-edit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspace_id: request.workspaceId,
        test_ids: request.testIds,
        mode: request.mode,
        tags: request.tags,
        dry_run: options.dryRun,
      }),
    });
  }
  catch {
    return { ok: false, kind: 'unknown' };
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
    if (typeof body?.error?.code !== 'string') { return { ok: false, kind: 'unknown' }; }
    return { ok: false, kind: 'rejected', status: response.status, message: rejectionMessage(response.status, body.error.message) };
  }

  const body = await response.json().catch(() => null);
  if (!isReport(body)) { return { ok: false, kind: 'unknown' }; }
  return { ok: true, report: body };
}
