import type { Principal } from '@lib/api/principal';
import type { Mock } from 'bun:test';
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));

const principalModule = await import('@lib/api/principal');
const bugEvidenceRoute = await import('../../app/api/v1/projects/[id]/bug-evidence/route');
const bugEvidenceDeleteRoute = await import('../../app/api/v1/projects/[id]/bug-evidence/[attachmentId]/route');
const projectsRoute = await import('../../app/api/v1/workspaces/[id]/projects/route');
const modulesCreateRoute = await import('../../app/api/v1/projects/[id]/modules/route');
const moduleItemRoute = await import('../../app/api/v1/modules/[id]/route');
const runAbortRoute = await import('../../app/api/v1/runs/[id]/abort/route');
const chatMessagesRoute = await import('../../app/api/v1/workspaces/[id]/chat/messages/route');
const chatEntitiesRoute = await import('../../app/api/v1/workspaces/[id]/chat/entities/resolve/route');
const notificationsReadAllRoute = await import('../../app/api/v1/workspaces/[id]/notifications/read-all/route');

const WORKSPACE_A = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_B = '22222222-2222-4222-8222-222222222222';
const RESOURCE_ID = '33333333-3333-4333-8333-333333333333';
const ATTACHMENT_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';

interface ErrorEnvelope {
  error: {
    code: string
    message: string
    details?: { reason?: string }
  }
}

function dbReturning(row: unknown) {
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
    rpc: async () => {
      throw new Error('unexpected rpc call');
    },
  } as unknown as Principal['db'];
  return { reads, client };
}

function scopedBearer(scopes: string[], workspaceId: string, db: Principal['db']): Principal {
  return {
    userId: USER_ID,
    workspaceId,
    capabilities: scopes,
    via: 'bearer',
    tokenId: 'tok_test',
    db,
  };
}

let spies: Mock<(...args: never[]) => unknown>[] = [];

function asPrincipal(principal: Principal): void {
  spies.push(spyOn(principalModule, 'resolveIdentity').mockImplementation(async () => principal) as never);
}

beforeEach(() => {
  spies = [];
});

afterEach(() => {
  for (const spy of spies) {
    spy.mockRestore();
  }
  spies = [];
});

async function assertMismatch403(response: Response): Promise<void> {
  expect(response.status).toBe(403);
  const body = (await response.json()) as ErrorEnvelope;
  expect(body.error.code).toBe('forbidden');
  expect(body.error.details).toEqual({ reason: 'token_workspace_mismatch' });
}

describe('route-level workspace-scoped token binding', () => {
  describe('Bugs and Evidence routes', () => {
    test('POST /api/v1/projects/{id}/bug-evidence rejects cross-workspace scoped token with 403', async () => {
      const db = dbReturning({ workspace_id: WORKSPACE_B });
      asPrincipal(scopedBearer(['atc:write'], WORKSPACE_A, db.client));
      const req = new NextRequest(`https://app.test/api/v1/projects/${RESOURCE_ID}/bug-evidence`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': 'Bearer bk_pat_test' },
        body: JSON.stringify({ filename: 'a.png', content_type: 'image/png', size_bytes: 100 }),
      });
      await assertMismatch403(await bugEvidenceRoute.POST(req));
      expect(db.reads).toEqual([`projects.workspace_id id=${RESOURCE_ID}`]);
    });

    test('POST /api/v1/projects/{id}/bug-evidence preserves 404 when project is hidden by RLS', async () => {
      const db = dbReturning(null);
      asPrincipal(scopedBearer(['atc:write'], WORKSPACE_A, db.client));
      const req = new NextRequest(`https://app.test/api/v1/projects/${RESOURCE_ID}/bug-evidence`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': 'Bearer bk_pat_test' },
        body: JSON.stringify({ filename: 'a.png', content_type: 'image/png', size_bytes: 100 }),
      });
      const res = await bugEvidenceRoute.POST(req);
      expect(res.status).toBe(404);
    });

    test('DELETE /api/v1/projects/{id}/bug-evidence/{attachmentId} rejects cross-workspace scoped token with 403', async () => {
      const db = dbReturning({ workspace_id: WORKSPACE_B });
      asPrincipal(scopedBearer(['atc:write'], WORKSPACE_A, db.client));
      const req = new NextRequest(
        `https://app.test/api/v1/projects/${RESOURCE_ID}/bug-evidence/${ATTACHMENT_ID}`,
        { method: 'DELETE', headers: { authorization: 'Bearer bk_pat_test' } },
      );
      await assertMismatch403(await bugEvidenceDeleteRoute.DELETE(req));
    });
  });

  describe('Projects and Modules routes', () => {
    test('POST /api/v1/workspaces/{id}/projects rejects cross-workspace scoped token without reading DB', async () => {
      const db = dbReturning(null);
      asPrincipal(scopedBearer(['atc:write'], WORKSPACE_A, db.client));
      const req = new NextRequest(`https://app.test/api/v1/workspaces/${WORKSPACE_B}/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': 'Bearer bk_pat_test' },
        body: JSON.stringify({ name: 'Cross Workspace Project' }),
      });
      await assertMismatch403(await projectsRoute.POST(req));
      expect(db.reads).toEqual([]);
    });

    test('POST /api/v1/projects/{id}/modules rejects cross-workspace scoped token with 403', async () => {
      const db = dbReturning({ workspace_id: WORKSPACE_B });
      asPrincipal(scopedBearer(['atc:write'], WORKSPACE_A, db.client));
      const req = new NextRequest(`https://app.test/api/v1/projects/${RESOURCE_ID}/modules`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': 'Bearer bk_pat_test' },
        body: JSON.stringify({ name: 'Auth' }),
      });
      await assertMismatch403(await modulesCreateRoute.POST(req));
    });

    test('DELETE /api/v1/modules/{id} rejects cross-workspace scoped token with 403 and preserves 404 when hidden', async () => {
      const foreignDb = dbReturning({ projects: { workspace_id: WORKSPACE_B } });
      asPrincipal(scopedBearer(['atc:write'], WORKSPACE_A, foreignDb.client));
      const req1 = new NextRequest(`https://app.test/api/v1/modules/${RESOURCE_ID}`, {
        method: 'DELETE',
        headers: { authorization: 'Bearer bk_pat_test' },
      });
      await assertMismatch403(await moduleItemRoute.DELETE(req1));

      for (const spy of spies) {
        spy.mockRestore();
      }
      spies = [];

      const hiddenDb = dbReturning(null);
      asPrincipal(scopedBearer(['atc:write'], WORKSPACE_A, hiddenDb.client));
      const req2 = new NextRequest(`https://app.test/api/v1/modules/${RESOURCE_ID}`, {
        method: 'DELETE',
        headers: { authorization: 'Bearer bk_pat_test' },
      });
      const res2 = await moduleItemRoute.DELETE(req2);
      expect(res2.status).toBe(404);
    });
  });

  describe('Runs, Chat, and Workspace Notifications routes', () => {
    test('POST /api/v1/runs/{id}/abort rejects cross-workspace scoped token with 403', async () => {
      const db = dbReturning({ workspace_id: WORKSPACE_B });
      asPrincipal(scopedBearer(['run:execute'], WORKSPACE_A, db.client));
      const req = new NextRequest(`https://app.test/api/v1/runs/${RESOURCE_ID}/abort`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': 'Bearer bk_pat_test' },
        body: JSON.stringify({ reason: 'stop' }),
      });
      await assertMismatch403(await runAbortRoute.POST(req));
      expect(db.reads).toEqual([`runs.workspace_id id=${RESOURCE_ID}`]);
    });

    test('POST /api/v1/workspaces/{id}/chat/messages rejects cross-workspace scoped token without reading DB', async () => {
      const db = dbReturning(null);
      asPrincipal(scopedBearer([], WORKSPACE_A, db.client));
      const req = new NextRequest(`https://app.test/api/v1/workspaces/${WORKSPACE_B}/chat/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': 'Bearer bk_pat_test' },
        body: JSON.stringify({ body: 'hello' }),
      });
      await assertMismatch403(await chatMessagesRoute.POST(req));
      expect(db.reads).toEqual([]);
    });

    test('POST /api/v1/workspaces/{id}/chat/entities/resolve rejects cross-workspace scoped token without reading DB', async () => {
      const db = dbReturning(null);
      asPrincipal(scopedBearer([], WORKSPACE_A, db.client));
      const req = new NextRequest(`https://app.test/api/v1/workspaces/${WORKSPACE_B}/chat/entities/resolve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': 'Bearer bk_pat_test' },
        body: JSON.stringify({ refs: [{ kind: 'atc', id: RESOURCE_ID }] }),
      });
      await assertMismatch403(await chatEntitiesRoute.POST(req));
      expect(db.reads).toEqual([]);
    });

    test('POST /api/v1/workspaces/{id}/notifications/read-all rejects cross-workspace scoped token without reading DB', async () => {
      const db = dbReturning(null);
      asPrincipal(scopedBearer([], WORKSPACE_A, db.client));
      const req = new NextRequest(`https://app.test/api/v1/workspaces/${WORKSPACE_B}/notifications/read-all`, {
        method: 'POST',
        headers: { authorization: 'Bearer bk_pat_test' },
      });
      await assertMismatch403(await notificationsReadAllRoute.POST(req));
      expect(db.reads).toEqual([]);
    });
  });
});
