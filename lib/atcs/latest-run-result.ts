import type { AtcStatus } from '@lib/types';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { atcLatestResults } from '@lib/supabase/rpc';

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
export async function fetchLatestResults(db: Db, args: FetchLatestResultsArgs): Promise<Map<string, AtcStatus>> {
  const { data, error } = await atcLatestResults(db, args);
  if (error) { throw new Error(`Run results cannot be read: ${error.message}`); }
  return parseResults(data);
}

export interface FetchChainLatestResultsArgs {
  actorUserId: string
  projectIds: ReadonlyArray<string | null>
  atcIds: string[]
}
// A Test chain can span Projects, and the RPC reads one Project at a time.
export async function fetchChainLatestResults(db: Db, args: FetchChainLatestResultsArgs): Promise<Map<string, AtcStatus>> {
  const merged = new Map<string, AtcStatus>();
  if (args.atcIds.length === 0) { return merged; }
  const projectIds = [...new Set(args.projectIds.filter((id): id is string => id !== null))];
  const parts = await Promise.all(projectIds.map(async projectId => fetchLatestResults(db, { actorUserId: args.actorUserId, projectId, atcIds: args.atcIds })));
  for (const part of parts) {
    for (const [atcId, status] of part) { merged.set(atcId, status); }
  }
  return merged;
}

export function latestResultOf(results: LatestResults, atcId: string): AtcStatus {
  return results.get(atcId) ?? 'unrun';
}
export function withLatestResult<T extends { id: string, status: string }>(row: T, results: LatestResults): T {
  return { ...row, status: latestResultOf(results, row.id) };
}

export async function withAtcLatestResult<T extends { id: string, project_id: string, status: string }>(db: Db, actorUserId: string, atc: T): Promise<T> {
  const results = await fetchLatestResults(db, { actorUserId, projectId: atc.project_id, atcIds: [atc.id] });
  return withLatestResult(atc, results);
}

export function withLatestResults<T extends { id: string, status: string }>(rows: readonly T[], results: LatestResults): T[] {
  return rows.map(row => withLatestResult(row, results));
}
