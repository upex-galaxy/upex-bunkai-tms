import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

const dir = new URL('../../supabase/migrations/', import.meta.url);

function read(file: string): string {
  return readFileSync(new URL(file, dir), 'utf8')
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');
}

function body(sql: string, name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = sql.indexOf('$$', start);
  return sql.slice(start, sql.indexOf('$$;', open + 2)).replace(/\n{2,}/g, '\n');
}

function latest(name: string): string {
  const file = readdirSync(dir)
    .filter(entry => entry.endsWith('.sql') && read(entry).includes(`create or replace function public.${name}(`))
    .sort()
    .at(-1);
  return body(read(file!), name);
}

function expectOrder(sql: string, texts: string[]) {
  const found = texts.map((text) => {
    const at = sql.indexOf(text);
    expect({ text, found: at > -1 }).toEqual({ text, found: true });
    return at;
  });
  expect([...found].sort((a, b) => a - b)).toEqual(found);
}

describe('the live bunkai_move_module', () => {
  const sql = latest('bunkai_move_module');

  it('reads the ATCs of the branch and refuses before the first write', () => {
    expectOrder(sql, [
      'errcode = \'42501\'',
      'pg_advisory_xact_lock',
      'for share',
      'for update',
      'errcode = \'45001\'',
      'errcode = \'45002\'',
      'where m.parent_module_id = any(v_level)',
      'from public.atcs a',
      'raise exception \'atc_outside_user_story_branch\'',
      'update public.modules',
      'insert into public.activity_log',
    ]);
  });

  it('checks both directions: the ATC side and the User Story side of the branch', () => {
    expect(sql).toContain('(am.id = any(v_branch_ids)) <> (sm.id = any(v_branch_ids))');
  });

  it('answers with an SQLSTATE a route that predates the reason already maps to 422', () => {
    expect(sql).toMatch(/'atc_outside_user_story_branch' using\s+errcode = '45003'/);
  });

  it('caps the ATCs it lists and always counts them all', () => {
    expect(sql).toMatch(/c_stranded_listed\s+constant int := 50;/);
    expect(sql).toContain('\'atc_count\', v_stranded_count');
  });
});

describe('the ATC writers a move must not cross', () => {
  it('bunkai_create_atc locks the ATC Module before it reads either path', () => {
    const sql = latest('bunkai_create_atc');
    expectOrder(sql, ['where m.id = p_module_id and m.archived_at is null\n    for share;', 'into v_us_path', 'errcode = \'45021\'', 'insert into public.atcs']);
  });

  it('0167 changes only the locking of bunkai_create_atc and bunkai_duplicate_atc', () => {
    const code = read('0167_module_move_atc_anchor.sql');
    const lines = (sql: string) => sql.split('\n').map(line => line.trim()).filter(Boolean).sort();

    expect(lines(body(code, 'bunkai_create_atc').replace('m.archived_at is null\n    for share;', 'm.archived_at is null;')))
      .toEqual(lines(body(read('0087_atc_classification.sql'), 'bunkai_create_atc')));
    expect(body(code, 'bunkai_duplicate_atc').replace('where id = p_source_atc_id\n    for share;', 'where id = p_source_atc_id;'))
      .toBe(body(read('0116_atc_archive_restore.sql'), 'bunkai_duplicate_atc'));
  });

  it('0167 drops nothing and can be applied twice', () => {
    const code = read('0167_module_move_atc_anchor.sql');
    expect(code).not.toMatch(/\bdrop\b/i);
    expect(code).not.toMatch(/create function /);
    expect(code).not.toMatch(/\b(?:alter|create) table\b/i);
  });
});
