import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

const sql = readFileSync(new URL('../../supabase/migrations/0158_invite_accept_rechecks_token_under_lock.sql', import.meta.url), 'utf8')
  .split('\n')
  .filter(line => !line.trim().startsWith('--'))
  .join('\n');

describe('0158 accept rechecks the token under the invite row lock', () => {
  it('takes the presented hash and compares it right after the invite row lock, before any state check', () => {
    expect(sql).toMatch(/p_token_hash text/);
    const lock = sql.search(/where i\.id = p_invite_id\s+for update;/);
    const recheck = sql.indexOf('from public.workspace_invite_secrets s');
    const firstState = sql.indexOf('if v_revoked_at is not null');
    expect(lock).toBeGreaterThan(-1);
    expect(recheck).toBeGreaterThan(lock);
    expect(firstState).toBeGreaterThan(recheck);
  });

  it('answers a stale, missing or null hash exactly like a token that never existed', () => {
    expect(sql).toMatch(/v_secret_hash is null or p_token_hash is null or v_secret_hash <> p_token_hash\s+then\s+raise exception 'invite_not_found' using errcode = 'P0002'/);
  });

  it('leaves the two-argument overload alone, and 0159 drops it idempotently', () => {
    expect(sql).not.toMatch(/drop function/);
    const drop = readFileSync(new URL('../../supabase/migrations/0159_drop_invite_accept_two_arg.sql', import.meta.url), 'utf8');
    expect(drop).toMatch(/drop function if exists public\.bunkai_accept_workspace_invite\(uuid, uuid\);/);
  });

  it('keeps the grant on service_role only and the QA roles revoked', () => {
    expect(sql).toMatch(/revoke all on function public\.bunkai_accept_workspace_invite\(uuid, uuid, text\) from public, anon, authenticated;/);
    expect(sql).toMatch(/grant execute on function public\.bunkai_accept_workspace_invite\(uuid, uuid, text\) to service_role;/);
    expect(sql).toMatch(/from qa_inspector_ro/);
    expect(sql).toMatch(/from qa_inspector_rw/);
  });
});
