import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

function read(file: string): string {
  return readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8')
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');
}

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

function sharedLock(project: string): string {
  return `perform pg_advisory_xact_lock_shared(hashtextextended('bunkai_module_move:' || ${project}::text, 0));`;
}

const code = read('0171_user_story_move.sql');

describe('0171 is additive', () => {
  it('drops nothing and can be applied twice', () => {
    expect(code).not.toMatch(/\bdrop\b/i);
    expect(code).not.toMatch(/create (?:function|trigger|table) /);
    expect(code).not.toMatch(/\balter table\b/i);
  });

  it('refuses a direct write of the story Module by a signed-in client only', () => {
    expect(body(code, 'bunkai_guard_user_story_module')).toContain('current_user in (\'authenticated\', \'anon\')');
    expect(code).toMatch(/create or replace trigger user_stories_guard_module\s+before update of module_id on public\.user_stories\s+for each row\s+when \(old\.module_id is distinct from new\.module_id\)/);
  });
});

describe('0171 bunkai_move_user_story', () => {
  const sql = body(code, 'bunkai_move_user_story');

  it('authorizes, locks and refuses before the first write', () => {
    expectOrder(sql, [
      'bunkai_is_workspace_member',
      'errcode = \'42501\'',
      'errcode = \'45701\'',
      'pg_advisory_xact_lock(hashtextextended(\'bunkai_module_move:\'',
      'where id = v_lock_id for share',
      'from public.user_stories where id = p_story_id for update',
      'order by id for update',
      'errcode = \'45821\'',
      'errcode = \'45820\'',
      'errcode = \'45822\'',
      'if v_changed and not p_dry_run then',
      'update public.user_stories',
      'update public.atcs',
      'user_story_move.before_event',
      'insert into public.activity_log',
    ]);
  });

  it('bumps the version of live ATCs only and frees archived ones from their batch', () => {
    expect(sql).toContain('version = case when archived_at is null then version + 1 else version end');
    expect(sql).toContain('archive_batch_id = null');
    expect(sql).not.toMatch(/\barchived_(?:at|by) = /);
  });

  it('takes no actor and runs only for a signed-in caller', () => {
    expect(sql).not.toContain('p_actor');
    expect(sql).toMatch(/security definer\s+set search_path = ''/);
    expect(code).toContain('revoke execute on function public.bunkai_move_user_story(uuid, uuid, boolean) from public, anon;');
    expect(code).toContain('grant execute on function public.bunkai_move_user_story(uuid, uuid, boolean) to authenticated, service_role;');
    expect(code).toContain('revoke all on function public.bunkai_move_user_story(uuid, uuid, boolean) from qa_inspector_ro;');
  });
});

describe('0171 makes every ATC writer wait for a running move', () => {
  it('takes the shared lock before any row lock', () => {
    expectOrder(body(code, 'bunkai_create_atc'), ['bunkai_assert_actor_can_write_project', sharedLock('v_us_project'), 'select us.module_id into v_us_module', 'for share']);
    expectOrder(body(code, 'bunkai_duplicate_atc'), ['bunkai_assert_actor_can_write_project', sharedLock('v_project_id'), 'for share']);
    expectOrder(body(code, 'bunkai_bulk_edit_atcs'), ['bunkai_assert_actor_can_write_project', sharedLock('p_project_id'), 'for share', 'for update']);
    expectOrder(body(code, 'bunkai_duplicate_module'), ['errcode = \'45701\'', sharedLock('v_project_id'), 'for share']);
  });

  it('changes nothing else in the bodies it restates', () => {
    const recheck = `
  select us.module_id into v_us_module
    from public.user_stories us
    where us.id = p_user_story_id and us.archived_at is null;
  if v_us_module is null then
    raise exception 'user_story_not_found' using errcode = 'P0002';
  end if;
`;
    expect(body(code, 'bunkai_create_atc').replace(`\n  ${sharedLock('v_us_project')}\n${recheck}`, ''))
      .toBe(body(read('0167_module_move_atc_anchor.sql'), 'bunkai_create_atc'));

    const early = `  select project_id into v_project_id
    from public.atcs
    where id = p_source_atc_id;
  if v_project_id is null then
    raise exception 'atc_not_found' using errcode = 'P0002';
  end if;

`;
    const assert = '  v_workspace_id := public.bunkai_assert_actor_can_write_project(p_actor_user_id, v_project_id);\n\n';
    expect(body(code, 'bunkai_duplicate_atc').replace(`${early}${assert}  ${sharedLock('v_project_id')}\n\n`, ''))
      .toBe(body(read('0167_module_move_atc_anchor.sql'), 'bunkai_duplicate_atc').replace(assert, ''));

    expect(body(code, 'bunkai_bulk_edit_atcs').replace(`\n  if not p_dry_run then\n    ${sharedLock('p_project_id')}\n  end if;\n`, ''))
      .toBe(body(read('0156_atc_bulk_edit_technique.sql'), 'bunkai_bulk_edit_atcs'));

    expect(body(code, 'bunkai_duplicate_module').replace(`  ${sharedLock('v_project_id')}\n\n`, ''))
      .toBe(body(read('0166_module_duplicate.sql'), 'bunkai_duplicate_module'));
  });

  it('changes the activity feed only by the new entry', () => {
    expect(body(code, 'bunkai_list_activity')
      .replace('      \'user_story.moved\',\n', '')
      .replace(/ +when 'user_story\.moved' then\n[\s\S]*?\n(?= +when 'atc\.created')/, ''))
      .toBe(body(read('0166_module_duplicate.sql'), 'bunkai_list_activity'));
  });
});
