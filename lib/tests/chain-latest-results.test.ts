import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'bun:test';
import { withChainLatestResults } from './chain-latest-results';

const ACTOR = '00000000-0000-0000-0000-0000000000aa';
const TEST = '00000000-0000-0000-0000-0000000000dd';
const PROJECT = '00000000-0000-0000-0000-0000000000bb';

function fakeDb(steps: { data: unknown, error: { message: string } | null }, results: { data: unknown, error: { message: string } | null }) {
  const reads: { table: string, testId?: unknown }[] = [];
  const rpcs: Record<string, unknown>[] = [];
  const db = {
    from: (table: string) => ({
      select: () => ({
        eq: (_column: string, value: unknown) => ({
          order: async () => {
            reads.push({ table, testId: value });
            return steps;
          },
        }),
      }),
    }),
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      rpcs.push(args);
      return results;
    },
  } as unknown as SupabaseClient<Database>;
  return { db, reads, rpcs };
}

async function failureOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  }
  catch (error) {
    return (error as Error).message;
  }
  return '';
}

const test = {
  id: TEST,
  title: 'Checkout',
  atcs: [
    { id: 'a1', status: 'unrun', step_id: 's1' },
    { id: 'a2', status: 'unrun', step_id: 's2' },
  ],
};

describe('withChainLatestResults (a Test write answer)', () => {
  it('reads the chain Projects of this Test and replaces each stored status', async () => {
    const { db, reads, rpcs } = fakeDb(
      { data: [{ position: 1, atcs: { project_id: PROJECT } }, { position: 2, atcs: { project_id: PROJECT } }], error: null },
      { data: [{ atc_id: 'a1', status: 'fail' }], error: null },
    );
    const answer = await withChainLatestResults(db, { actorUserId: ACTOR, testId: TEST }, test);
    expect(answer).toEqual({ ...test, atcs: [{ id: 'a1', status: 'fail', step_id: 's1' }, { id: 'a2', status: 'unrun', step_id: 's2' }] });
    expect(reads).toEqual([{ table: 'test_steps', testId: TEST }]);
    expect(rpcs).toEqual([{ p_actor_user_id: ACTOR, p_project_id: PROJECT, p_atc_ids: ['a1', 'a2'] }]);
  });

  it('reads no results for an empty chain', async () => {
    const { db, rpcs } = fakeDb({ data: [], error: null }, { data: [], error: null });
    expect(await withChainLatestResults(db, { actorUserId: ACTOR, testId: TEST }, { ...test, atcs: [] })).toEqual({ ...test, atcs: [] });
    expect(rpcs).toHaveLength(0);
  });

  it('throws when the chain read fails instead of answering the stored status', async () => {
    const { db } = fakeDb({ data: null, error: { message: 'steps down' } }, { data: [], error: null });
    expect(await failureOf(async () => withChainLatestResults(db, { actorUserId: ACTOR, testId: TEST }, test))).toContain('steps down');
  });

  it('throws when the results read fails', async () => {
    const { db } = fakeDb({ data: [{ position: 1, atcs: { project_id: PROJECT } }], error: null }, { data: null, error: { message: 'boom' } });
    expect(await failureOf(async () => withChainLatestResults(db, { actorUserId: ACTOR, testId: TEST }, test))).toContain('Run results cannot be read');
  });
});
