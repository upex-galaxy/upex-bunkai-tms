import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'bun:test';
import { BILLING_ACTIVITY_ACTIONS } from '@/lib/activity/constants';

// BK-3103 — read-only check of migration 0155 against the live database. It
// signs in as the declared automation identity through the real login path and
// compares what that user reads from activity_log with a service-role count,
// in the workspaces the user already belongs to. It writes nothing. Without the
// environment, or before 0155 is applied and the user has no non-owner
// membership holding billing rows, it says why and passes.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;
const qaEmail = process.env.QA_E2E_USER_EMAIL;
const qaPassword = process.env.QA_E2E_USER_PASSWORD;

const hasEnv = Boolean(url && anonKey && serviceKey && qaEmail && qaPassword);
const describeOrSkip = hasEnv ? describe : describe.skip;
const billing = [...BILLING_ACTIVITY_ACTIONS];

async function count(db: SupabaseClient, workspaceId: string, mode: 'billing' | 'other'): Promise<number> {
  const query = db.from('activity_log').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
  const { count: n, error } = mode === 'billing'
    ? await query.in('action', billing)
    : await query.not('action', 'in', `(${billing.join(',')})`);
  if (error) { throw new Error(error.message); }
  return n ?? 0;
}

describeOrSkip('activity_log billing rows are owner-only on user-scoped reads (0155)', () => {
  it('a member sees billing rows only in workspaces where they are an active owner, and every other row as before', async () => {
    const user = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: signIn, error: signInError } = await user.auth.signInWithPassword({ email: qaEmail!, password: qaPassword! });
    if (signInError || !signIn.user) {
      console.warn(`[billing-activity-policy] skipped: QA_E2E login failed (${signInError?.message ?? 'no session'}).`);
      return;
    }
    const service = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const { data: memberships, error } = await service
      .from('workspace_members')
      .select('workspace_id, role')
      .eq('user_id', signIn.user.id)
      .eq('status', 'active');
    expect(error).toBeNull();

    let nonOwnerWithBilling = 0;
    for (const m of memberships ?? []) {
      const total = await count(service, m.workspace_id, 'billing');
      const seen = await count(user, m.workspace_id, 'billing');
      if (m.role === 'owner') {
        expect(seen).toBe(total);
      }
      else {
        expect(seen).toBe(0);
        if (total > 0) { nonOwnerWithBilling += 1; }
      }
      expect(await count(user, m.workspace_id, 'other')).toBe(await count(service, m.workspace_id, 'other'));
    }
    if (nonOwnerWithBilling === 0) {
      console.warn('[billing-activity-policy] note: no non-owner membership holds billing rows, so the hiding side was not exercised.');
    }
  }, 90_000);
});
