import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchChainLatestResults, withLatestResults } from '@lib/atcs/latest-run-result';
import { fetchTestChainProjectIds } from '@lib/tests/project-scope';

export async function withChainLatestResults<T extends { atcs: { id: string, status: string }[] }>(
  db: SupabaseClient<Database>,
  args: { actorUserId: string, testId: string },
  test: T,
): Promise<T> {
  const results = await fetchChainLatestResults(db, {
    actorUserId: args.actorUserId,
    projectIds: await fetchTestChainProjectIds(db, args.testId),
    atcIds: test.atcs.map(atc => atc.id),
  });
  return { ...test, atcs: withLatestResults(test.atcs, results) };
}
