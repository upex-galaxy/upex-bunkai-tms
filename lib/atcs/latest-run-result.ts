import type { AtcStatus } from '@lib/types';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { atcLatestResults } from '@lib/supabase/rpc';

// BK-2486 — the latest Run result of an ATC, read from Run history through
// `bunkai_atc_latest_results` (0148), the SQL twin of `pickLatestPosition` +
// `atcExecutionStatus` in `lib/chat/entity-refs.ts`. The stored `atcs.status`
// has no writer, so every reader of an ATC's status goes through here.

type Db = SupabaseClient<Database>;

const RESULT_STATUSES: readonly AtcStatus[] = ['pass', 'fail', 'blocked', 'skipped', 'running', 'unrun'];

export type LatestResults = ReadonlyMap<string, AtcStatus>;

interface ResultRow { atc_id: string, status: string }

function parseResults(data: unknown): Map<string, AtcStatus> {
  if (!Array.isArray(data)) { throw new TypeError('Run results came back in an unexpected shape'); }
  const out = new Map<string, AtcStatus>();
  for (const row of data as ResultRow[]) {
    if (!RESULT_STATUSES.includes(row.status as AtcStatus)) {
      throw new TypeError(`Run results hold an unknown status "${row.status}"`);
    }
    out.set(row.atc_id, row.status as AtcStatus);
  }
  return out;
}

export interface FetchLatestResultsArgs {
  actorUserId: string
  projectId: string
  atcIds?: string[]
}

// A failed read throws. It is never an empty map: that would present every ATC
// as Unrun because of the failure.
export async function fetchLatestResults(db: Db, args: FetchLatestResultsArgs): Promise<Map<string, AtcStatus>> {
  const { data, error } = await atcLatestResults(db, args);
  if (error) { throw new Error(`Run results cannot be read: ${error.message}`); }
  return parseResults(data);
}

export function latestResultOf(results: LatestResults, atcId: string): AtcStatus {
  return results.get(atcId) ?? 'unrun';
}

// The row with its `status` replaced by the derived result.
export function withLatestResult<T extends { id: string, status: AtcStatus }>(row: T, results: LatestResults): T {
  return { ...row, status: latestResultOf(results, row.id) };
}

export function withLatestResults<T extends { id: string, status: AtcStatus }>(rows: readonly T[], results: LatestResults): T[] {
  return rows.map(row => withLatestResult(row, results));
}
