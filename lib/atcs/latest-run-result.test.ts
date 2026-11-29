import type { AtcStatus } from '@lib/types';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { atcExecutionStatus, pickLatestPosition } from '@lib/chat/entity-refs';
import { describe, expect, it } from 'bun:test';
import {
  fetchLatestResults,
  latestResultOf,
  withLatestResult,
  withLatestResults,
} from './latest-run-result';
import { PARITY_CASES } from './latest-run-result.fixture';

const ACTOR = '00000000-0000-0000-0000-0000000000aa';
const PROJECT = '00000000-0000-0000-0000-0000000000bb';

function fakeDb(reply: { data: unknown, error: { message: string } | null }) {
  const calls: { fn: string, args: Record<string, unknown> }[] = [];
  const db = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return reply;
    },
  } as unknown as SupabaseClient<Database>;
  return { db, calls };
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

describe('latest Run result rule (the TS twin of bunkai_atc_latest_results)', () => {
  for (const c of PARITY_CASES) {
    it(`parity: ${c.name}`, () => {
      expect(atcExecutionStatus(pickLatestPosition(c.positions)).value).toBe(c.expected);
    });
  }
});

describe('fetchLatestResults', () => {
  it('maps the rows to a Map keyed by ATC id', async () => {
    const { db, calls } = fakeDb({ data: [{ atc_id: 'a1', status: 'fail' }, { atc_id: 'a2', status: 'running' }], error: null });
    const results = await fetchLatestResults(db, { actorUserId: ACTOR, projectId: PROJECT });
    expect(results.get('a1')).toBe('fail');
    expect(results.get('a2')).toBe('running');
    expect(calls[0].fn).toBe('bunkai_atc_latest_results');
    expect(calls[0].args).toMatchObject({ p_actor_user_id: ACTOR, p_project_id: PROJECT });
  });

  it('sends the ATC id list when one is given', async () => {
    const { db, calls } = fakeDb({ data: [], error: null });
    await fetchLatestResults(db, { actorUserId: ACTOR, projectId: PROJECT, atcIds: ['a1'] });
    expect(calls[0].args.p_atc_ids).toEqual(['a1']);
  });

  it('throws when the read fails instead of returning an empty map', async () => {
    const { db } = fakeDb({ data: null, error: { message: 'boom' } });
    expect(await failureOf(async () => fetchLatestResults(db, { actorUserId: ACTOR, projectId: PROJECT }))).toContain('Run results cannot be read');
  });

  it('throws on a payload that is not an array', async () => {
    const { db } = fakeDb({ data: { atc_id: 'a1' }, error: null });
    expect(await failureOf(async () => fetchLatestResults(db, { actorUserId: ACTOR, projectId: PROJECT }))).toContain('unexpected shape');
  });

  it('throws on a status the workbench does not know', async () => {
    const { db } = fakeDb({ data: [{ atc_id: 'a1', status: 'passed' }], error: null });
    expect(await failureOf(async () => fetchLatestResults(db, { actorUserId: ACTOR, projectId: PROJECT }))).toContain('unknown status');
  });
});

describe('applying the results', () => {
  const results = new Map<string, AtcStatus>([['a1', 'fail']]);

  it('reads Unrun for an ATC with no result', () => {
    expect(latestResultOf(results, 'a2')).toBe('unrun');
  });

  it('replaces the stored status and ignores it as an input', () => {
    expect(withLatestResult({ id: 'a1', status: 'pass' as AtcStatus }, results).status).toBe('fail');
    expect(withLatestResult({ id: 'a2', status: 'pass' as AtcStatus }, results).status).toBe('unrun');
  });

  it('keeps every other field and the row order', () => {
    const rows = [{ id: 'a2', status: 'pass' as AtcStatus, title: 'x' }, { id: 'a1', status: 'unrun' as AtcStatus, title: 'y' }];
    expect(withLatestResults(rows, results)).toEqual([
      { id: 'a2', status: 'unrun', title: 'x' },
      { id: 'a1', status: 'fail', title: 'y' },
    ]);
  });
});
