import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { ApiError } from '@lib/api/error-envelope';
import { readJunitReport } from '@lib/runs/junit-report';
import { describe, expect, it } from 'bun:test';
import {
  buildJunitDownload,
  extractJunitRunId,
  isUuid,
  junitResponse,
  RUN_NOT_CLOSED_MESSAGE,
} from './response';

const RUN_ID = '1a2b3c4d-2222-4333-8444-555555555555';
const ACTOR = '99999999-8888-4777-8666-555555555555';
const PROJECT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

interface Calls { rpc: { fn: string, args: unknown }[], from: string[], eq: [string, unknown][] }

function expandedRun(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    project_id: PROJECT_ID,
    status: 'passed',
    executor_mode: 'human',
    executor_name: 'Sara Iglesias',
    executor_user_id: ACTOR,
    environment_name: 'Staging',
    test_title: 'Pay with card',
    started_at: '2026-11-30T10:00:00+00:00',
    finished_at: '2026-11-30T10:01:30+00:00',
    atcs: [{ position: 1, atc_title: 'Open checkout', steps: [{ position: 1, status: 'passed', note: null, evidence_url: 'https://e.example.com/x.png' }] }],
    ...overrides,
  };
}

function fakeAdmin(opts: {
  rpc: { data: unknown, error: { code?: string, message: string } | null }
  slug?: string | null
  projectError?: boolean
}, calls: Calls = { rpc: [], from: [], eq: [] }): SupabaseClient<Database> {
  const chain = (table: string) => {
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        calls.eq.push([`${table}.${column}`, value]);
        return query;
      },
      maybeSingle: async () => {
        if (table === 'projects') {
          if (opts.projectError) {
            return { data: null, error: { message: 'relation "projects" is broken' } };
          }
          return { data: opts.slug === null ? null : { slug: opts.slug ?? 'checkout' }, error: null };
        }
        return { data: null, error: null };
      },
    };
    return query;
  };
  return {
    rpc: async (fn: string, args: unknown) => {
      calls.rpc.push({ fn, args });
      return opts.rpc;
    },
    from: (table: string) => {
      calls.from.push(table);
      return chain(table);
    },
  } as unknown as SupabaseClient<Database>;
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

describe('extractJunitRunId / isUuid', () => {
  it('takes the segment before `junit`', () => {
    expect(extractJunitRunId(`/api/v1/runs/${RUN_ID}/junit`)).toBe(RUN_ID);
  });

  it('accepts a UUID and rejects anything else', () => {
    expect(isUuid(RUN_ID)).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid(extractJunitRunId('/junit'))).toBe(false);
  });
});

describe('buildJunitDownload', () => {
  it('reads the Run through the same RPC as GET /api/v1/runs/{id}, with the caller as actor', async () => {
    const calls: Calls = { rpc: [], from: [], eq: [] };
    await buildJunitDownload(fakeAdmin({ rpc: { data: expandedRun(), error: null } }, calls), { actorUserId: ACTOR, runId: RUN_ID });
    expect(calls.rpc).toEqual([{ fn: 'bunkai_get_run_expanded', args: { p_actor_user_id: ACTOR, p_run_id: RUN_ID } }]);
  });

  it.each(['passed', 'failed', 'aborted'])('answers the file for a %s Run, named with the slug read by project id', async (status) => {
    const calls: Calls = { rpc: [], from: [], eq: [] };
    const download = await buildJunitDownload(
      fakeAdmin({ rpc: { data: expandedRun({ status }), error: null }, slug: 'payments' }, calls),
      { actorUserId: ACTOR, runId: RUN_ID },
    );
    expect(download.filename).toBe('payments-run-1a2b3c4d-junit.xml');
    expect(calls.eq).toContainEqual(['projects.id', PROJECT_ID]);
    expect(readJunitReport(download.xml).entries).toHaveLength(1);
    expect(download.xml).not.toContain('Sara Iglesias');
    expect(download.xml).not.toContain(ACTOR);
    expect(download.xml).not.toContain('e.example.com');
  });

  it('refuses a Running Run with 409 run_not_closed and the running message', async () => {
    const error = await rejection(buildJunitDownload(
      fakeAdmin({ rpc: { data: expandedRun({ status: 'running' }), error: null } }),
      { actorUserId: ACTOR, runId: RUN_ID },
    ));
    expect(error.status).toBe(409);
    expect(error.code).toBe('conflict');
    expect(error.message).toBe(RUN_NOT_CLOSED_MESSAGE);
    expect(error.details).toEqual({ reason: 'run_not_closed' });
  });

  it('answers the same 404 as GET /api/v1/runs/{id} for a missing, foreign or invisible Run', async () => {
    const error = await rejection(buildJunitDownload(
      fakeAdmin({ rpc: { data: null, error: { code: 'P0002', message: 'run_not_found' } } }),
      { actorUserId: ACTOR, runId: RUN_ID },
    ));
    expect(error.status).toBe(404);
    expect(error.code).toBe('not_found');
    expect(error.message).toBe('Run not found.');
  });

  it('answers a legal Run over 4,500,000 bytes whole instead of refusing it', async () => {
    const note = '"'.repeat(2000);
    const atcs = Array.from({ length: 500 }, (_v, i) => ({
      position: i + 1,
      atc_title: '"'.repeat(200),
      steps: [{ position: 1, status: 'failed', note }],
    }));
    const download = await buildJunitDownload(
      fakeAdmin({ rpc: { data: expandedRun({ status: 'failed', atcs }), error: null } }),
      { actorUserId: ACTOR, runId: RUN_ID },
    );
    expect(new TextEncoder().encode(download.xml).byteLength).toBeGreaterThan(4_500_000);
    expect(readJunitReport(download.xml).entries).toHaveLength(500);
  });

  it('fails with fixed text when the Project cannot be read', async () => {
    const error = await rejection(buildJunitDownload(
      fakeAdmin({ rpc: { data: expandedRun(), error: null }, projectError: true }),
      { actorUserId: ACTOR, runId: RUN_ID },
    ));
    expect(error.status).toBe(500);
    expect(error.message).not.toContain('relation');
  });
});

describe('import warning', () => {
  it('buildJunitDownload warns when the Run has more testcases than an upload accepts', async () => {
    const atcs = Array.from({ length: 1001 }, (_, i) => ({ position: i + 1, atc_title: `Case ${i + 1}`, steps: [{ position: 1, status: 'passed', note: null }] }));
    const download = await buildJunitDownload(fakeAdmin({ rpc: { data: expandedRun({ atcs }), error: null } }), { actorUserId: ACTOR, runId: RUN_ID });
    expect(download.importWarning).toBe('This report cannot be uploaded back to Bunkai: it has 1001 testcases and an upload accepts at most 1000.');
    const response = junitResponse(download);
    expect(response.headers.get('x-bunkai-import-warning')).toBe(download.importWarning ?? '');
    expect((await response.text()).match(/<testcase /g)).toHaveLength(1001);
  });

  it('a Run inside the caps carries no warning and no header', async () => {
    const download = await buildJunitDownload(fakeAdmin({ rpc: { data: expandedRun(), error: null } }), { actorUserId: ACTOR, runId: RUN_ID });
    expect(download.importWarning).toBeNull();
    expect(junitResponse(download).headers.has('x-bunkai-import-warning')).toBe(false);
  });
});

describe('junitResponse', () => {
  it('answers application/xml as a private, uncached attachment', async () => {
    const response = junitResponse({ xml: '<testsuites/>', filename: 'checkout-run-1a2b3c4d-junit.xml' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="checkout-run-1a2b3c4d-junit.xml"');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).toBe('<testsuites/>');
  });

  it('streams a file over the buffered response limit in several chunks that rejoin to the same XML', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${'試'.repeat(1_600_000)}"/>\n`;
    const response = junitResponse({ xml, filename: 'checkout-run-1a2b3c4d-junit.xml' });
    expect(response.body).toBeInstanceOf(ReadableStream);
    expect(response.headers.get('content-length')).toBeNull();
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const chunks: Uint8Array[] = [];
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      chunks.push(read.value);
    }
    expect(chunks.length).toBeGreaterThan(1);
    expect(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))).toBe(xml);
  });
});

describe('route.ts wiring (static: this is about what the route imports and calls)', () => {
  const source = readFileSync(new URL('./route.ts', import.meta.url), 'utf8');

  it('requires a signed-in caller with the atc:read capability', () => {
    expect(source).toContain('auth: \'required\', requires: [\'atc:read\']');
  });

  it('rejects a malformed id with 400 before any read', () => {
    expect(source.indexOf('bad_request')).toBeLessThan(source.indexOf('buildJunitDownload('));
  });

  it('passes the signed-in principal as the actor of the Run read', () => {
    expect(source).toContain('actorUserId: principal.userId');
  });
});
