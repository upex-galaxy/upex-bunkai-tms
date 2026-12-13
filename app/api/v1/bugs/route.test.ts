import type { Principal } from '@lib/api/principal';
import type { Mock } from 'bun:test';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { NextRequest } from 'next/server';

// The route imports `@lib/supabase/admin`, which pulls in `server-only`; shim
// it so the module graph loads under Bun, then import the testable exports.
// Same convention as app/api/v1/runs/route.test.ts / lib/jira/import-runner.test.ts.
void mock.module('server-only', () => ({}));
const principalModule = await import('@lib/api/principal');
const idempotencyModule = await import('@lib/api/idempotency');
const idempotentCreateModule = await import('@lib/api/idempotent-create');
const { assertRunLinkedStepIsFailed, locateRunStepBugContext, POST } = await import('./route');
const { BugCreateBodySchema } = await import('@lib/bugs/validation');
const { mapBugRpcError } = await import('@lib/bugs/errors');
const { ApiError } = await import('@lib/api/error-envelope');

// BK-40 — POST /api/v1/bugs. No dedicated NextRequest/ctx test harness exists
// in this repo (see app/api/v1/runs/route.test.ts's own note), so — same
// isolation style — this exercises the route's own extracted pieces directly:
//
//   * `locateRunStepBugContext` — the pure, DB-free run-step-context
//     derivation the route calls for the run-linked path (ATP-P1/P2's
//     "context comes from the run itself" + ATP-N1's "step must be failed").
//   * `BugCreateBodySchema` — the EXACT schema the route parses the body with
//     (ATP-P3, ATP-N2, ATP-N4, ATP-B1).
//   * `mapBugRpcError` — the EXACT error mapper the route calls on an RPC
//     error (ATP-N3's cross-project-module rejection surfaces as 422 here).
//
// Together these prove the wiring end-to-end without needing a live NextRequest.

// Zod v4's `.uuid()` (used by BugCreateBodySchema below) enforces RFC 4122
// version/variant nibbles, so these are valid-shaped (version 4, variant 8)
// rather than arbitrary repeated hex — `locateRunStepBugContext` itself does
// not care (it does no format validation), but the shared constants must
// satisfy the stricter of its two use sites.
const RUN_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const MODULE_ID = '33333333-3333-4333-8333-333333333333';
const ATC_ID = '44444444-4444-4444-8444-444444444444';
const STEP_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_STEP_ID = '66666666-6666-4666-8666-666666666666';

function fakeRun(overrides: Partial<{ moduleId: string | null, stepStatus: string }> = {}) {
  return {
    id: RUN_ID,
    project_id: PROJECT_ID,
    module_id: overrides.moduleId === undefined ? MODULE_ID : overrides.moduleId,
    atcs: [
      {
        atc_id: ATC_ID,
        steps: [
          { id: STEP_ID, status: overrides.stepStatus ?? 'failed' },
          { id: OTHER_STEP_ID, status: 'pending' },
        ],
      },
    ],
  };
}

describe('locateRunStepBugContext (ATP-P1/P2 — run context derivation)', () => {
  it('finds the matching step and derives project/module/run/atc ids from the run itself', () => {
    const context = locateRunStepBugContext(fakeRun(), STEP_ID);
    expect(context).toEqual({
      runId: RUN_ID,
      projectId: PROJECT_ID,
      moduleId: MODULE_ID,
      atcId: ATC_ID,
      stepStatus: 'failed',
    });
  });

  it('reports the step\'s actual status so the caller can enforce the failed-only rule (ATP-N1)', () => {
    const context = locateRunStepBugContext(fakeRun({ stepStatus: 'pending' }), STEP_ID);
    expect(context?.stepStatus).toBe('pending');
  });

  it('returns null when the step id does not belong to this run', () => {
    const context = locateRunStepBugContext(fakeRun(), '99999999-9999-9999-9999-999999999999');
    expect(context).toBeNull();
  });

  it('surfaces a null module_id (the run\'s own module snapshot can be null — 0040\'s Risk R-3)', () => {
    const context = locateRunStepBugContext(fakeRun({ moduleId: null }), STEP_ID);
    expect(context?.moduleId).toBeNull();
  });
});

describe('assertRunLinkedStepIsFailed — the ATP-N1 enforcement decision itself', () => {
  // Final-assembly review finding, 2026-08-01: the tests above only prove
  // locateRunStepBugContext faithfully REPORTS a step's status — none of them
  // ever invoked the conditional that turns a non-'failed' status into a 422.
  // These exercise the actual guard the route calls.
  it('ATP-N1: throws a 422 validation error for any non-failed step status', () => {
    for (const status of ['pending', 'passed', 'blocked', 'skipped']) {
      let captured: unknown;
      try {
        assertRunLinkedStepIsFailed(status);
      }
      catch (err) {
        captured = err;
      }
      expect(captured).toBeInstanceOf(ApiError);
      expect((captured as InstanceType<typeof ApiError>).status).toBe(422);
    }
  });

  it('ATP-P1/P2: does not throw for a failed step', () => {
    expect(() => assertRunLinkedStepIsFailed('failed')).not.toThrow();
  });
});

describe('BugCreateBodySchema — the exact schema the route parses (ATP-P3/N2/N4/B1)', () => {
  it('ATP-P3: accepts a valid standalone body', () => {
    const result = BugCreateBodySchema.safeParse({
      project_id: PROJECT_ID,
      module_id: MODULE_ID,
      title: 'Standalone bug filed directly',
      severity: 'P2',
    });
    expect(result.success).toBe(true);
  });

  it('ATP-N2: rejects a too-short title', () => {
    const result = BugCreateBodySchema.safeParse({
      project_id: PROJECT_ID,
      module_id: MODULE_ID,
      title: 'abcd',
      severity: 'P2',
    });
    expect(result.success).toBe(false);
  });

  it('ATP-N4: rejects an invalid severity', () => {
    const result = BugCreateBodySchema.safeParse({
      project_id: PROJECT_ID,
      module_id: MODULE_ID,
      title: 'A perfectly reasonable title',
      severity: 'CRITICAL',
    });
    expect(result.success).toBe(false);
  });

  it('ATP-B1: rejects an 11th evidence link', () => {
    const result = BugCreateBodySchema.safeParse({
      project_id: PROJECT_ID,
      module_id: MODULE_ID,
      title: 'A perfectly reasonable title',
      severity: 'P2',
      evidence_urls: Array.from({ length: 11 }, (_, i) => `https://example.com/${i}.png`),
    });
    expect(result.success).toBe(false);
  });

  it('ATP-I1: the accepted shape has no Jira sync field anywhere', () => {
    const result = BugCreateBodySchema.safeParse({
      project_id: PROJECT_ID,
      module_id: MODULE_ID,
      title: 'A perfectly reasonable title',
      severity: 'P2',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(Object.keys(result.data)).not.toContain('jira_issue_key');
    }
  });
});

describe('mapBugRpcError — the exact mapper the route calls (ATP-N3)', () => {
  it('ATP-N3: bugs_module_outside_project (45300) maps to a 422 validation error, not a silent success', () => {
    let captured: unknown;
    try {
      mapBugRpcError({ code: '45300', message: 'bugs_module_outside_project' });
    }
    catch (err) {
      captured = err;
    }
    expect(captured).toBeInstanceOf(ApiError);
    expect((captured as InstanceType<typeof ApiError>).status).toBe(422);
  });
});

describe('POST /api/v1/bugs workspace-scoped token guard order', () => {
  const WORKSPACE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const WORKSPACE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  let spies: Mock<(...args: never[]) => unknown>[] = [];

  afterEach(() => {
    for (const spy of spies) {
      spy.mockRestore();
    }
    spies = [];
  });

  function fakePrincipalDb(row: unknown) {
    const reads: string[] = [];
    const client = {
      from: (table: string) => ({
        select: (columns: string) => ({
          eq: (column: string, value: string) => {
            reads.push(`${table}.${columns} ${column}=${value}`);
            return { maybeSingle: async () => ({ data: row, error: null }) };
          },
        }),
      }),
    } as unknown as Principal['db'];
    return { reads, client };
  }

  function installSpies(row: unknown) {
    const db = fakePrincipalDb(row);
    const principal: Principal = {
      userId: USER_ID,
      workspaceId: WORKSPACE_A,
      capabilities: ['atc:write'],
      via: 'bearer',
      tokenId: 'tok_test',
      db: db.client,
    };
    const beginSpy = spyOn(idempotencyModule, 'beginIdempotentRequest');
    const runSpy = spyOn(idempotentCreateModule, 'runIdempotentCreate');
    spies.push(
      spyOn(principalModule, 'resolveIdentity').mockImplementation(async () => principal) as never,
      beginSpy as never,
      runSpy as never,
    );
    return { db, beginSpy, runSpy };
  }

  it('rejects a cross-workspace standalone bug with 403 token_workspace_mismatch before idempotency runs', async () => {
    const { db, beginSpy, runSpy } = installSpies({ workspace_id: WORKSPACE_B });
    const request = new NextRequest('https://app.test/api/v1/bugs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer bk_pat_test',
        'idempotency-key': 'bug-standalone-key-000001',
      },
      body: JSON.stringify({
        project_id: PROJECT_ID,
        module_id: MODULE_ID,
        title: 'Standalone bug across workspace boundary',
        severity: 'P2',
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string, details?: { reason?: string } } };
    expect(body.error.code).toBe('forbidden');
    expect(body.error.details).toEqual({ reason: 'token_workspace_mismatch' });
    expect(db.reads).toEqual([`projects.workspace_id id=${PROJECT_ID}`]);
    expect(runSpy).not.toHaveBeenCalled();
    expect(beginSpy).not.toHaveBeenCalled();
  });

  it('rejects a cross-workspace run-linked bug with 403 token_workspace_mismatch before idempotency runs', async () => {
    const { db, beginSpy, runSpy } = installSpies({ run_atcs: { runs: { workspace_id: WORKSPACE_B } } });
    const request = new NextRequest('https://app.test/api/v1/bugs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer bk_pat_test',
        'idempotency-key': 'bug-run-linked-key-000001',
      },
      body: JSON.stringify({
        run_step_id: STEP_ID,
        title: 'Run-linked bug across workspace boundary',
        severity: 'P1',
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string, details?: { reason?: string } } };
    expect(body.error.code).toBe('forbidden');
    expect(body.error.details).toEqual({ reason: 'token_workspace_mismatch' });
    expect(db.reads).toEqual([`run_steps.run_atcs!inner(runs!inner(workspace_id)) id=${STEP_ID}`]);
    expect(runSpy).not.toHaveBeenCalled();
    expect(beginSpy).not.toHaveBeenCalled();
  });

  it('preserves 404 when a run-linked step is hidden by RLS before idempotency runs', async () => {
    const { beginSpy, runSpy } = installSpies(null);
    const request = new NextRequest('https://app.test/api/v1/bugs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer bk_pat_test',
        'idempotency-key': 'bug-hidden-step-key-000001',
      },
      body: JSON.stringify({
        run_step_id: STEP_ID,
        title: 'Run-linked bug on hidden step',
        severity: 'P2',
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: { code: string, details?: { reason?: string } } };
    expect(body.error.code).toBe('not_found');
    expect(body.error.details).toEqual({ reason: 'not_found' });
    expect(runSpy).not.toHaveBeenCalled();
    expect(beginSpy).not.toHaveBeenCalled();
  });
});
