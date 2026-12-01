import type { ApiError } from './error-envelope';
import { fakeSupabase } from '@lib/billing/test-doubles';
import { describe, expect, test } from 'bun:test';
import { forbiddenRole, throwIfMemberBelowWriteRole } from './role-refusal';

const ROLE = 'Changing ATCs requires the member role or higher.';
const FORBIDDEN = { code: '42501', message: 'forbidden' };

function rowDb(row: { id: string } | null, readError: { message: string } | null = null) {
  return fakeSupabase(() => ({ data: row, error: readError }));
}

function workspaceDb(member: boolean | null, rpcError: { message: string } | null = null) {
  return fakeSupabase(() => undefined, {
    bunkai_is_workspace_member: () => ({ data: member, error: rpcError }),
  });
}

async function refusal(run: Promise<void>): Promise<ApiError | null> {
  try {
    await run;
    return null;
  }
  catch (err) {
    return err as ApiError;
  }
}

describe('BK-2842: a member below the write role is told its role', () => {
  test('the scope row is visible through RLS: forbidden_role with the given message', async () => {
    const fake = rowDb({ id: 'atc-1' });
    const err = await refusal(throwIfMemberBelowWriteRole(fake.client, { table: 'atcs', id: 'atc-1' }, FORBIDDEN, ROLE));
    expect(err?.status).toBe(403);
    expect(err?.details).toEqual({ reason: 'forbidden_role' });
    expect(err?.message).toBe(ROLE);
    expect(fake.calls[0]).toMatchObject({ table: 'atcs', filters: [['id', 'eq', 'atc-1']] });
  });

  test('an RLS insert denial is a write refusal too', async () => {
    const fake = rowDb({ id: 'p-1' });
    const err = await refusal(throwIfMemberBelowWriteRole(fake.client, { table: 'projects', id: 'p-1' }, { message: 'new row violates row-level security policy' }, ROLE));
    expect(err?.details).toEqual({ reason: 'forbidden_role' });
  });

  test('a workspace scope asks bunkai_is_workspace_member', async () => {
    const fake = workspaceDb(true);
    const err = await refusal(throwIfMemberBelowWriteRole(fake.client, { workspaceId: 'ws-1' }, FORBIDDEN, ROLE));
    expect(err?.details).toEqual({ reason: 'forbidden_role' });
    expect(fake.rpcCalls).toEqual([{ fn: 'bunkai_is_workspace_member', args: { ws_id: 'ws-1' } }]);
  });
});

describe('BK-2842: a non-member still learns nothing', () => {
  test('the scope row is not visible: no throw, the caller maps not_a_member', async () => {
    expect(await refusal(throwIfMemberBelowWriteRole(rowDb(null).client, { table: 'atcs', id: 'atc-1' }, FORBIDDEN, ROLE))).toBeNull();
  });

  test('the read fails: no throw, the old answer stands', async () => {
    expect(await refusal(throwIfMemberBelowWriteRole(rowDb(null, { message: 'boom' }).client, { table: 'atcs', id: 'atc-1' }, FORBIDDEN, ROLE))).toBeNull();
  });

  test('the read throws: no throw, the old answer stands', async () => {
    const broken = { from: () => { throw new Error('no table access'); } } as unknown as ReturnType<typeof rowDb>['client'];
    expect(await refusal(throwIfMemberBelowWriteRole(broken, { table: 'atcs', id: 'atc-1' }, FORBIDDEN, ROLE))).toBeNull();
  });

  test('not a workspace member, or the membership check fails: no throw', async () => {
    expect(await refusal(throwIfMemberBelowWriteRole(workspaceDb(false).client, { workspaceId: 'ws-1' }, FORBIDDEN, ROLE))).toBeNull();
    expect(await refusal(throwIfMemberBelowWriteRole(workspaceDb(null, { message: 'boom' }).client, { workspaceId: 'ws-1' }, FORBIDDEN, ROLE))).toBeNull();
  });
});

describe('BK-2842: other errors are left to the domain mapper', () => {
  test('a missing grant is not a role refusal, even for a member', async () => {
    const fake = rowDb({ id: 'atc-1' });
    const missingGrant = { code: '42501', message: 'permission denied for function bunkai_update_atc' };
    expect(await refusal(throwIfMemberBelowWriteRole(fake.client, { table: 'atcs', id: 'atc-1' }, missingGrant, ROLE))).toBeNull();
    expect(fake.calls).toHaveLength(0);
  });

  test('a non-refusal error makes no membership read', async () => {
    const fake = rowDb({ id: 'atc-1' });
    expect(await refusal(throwIfMemberBelowWriteRole(fake.client, { table: 'atcs', id: 'atc-1' }, { code: 'P0002', message: 'atc_not_found' }, ROLE))).toBeNull();
    expect(fake.calls).toHaveLength(0);
  });
});

test('forbiddenRole builds the shared 403 envelope', () => {
  const err = forbiddenRole(ROLE);
  expect(err.status).toBe(403);
  expect(err.code).toBe('forbidden');
  expect(err.details).toEqual({ reason: 'forbidden_role' });
});
