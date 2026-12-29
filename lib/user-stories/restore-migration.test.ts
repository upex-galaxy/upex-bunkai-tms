import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

function read(file: string): string {
  return readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8')
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');
}

const code = read('0165_user_story_restore.sql');

function body(sql: string, name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = sql.indexOf('$$', start);
  return sql.slice(start, sql.indexOf('$$;', open + 2));
}

function positions(sql: string, texts: string[]): number[] {
  return texts.map((text) => {
    const at = sql.indexOf(text);
    expect({ text, found: at > -1 }).toEqual({ text, found: true });
    return at;
  });
}

function expectOrder(sql: string, texts: string[]) {
  const found = positions(sql, texts);
  expect([...found].sort((a, b) => a - b)).toEqual(found);
}

describe('0165 is additive', () => {
  it('drops nothing and can be applied twice', () => {
    expect(code).not.toMatch(/\bdrop\b/i);
    expect(code).not.toMatch(/create function /);
  });

  it('changes the archive only by the batch id', () => {
    const before = body(read('0111_user_story_archive_cascade.sql'), 'bunkai_archive_user_story');
    const after = body(code, 'bunkai_archive_user_story');
    expect(after.split('archive_batch_id = v_batch_id')).toHaveLength(4);
    expect(after
      .replace('  v_batch_id     uuid := gen_random_uuid();\n', '')
      .replaceAll(', archive_batch_id = v_batch_id', '')).toBe(before);
  });

  it('changes the activity feed only by the new entry', () => {
    const before = body(read('0163_bug_archive_restore.sql'), 'bunkai_list_activity');
    const after = body(code, 'bunkai_list_activity');
    expect(after
      .replace('      \'user_story.restored\',\n', '')
      .replace(/ +when 'user_story\.restored' then\n[\s\S]*?\n(?= +when 'atc\.created')/, '')).toBe(before);
  });
});

describe('0165 bunkai_restore_user_story', () => {
  const sql = body(code, 'bunkai_restore_user_story');

  it('checks role, locks, already-active, ancestor and key before any write', () => {
    expectOrder(sql, [
      'user_story_not_found',
      'errcode = \'42501\'',
      'where id = v_lock_id for share',
      'for update;',
      '\'changed\', false',
      'errcode = \'45004\'',
      'errcode = \'45006\'',
      'update public.user_stories',
      'update public.acceptance_criteria',
      'order by m.id\n    for share',
      'update public.atcs',
      'user_story_restore.before_event',
      'insert into public.activity_log',
      '\'changed\', true',
    ]);
  });

  it('takes the batch, or the story\'s own instant when it has none, and the ATCs it was holding', () => {
    expect(sql).toContain('then x.archive_batch_id = v_batch_id');
    expect(sql).toContain('else x.archive_batch_id is null and x.archived_at = v_archived_at');
    expect(sql).toContain('or (x.archive_batch_id is null and x.archived_by is null and x.archived_at = v_archived_at)');
  });

  it('never writes the status or a position', () => {
    expect(sql).not.toMatch(/set[^;]+\b(?:status|position)\s*=/);
  });

  it('takes no actor and runs only for a signed-in caller', () => {
    expect(sql).toContain('bunkai_restore_user_story(p_story_id uuid)');
    expect(sql).toMatch(/security definer\s+set search_path = ''/);
    expect(code).toContain('revoke execute on function public.bunkai_restore_user_story(uuid) from public, anon;');
    expect(code).toContain('grant execute on function public.bunkai_restore_user_story(uuid) to authenticated, service_role;');
    expect(code).toContain('revoke all on function public.bunkai_restore_user_story(uuid) from qa_inspector_ro;');
  });
});
