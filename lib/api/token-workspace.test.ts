import { ApiError } from '@lib/api/error-envelope';
import { describe, expect, test } from 'bun:test';
import { assertResourceTokenWorkspace, assertTokenWorkspaceMatch } from './token-workspace';

const RESOURCE_ID = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_A = '33333333-3333-4333-8333-333333333333';
const WORKSPACE_B = '44444444-4444-4444-8444-444444444444';

function fakeDb(result: { data: unknown, error: { message: string } | null }) {
  const reads: string[] = [];
  return {
    reads,
    client: {
      from: (table: string) => ({
        select: (columns: string) => ({
          eq: (column: string, value: string) => {
            reads.push(`${table}.${columns} ${column}=${value}`);
            return { maybeSingle: async () => result };
          },
        }),
      }),
    },
  };
}

function principal(via: 'cookie' | 'bearer', workspaceId: string | null, fake: ReturnType<typeof fakeDb>) {
  return { via, workspaceId, db: fake.client } as never;
}

async function failure(run: () => Promise<unknown>): Promise<ApiError> {
  try {
    await run();
  }
  catch (error) {
    if (error instanceof ApiError) { return error; }
    throw error;
  }
  throw new Error('expected an ApiError');
}

describe('assertTokenWorkspaceMatch', () => {
  test('allows cookie sessions and unscoped bearer tokens', () => {
    expect(() => assertTokenWorkspaceMatch({ via: 'cookie', workspaceId: null }, WORKSPACE_B)).not.toThrow();
    expect(() => assertTokenWorkspaceMatch({ via: 'cookie', workspaceId: WORKSPACE_A }, WORKSPACE_B)).not.toThrow();
    expect(() => assertTokenWorkspaceMatch({ via: 'bearer', workspaceId: null }, WORKSPACE_B)).not.toThrow();
  });

  test('allows a bearer token scoped to the same workspace regardless of case', () => {
    expect(() => assertTokenWorkspaceMatch({ via: 'bearer', workspaceId: WORKSPACE_A }, WORKSPACE_A)).not.toThrow();
    expect(() => assertTokenWorkspaceMatch({ via: 'bearer', workspaceId: WORKSPACE_A.toUpperCase() }, WORKSPACE_A)).not.toThrow();
  });

  test('rejects a bearer token scoped to a different workspace with 403 token_workspace_mismatch', () => {
    let caught: unknown;
    try {
      assertTokenWorkspaceMatch({ via: 'bearer', workspaceId: WORKSPACE_A }, WORKSPACE_B);
    }
    catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const apiError = caught as ApiError;
    expect([apiError.status, apiError.code, apiError.details]).toEqual([
      403,
      'forbidden',
      { reason: 'token_workspace_mismatch' },
    ]);
  });
});

describe('assertResourceTokenWorkspace', () => {
  test('skips database reads for cookie sessions and unscoped bearer tokens', async () => {
    for (const [via, ws] of [['cookie', null], ['bearer', null]] as const) {
      const fake = fakeDb({ data: { workspace_id: WORKSPACE_B }, error: null });
      await assertResourceTokenWorkspace(principal(via, ws, fake), 'project', RESOURCE_ID);
      expect(fake.reads).toEqual([]);
    }
  });

  test('allows a matching scoped bearer token for direct workspace_id resources', async () => {
    const fake = fakeDb({ data: { workspace_id: WORKSPACE_A }, error: null });
    await assertResourceTokenWorkspace(principal('bearer', WORKSPACE_A.toUpperCase(), fake), 'run', RESOURCE_ID);
    expect(fake.reads).toEqual([`runs.workspace_id id=${RESOURCE_ID}`]);
  });

  test('allows a matching scoped bearer token for nested project-joined resources', async () => {
    const fake = fakeDb({ data: { projects: { workspace_id: WORKSPACE_A } }, error: null });
    await assertResourceTokenWorkspace(principal('bearer', WORKSPACE_A, fake), 'module', RESOURCE_ID);
    expect(fake.reads).toEqual([`modules.projects!inner(workspace_id) id=${RESOURCE_ID}`]);
  });

  test('allows a matching scoped bearer token for deeply nested acceptance_criterion resources', async () => {
    const fake = fakeDb({
      data: { user_stories: [{ modules: { projects: { workspace_id: WORKSPACE_A } } }] },
      error: null,
    });
    await assertResourceTokenWorkspace(principal('bearer', WORKSPACE_A, fake), 'acceptance_criterion', RESOURCE_ID);
    expect(fake.reads).toEqual([
      `acceptance_criteria.user_stories!inner(modules!inner(projects!inner(workspace_id))) id=${RESOURCE_ID}`,
    ]);
  });

  test('rejects a cross-workspace scoped bearer token with 403 token_workspace_mismatch', async () => {
    const fake = fakeDb({ data: { projects: { workspace_id: WORKSPACE_B } }, error: null });
    const error = await failure(async () =>
      assertResourceTokenWorkspace(principal('bearer', WORKSPACE_A, fake), 'atc', RESOURCE_ID),
    );
    expect([error.status, error.code, error.details]).toEqual([
      403,
      'forbidden',
      { reason: 'token_workspace_mismatch' },
    ]);
  });

  test('preserves 404 when the row is missing or hidden by RLS', async () => {
    const fake = fakeDb({ data: null, error: null });
    const error = await failure(async () =>
      assertResourceTokenWorkspace(principal('bearer', WORKSPACE_A, fake), 'project', RESOURCE_ID),
    );
    expect([error.status, error.code, error.message]).toEqual([404, 'not_found', 'Project not found.']);
  });

  test('returns a generic 500 without leaking raw database errors', async () => {
    const fake = fakeDb({ data: null, error: { message: 'relation internal_secret does not exist' } });
    const error = await failure(async () =>
      assertResourceTokenWorkspace(principal('bearer', WORKSPACE_A, fake), 'test_plan', RESOURCE_ID),
    );
    expect([error.status, error.code, error.message]).toEqual([
      500,
      'internal_error',
      'Failed to resolve the Test Plan.',
    ]);
  });
});
