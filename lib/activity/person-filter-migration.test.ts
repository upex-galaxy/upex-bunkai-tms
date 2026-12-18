import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

function withoutComments(text: string): string {
  return text
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .map(line => line.replace(/\s--.*$/, ''))
    .join('\n');
}

const read = (file: string) => withoutComments(readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8'));
const previous = read('0154_billing_activity_feed.sql');
const code = read('0161_activity_person_filter.sql');

const FIVE_ARG_SIGNATURE = /public\.bunkai_list_activity\(\s*p_workspace_id\s+uuid,\s+p_limit\s+int default 30,/;
const SIX_ARG_SIGNATURE = /public\.bunkai_list_activity\(\s*p_workspace_id\s+uuid,\s+p_person\s+uuid,\s+p_limit\s+int default 30,/;

describe('0161 activity feed person filter', () => {
  it('adds a 6-argument overload and keeps the 5-argument signature', () => {
    expect(code).toMatch(SIX_ARG_SIGNATURE);
    expect(code).toMatch(FIVE_ARG_SIGNATURE);
    expect(code).not.toMatch(/\bdrop function\b/i);
  });

  it('filters by performer inside the page, before the limit+1 probe', () => {
    const page = code.slice(code.indexOf('with page as'), code.indexOf('kept as'));
    expect(page).toMatch(/p_person is null or a\.actor_user_id = p_person/);
    expect(page.indexOf('p_person')).toBeLessThan(page.indexOf('limit v_limit + 1'));
  });

  it('answers an empty page, never an error, for a person who is not an active member', () => {
    expect(code).toMatch(/bunkai_is_workspace_member\(p_workspace_id\)/);
    expect(code).toMatch(/public\.bunkai_chat_roster\(p_workspace_id\) r where r\.user_id = p_person/);
    expect(code).toMatch(/return jsonb_build_object\('items', '\[\]'::jsonb, 'next_cursor', null\)/);
  });

  it('delegates the 5-argument function to the overload with a null person', () => {
    const wrapper = code.slice(code.search(FIVE_ARG_SIGNATURE));
    expect(wrapper).toMatch(/null::uuid/);
    expect(wrapper).toMatch(/language sql/);
  });

  it('stays SECURITY INVOKER and grants the overload like its sibling', () => {
    expect(code).not.toMatch(/security definer/i);
    expect(code).toMatch(/revoke execute on function public\.bunkai_list_activity\(uuid, uuid, int, timestamptz, uuid, text\[\]\) from public, anon;/);
    expect(code).toMatch(/grant execute on function public\.bunkai_list_activity\(uuid, uuid, int, timestamptz, uuid, text\[\]\) to authenticated, service_role;/);
  });

  it('keeps the projection, allowlist and billing gate of 0154 byte for byte', () => {
    const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to));
    expect(between(code, 'v_actions := coalesce(', 'if (p_cursor_created_at is null)')).toBe(between(previous, 'v_actions := coalesce(', 'if (p_cursor_created_at is null)'));
    expect(between(code, 'kept as (', 'if v_fetched > v_limit')).toBe(between(previous, 'kept as (', 'if v_fetched > v_limit'));
  });
});
