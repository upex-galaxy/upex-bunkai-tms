import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

function read(file: string): string {
  return readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8')
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');
}

const code = read('0166_module_duplicate.sql');

function body(sql: string, name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = sql.indexOf('$$', start);
  return sql.slice(start, sql.indexOf('$$;', open + 2));
}

function expectOrder(sql: string, texts: string[]) {
  const found = texts.map((text) => {
    const at = sql.indexOf(text);
    expect({ text, found: at > -1 }).toEqual({ text, found: true });
    return at;
  });
  expect([...found].sort((a, b) => a - b)).toEqual(found);
}

describe('0166 is additive', () => {
  it('drops nothing and can be applied twice', () => {
    expect(code).not.toMatch(/\bdrop\b/i);
    expect(code).not.toMatch(/create function /);
    expect(code).not.toMatch(/\b(?:alter|create) table\b/i);
  });

  it('changes the activity feed only by the new entry', () => {
    const before = body(read('0165_user_story_restore.sql'), 'bunkai_list_activity');
    const after = body(code, 'bunkai_list_activity');
    expect(after).not.toBe(before);
    expect(after
      .replace('      \'module.duplicated\',\n', '')
      .replace(/ +when 'module\.duplicated' then\n[\s\S]*?\n(?= +when 'user_story\.restored')/, '')).toBe(before);
  });
});

describe('0166 bunkai_duplicate_module', () => {
  const sql = body(code, 'bunkai_duplicate_module');

  it('makes every refusal before the first write and the event last', () => {
    expectOrder(sql, [
      'errcode = \'P0002\'',
      'errcode = \'42501\'',
      'errcode = \'45701\'',
      'errcode = \'22023\'',
      'where id = v_lock_id for share',
      'errcode = \'40001\'',
      'errcode = \'23505\'',
      'errcode = \'45810\'',
      'errcode = \'45811\'',
      'insert into public.modules',
      'insert into public.user_stories',
      'insert into public.acceptance_criteria',
      'insert into public.atcs',
      'insert into public.atc_steps',
      'insert into public.atc_assertions',
      'insert into public.atc_acceptance_criteria',
      'module_duplicate.before_event',
      'insert into public.activity_log',
    ]);
    expect(sql.slice(sql.indexOf('insert into public.modules'))).not.toMatch(/raise exception '(?!test_failpoint)/);
  });

  it('writes nothing onto an existing row', () => {
    expect(sql).not.toMatch(/\bupdate public\./);
    expect(sql).not.toMatch(/\bdelete from\b/);
  });

  it('starts the copy clean and never carries a Jira link', () => {
    expect(sql).not.toContain('external_id');
    expect(sql).not.toContain('external_url');
    expect(sql).toContain('us.description, \'draft\'');
    expect(sql).toContain('a.layer, 1, \'unrun\'');
  });

  it('caps the copy at 200 items', () => {
    expect(sql).toMatch(/c_limit\s+constant int := 200;/);
    expect(sql).toContain('if v_items > c_limit then');
  });

  it('takes no actor and runs only for a signed-in caller', () => {
    expect(sql).toMatch(/p_module_id uuid,\s+p_name\s+text,\s+p_segment\s+text\s+\)/);
    expect(sql).toMatch(/security definer\s+set search_path = ''/);
    expect(code).toContain('revoke execute on function public.bunkai_duplicate_module(uuid, text, text) from public, anon;');
    expect(code).toContain('grant execute on function public.bunkai_duplicate_module(uuid, text, text) to authenticated, service_role;');
    expect(code).toContain('revoke all on function public.bunkai_duplicate_module(uuid, text, text) from qa_inspector_ro;');
  });
});
