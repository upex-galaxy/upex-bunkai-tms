import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

function withoutComments(text: string): string {
  return text
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');
}

const sql = withoutComments(readFileSync(new URL('../../supabase/migrations/0157_invite_accept_columns_locked_resend_atomic.sql', import.meta.url), 'utf8'));
const accept = readFileSync(new URL('../../supabase/migrations/0118_member_write_paths_locked.sql', import.meta.url), 'utf8');

const ACCEPTED_REFUSAL = 'raise exception \'invite_already_accepted\'';

describe('0157 workspace_invites acceptance columns and atomic resend', () => {
  it('takes the two acceptance columns away from the signed-in session and nothing else', () => {
    expect(sql).toMatch(/revoke update \(accepted_at, accepted_by_user_id\) on public\.workspace_invites from public, anon, authenticated;/);
    expect(sql).not.toMatch(/revoke update \([^)]*(expires_at|revoked_at)/);
  });

  it('leaves acceptance to the definer function that 0118 already grants to service_role only', () => {
    expect(accept).toMatch(/grant execute on function public\.bunkai_accept_workspace_invite\(uuid, uuid\) to service_role;/);
    expect(sql).not.toMatch(/grant update/);
  });

  it('resends under the invite row lock and refuses an accepted invite in the same transaction', () => {
    expect(sql).toMatch(/security definer/);
    expect(sql).toMatch(/for update;/);
    expect(sql.indexOf('for update;')).toBeLessThan(sql.indexOf(ACCEPTED_REFUSAL));
    expect(sql.indexOf(ACCEPTED_REFUSAL)).toBeLessThan(sql.indexOf('update public.workspace_invites'));
    expect(sql.indexOf('update public.workspace_invites')).toBeLessThan(sql.indexOf('insert into public.workspace_invite_secrets'));
  });

  it('answers a caller who is not an admin exactly like a missing invite', () => {
    expect(sql).toMatch(/v_actor is null or not public\.bunkai_is_workspace_admin\(p_workspace_id\)\s+then\s+raise exception 'invite_not_found' using errcode = 'P0002'/);
  });

  it('is executable by signed-in users only, never anon, public or the QA roles', () => {
    expect(sql).toMatch(/revoke all on function public\.bunkai_resend_workspace_invite\(uuid, uuid, text, timestamptz\) from public, anon;/);
    expect(sql).toMatch(/grant execute on function public\.bunkai_resend_workspace_invite\(uuid, uuid, text, timestamptz\) to authenticated;/);
    expect(sql).toMatch(/from qa_inspector_ro/);
    expect(sql).toMatch(/from qa_inspector_rw/);
  });
});
