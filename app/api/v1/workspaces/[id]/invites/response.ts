import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { buildSeatLimitDetails, seatLimitMessage } from '@lib/billing/plan-limit';

// A refused invite must never become a 500 because its explanation could not be read.
export async function seatLimitReached(db: SupabaseClient<Database>, workspaceId: string): Promise<ApiError> {
  try {
    const details = await buildSeatLimitDetails(db, workspaceId);
    return new ApiError('seat_limit_reached', seatLimitMessage(details), { details });
  }
  catch {
    return new ApiError('seat_limit_reached', 'This workspace has no free seat left on its plan: active members and pending invitations each hold one.', {
      details: { reason: 'seat_limit_reached' },
    });
  }
}
