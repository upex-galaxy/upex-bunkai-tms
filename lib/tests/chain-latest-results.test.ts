import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { latestResultOf } from '@lib/atcs/latest-run-result';
import { describe, expect, it } from 'bun:test';
import { readChainLatestResults } from './chain-latest-results';

const ACTOR = '00000000-0000-0000-0000-0000000000aa';
const TEST = '00000000-0000-0000-0000-0000000000dd';
const PROJECT = '00000000-0000-0000-0000-0000000000bb';

interface Reply { data: unknown, error: { message: string } | null }

function fakeDb(steps: Reply, results: Reply) {
  const reads: { table: string, column: string, value: unknown }[] = [];
  const rpcs: Record<string, unknown>[] = [];
  const db = {
    from: (table: string) => ({
      select: () => ({
        eq: async (column: string, value: unknown) => {
          reads.push({ table, column, value });
          return steps;
        },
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

describe('readChainLatestResults (the chain of one Test)', () => {
  it('reads the chained ATCs of this Test in their Projects, once per repeated ATC', async () => {
    const { db, reads, rpcs } = fakeDb(
      { data: [{ atc_id: 'a1', atcs: { project_id: PROJECT } }, { atc_id: 'a2', atcs: { project_id: PROJECT } }, { atc_id: 'a1', atcs: { project_id: PROJECT } }], error: null },
      { data: [{ atc_id: 'a1', status: 'fail' }], error: null },
    );
    const results = await readChainLatestResults(db, { actorUserId: ACTOR, testId: TEST });
    expect(latestResultOf(results, 'a1')).toBe('fail');
    expect(latestResultOf(results, 'a2')).toBe('unrun');
    expect(reads).toEqual([{ table: 'test_steps', column: 'test_id', value: TEST }]);
    expect(rpcs).toEqual([{ p_actor_user_id: ACTOR, p_project_id: PROJECT, p_atc_ids: ['a1', 'a2'] }]);
  });

  it('reads no results for an empty chain', async () => {
    const { db, rpcs } = fakeDb({ data: [], error: null }, { data: [], error: null });
    expect((await readChainLatestResults(db, { actorUserId: ACTOR, testId: TEST })).size).toBe(0);
    expect(rpcs).toHaveLength(0);
  });

  it('throws when the chain read fails', async () => {
    const { db } = fakeDb({ data: null, error: { message: 'steps down' } }, { data: [], error: null });
    expect(await failureOf(async () => readChainLatestResults(db, { actorUserId: ACTOR, testId: TEST }))).toContain('steps down');
  });

  it('throws when the results read fails', async () => {
    const { db } = fakeDb({ data: [{ atc_id: 'a1', atcs: { project_id: PROJECT } }], error: null }, { data: null, error: { message: 'boom' } });
    expect(await failureOf(async () => readChainLatestResults(db, { actorUserId: ACTOR, testId: TEST }))).toContain('Run results cannot be read');
  });
});
