import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { UTF8_BOM } from '@lib/atcs/csv-export';
import { describe, expect, it } from 'bun:test';
import { ZodError } from 'zod';
import { RUNS_EXPORT_MAX_BYTES, RUNS_EXPORT_TOO_LARGE_MESSAGE, RUNS_EXPORT_TOO_MANY_MESSAGE } from './runs-csv-export';
import {
  buildRunsExport,
  parseRunExportParams,
  RUNS_EXPORT_NOT_PAGED_MESSAGE,
  RUNS_EXPORT_READ_FAILED_MESSAGE,
  runsExportResponse,
} from './runs-export';

const PROJECT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const MODULE_ID = '11111111-2222-4333-8444-555555555555';
const NOW = new Date('2026-12-01T14:03:09.500Z');

interface RpcResult { data: unknown, error: { code?: string, message: string } | null }

function fakeDb(result: RpcResult, calls: { fn: string, args: Record<string, unknown> }[] = []): SupabaseClient<Database> {
  return {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return result;
    },
  } as unknown as SupabaseClient<Database>;
}

function run(id: string) {
  return {
    id,
    test_title: 'Pay with card',
    branch: null,
    module_name: 'Checkout',
    environment_name: 'Staging',
    executor_mode: 'ci',
    status: 'failed',
    started_at: '2026-11-30T10:00:00+00:00',
    finished_at: null,
  };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  }
  catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('expected a rejection');
}

describe('parseRunExportParams', () => {
  it('reads every report filter, repeated status and executor included', () => {
    const params = new URLSearchParams(`date_from=2026-11-01&date_to=2026-11-30&module_id=${MODULE_ID}&status=passed&status=aborted&executor=agent&executor=ci&branch=release/1.2`);
    expect(parseRunExportParams(params)).toEqual({
      date_from: '2026-11-01',
      date_to: '2026-11-30',
      module_id: MODULE_ID,
      status: ['passed', 'aborted'],
      executor: ['agent', 'ci'],
      branch: 'release/1.2',
    });
  });

  it('reads no filter as the whole Project', () => {
    expect(parseRunExportParams(new URLSearchParams())).toEqual({});
  });

  it('refuses limit and cursor, since the export is never a page', () => {
    for (const query of ['limit=50', 'cursor=abc', 'limit=1&cursor=abc']) {
      let caught: unknown;
      try {
        parseRunExportParams(new URLSearchParams(query));
      }
      catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect((caught as ApiError).status).toBe(422);
      expect((caught as ApiError).code).toBe('validation_failed');
      expect((caught as ApiError).message).toBe(RUNS_EXPORT_NOT_PAGED_MESSAGE);
    }
  });

  it('applies the report validation to the filters', () => {
    expect(() => parseRunExportParams(new URLSearchParams('status=running'))).toThrow(ZodError);
    expect(() => parseRunExportParams(new URLSearchParams('date_from=2026-02-30'))).toThrow(ZodError);
    expect(() => parseRunExportParams(new URLSearchParams('date_from=2026-11-02&date_to=2026-11-01'))).toThrow(ZodError);
  });
});

describe('buildRunsExport', () => {
  it('sends the filters and the 5,000 cap to the export function', async () => {
    const calls: { fn: string, args: Record<string, unknown> }[] = [];
    const db = fakeDb({ data: { project_slug: 'checkout', over_limit: false, items: [] }, error: null }, calls);
    await buildRunsExport(db, {
      projectId: PROJECT_ID,
      query: { date_from: '2026-11-01', module_id: MODULE_ID, status: ['passed'], executor: ['human'], branch: 'main' },
      now: NOW,
    });
    expect(calls).toEqual([{
      fn: 'bunkai_export_project_runs',
      args: {
        p_project_id: PROJECT_ID,
        p_date_from: '2026-11-01',
        p_date_to: undefined,
        p_module_id: MODULE_ID,
        p_status: ['passed'],
        p_executor_mode: ['human'],
        p_branch: 'main',
        p_max_rows: 5000,
      },
    }]);
  });

  it('returns the whole CSV, in the function\'s order, with a UTC-stamped name', async () => {
    const db = fakeDb({ data: { project_slug: 'checkout', over_limit: false, items: [run('b'), run('a')] }, error: null });
    const download = await buildRunsExport(db, { projectId: PROJECT_ID, query: {}, now: NOW });
    expect(download.filename).toBe('checkout-runs-20261201-140309.csv');
    expect(download.body.startsWith(UTF8_BOM)).toBe(true);
    const records = download.body.slice(1).split('\r\n');
    expect(records.slice(1, 3).map(r => r.split(',')[0])).toEqual(['b', 'a']);
  });

  it('returns a header-only file when nothing matches', async () => {
    const db = fakeDb({ data: { project_slug: 'checkout', over_limit: false, items: [] }, error: null });
    const download = await buildRunsExport(db, { projectId: PROJECT_ID, query: {}, now: NOW });
    expect(download.body).toBe(`${UTF8_BOM}Run ID,Test,Branch,Module,Environment,Executor,Mode,Outcome,Ran (UTC),Finished (UTC)\r\n`);
  });

  it('refuses more than 5,000 matching Runs with 422 export_too_large', async () => {
    const db = fakeDb({ data: { project_slug: 'checkout', over_limit: true, items: null }, error: null });
    const error = await rejection(buildRunsExport(db, { projectId: PROJECT_ID, query: {}, now: NOW }));
    expect([error.status, error.code, error.message]).toEqual([422, 'export_too_large', RUNS_EXPORT_TOO_MANY_MESSAGE]);
  });

  it('refuses a file over the response budget with 413 instead of a cut file', async () => {
    const big = Array.from({ length: 100 }, (_, i) => ({ ...run(String(i)), test_title: '😀'.repeat(12_000) }));
    const db = fakeDb({ data: { project_slug: 'checkout', over_limit: false, items: big }, error: null });
    const error = await rejection(buildRunsExport(db, { projectId: PROJECT_ID, query: {}, now: NOW }));
    expect([error.status, error.code, error.message]).toEqual([413, 'file_too_large', RUNS_EXPORT_TOO_LARGE_MESSAGE]);
    expect((error.details as { limit_bytes: number }).limit_bytes).toBe(RUNS_EXPORT_MAX_BYTES);
  });

  it('answers one 404 for a missing or invisible Project', async () => {
    const db = fakeDb({ data: null, error: { code: 'P0002', message: 'project_not_found' } });
    const error = await rejection(buildRunsExport(db, { projectId: PROJECT_ID, query: {}, now: NOW }));
    expect([error.status, error.code, error.message]).toEqual([404, 'not_found', 'Project not found.']);
  });

  it('answers 500 without the database message for any other failure', async () => {
    const db = fakeDb({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
    const error = await rejection(buildRunsExport(db, { projectId: PROJECT_ID, query: {}, now: NOW }));
    expect([error.status, error.code, error.message]).toEqual([500, 'internal_error', RUNS_EXPORT_READ_FAILED_MESSAGE]);
  });
});

describe('runsExportResponse', () => {
  it('sends the file as a private, uncached CSV attachment', async () => {
    const response = runsExportResponse({ body: `${UTF8_BOM}x\r\n`, filename: 'checkout-runs-20261201-140309.csv' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="checkout-runs-20261201-140309.csv"');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xEF, 0xBB, 0xBF]);
  });
});
