import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

const DIR = new URL('../../supabase/migrations/', import.meta.url);
const FILE = '0174_test_plan_archive_restore.sql';
const DOLLARS = '$' + '$';

function read(file: string): string {
  return readFileSync(new URL(file, DIR), 'utf8')
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');
}

const code = read(FILE);

function bodyIn(source: string, name: string): string | null {
  const start = source.lastIndexOf(`create or replace function public.${name}(`);
  if (start === -1) { return null; }
  const open = source.indexOf(DOLLARS, start);
  return source.slice(start, source.indexOf(`${DOLLARS};`, open + DOLLARS.length));
}

function body(name: string): string {
  const found = bodyIn(code, name);
  if (found === null) { throw new Error(`${name} is not defined in ${FILE}`); }
  return found;
}

function previousBody(name: string): string {
  const files = readdirSync(DIR).filter(file => file.endsWith('.sql') && file < FILE).sort().reverse();
  for (const file of files) {
    const found = bodyIn(read(file), name);
    if (found !== null) { return found; }
  }
  throw new Error(`${name} has no definition before ${FILE}`);
}

function lines(source: string): string[] {
  return source.split('\n').map(line => line.trim()).filter(Boolean);
}

function expectOrder(source: string, texts: string[]) {
  const found = texts.map((text) => {
    const at = source.indexOf(text);
    expect({ text, found: at > -1 }).toEqual({ text, found: true });
    return at;
  });
  expect([...found].sort((a, b) => a - b)).toEqual(found);
}

const PLAN_WRITES = [
  'bunkai_update_test_plan',
  'bunkai_add_tests_to_plan',
  'bunkai_remove_test_from_plan',
  'bunkai_close_test_plan',
  'bunkai_reopen_test_plan',
];

const RESTATED = [
  ...PLAN_WRITES,
  'bunkai_create_test_plan',
  'bunkai_duplicate_test_plan',
  'bunkai_attach_plans_to_milestone',
  'bunkai_milestones_readiness',
  'bunkai_test_json',
  'bunkai_list_activity',
];

describe('0174 archive and restore a Test Plan', () => {
  it('is additive and can be applied twice', () => {
    expect(code).not.toMatch(/\bdrop\b/i);
    expect(code).not.toMatch(/create function /);
    expect(code.match(/add column/g)).toHaveLength(2);
    expect(code.match(/add column if not exists/g)).toHaveLength(2);
  });

  it('archives and restores under a lock, after the access checks, and logs real changes only', () => {
    for (const [name, guard, action] of [
      ['bunkai_archive_test_plan', 'if v_archived_at is null then', 'test_plan.archived'],
      ['bunkai_restore_test_plan', 'if v_archived_at is not null then', 'test_plan.restored'],
    ]) {
      const source = body(name);
      expect(source).toContain('security definer\nset search_path = \'\'');
      expect(source).not.toContain('p_actor');
      expect(source).not.toMatch(/set (?:status|verdict|summary)/);
      expectOrder(source, [
        'bunkai_is_workspace_member',
        'bunkai_can_write_workspace',
        'for update;\n  if not public.bunkai_can_write_workspace',
        guard,
        'update public.test_plans',
        action,
        '\'changed\', v_changed',
      ]);
    }
  });

  it('lets signed-in users alone execute the two new functions', () => {
    for (const signature of ['public.bunkai_archive_test_plan(uuid)', 'public.bunkai_restore_test_plan(uuid)']) {
      expect(code).toContain(`revoke execute on function ${signature} from public, anon, service_role;`);
      expect(code).toContain(`grant execute on function ${signature} to authenticated;`);
      expect(code).toContain(`revoke all on function ${signature} from qa_inspector_ro;`);
    }
  });

  it('refuses every plan write on an archived plan, after the role check and before the status check', () => {
    for (const name of PLAN_WRITES) {
      expectOrder(body(name), [
        'for update;',
        'bunkai_is_workspace_member',
        'bunkai_can_write_workspace',
        'if v_archived_at is not null then\n    raise exception \'test_plan_archived\' using errcode = \'45607\'',
        'if v_status <> ',
      ]);
    }
  });

  it('locks the selected plans before an attach reads their archive state', () => {
    expectOrder(body('bunkai_attach_plans_to_milestone'), [
      'errcode = \'45505\'',
      'order by tp.id\n    for share;',
      'tp.archived_at is not null',
      'errcode = \'45607\'',
      'insert into public.milestone_plans',
    ]);
  });

  it('names the archived plan that holds a name on create, rename and duplicate', () => {
    for (const name of ['bunkai_create_test_plan', 'bunkai_update_test_plan', 'bunkai_duplicate_test_plan']) {
      expect(body(name)).toContain('using errcode = \'45608\', detail = v_archived_name;');
    }
  });

  it('keeps an archived plan a valid source of a duplicate', () => {
    expect(body('bunkai_duplicate_test_plan')).not.toContain('45607');
  });

  it('keeps every line of the definitions it restates, apart from the widened selects', () => {
    for (const name of RESTATED) {
      const next = new Set(lines(body(name)));
      const lost = lines(previousBody(name)).filter(line => !next.has(line));
      for (const line of lost) {
        expect({ name, line }).toEqual({ name, line: expect.stringMatching(/^(?:select workspace_id, |into v_workspace_id, |select jsonb_agg\(jsonb_build_object\('id', tp\.id)/) });
      }
    }
  });

  it('adds the archive time to the Milestone plan rows and to the plans of a Test', () => {
    expect(body('bunkai_milestones_readiness')).toContain('\'archived_at\', pp.archived_at');
    expect(body('bunkai_test_json')).toContain('\'status\', tp.status, \'archived_at\', tp.archived_at');
  });

  it('lists both events and every event the feed listed before', () => {
    const kinds = (source: string) => [...source.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map(match => match[1]);
    const before = new Set(kinds(previousBody('bunkai_list_activity')));
    const after = new Set(kinds(body('bunkai_list_activity')));
    expect([...before].filter(kind => !after.has(kind))).toEqual([]);
    expect([...after].filter(kind => !before.has(kind))).toEqual(['test_plan.archived', 'test_plan.restored']);
  });
});
