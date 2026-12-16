import { createAdminClient } from '@lib/supabase/admin';
import 'server-only';

export async function armedUserFailpoints(userId: string): Promise<ReadonlySet<string>> {
  try {
    const { data, error } = await createAdminClient()
      .from('bunkai_test_user_failpoints')
      .select('name')
      .eq('user_id', userId);
    if (error) {
      return new Set();
    }
    return new Set((data ?? []).map(row => row.name));
  }
  catch {
    return new Set();
  }
}
