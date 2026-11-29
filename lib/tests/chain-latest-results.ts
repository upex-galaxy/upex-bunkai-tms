import type { LatestResults } from '@lib/atcs/latest-run-result';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchChainLatestResults } from '@lib/atcs/latest-run-result';

export async function readChainLatestResults(
  db: SupabaseClient<Database>,
  args: { actorUserId: string, testId: string },
): Promise<LatestResults> {
  const { data, error } = await db
    .from('test_steps')
    .select('atc_id, atcs(project_id)')
    .eq('test_id', args.testId);
  if (error) { throw new Error(error.message); }
  const steps = data ?? [];
  return fetchChainLatestResults(db, {
    actorUserId: args.actorUserId,
    projectIds: steps.map(step => step.atcs?.project_id ?? null),
    atcIds: [...new Set(steps.map(step => step.atc_id))],
  });
}
