import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

const code = readFileSync(new URL('../../supabase/migrations/0173_test_plan_duplicate.sql', import.meta.url), 'utf8')
  .split('\n')
  .filter(line => !line.trim().startsWith('--'))
  .join('\n');

function expectOrder(texts: string[]) {
  const found = texts.map((text) => {
    const at = code.indexOf(text);
    expect({ text, found: at > -1 }).toEqual({ text, found: true });
    return at;
  });
  expect([...found].sort((a, b) => a - b)).toEqual(found);
}

describe('0173 bunkai_duplicate_test_plan', () => {
  it('is additive and can be applied twice', () => {
    expect(code).not.toMatch(/\bdrop\b/i);
    expect(code).not.toMatch(/\b(?:alter|create) table\b/i);
    expect(code).not.toMatch(/create function /);
  });

  it('takes the actor from the session, never from a parameter', () => {
    expect(code).not.toContain('p_actor');
    expect(code).toContain('security definer\nset search_path = \'\'');
  });

  it('refuses before it writes and logs last', () => {
    expectOrder([
      'for share;\n  if v_source.id is null or not public.bunkai_is_workspace_member(v_source.workspace_id)',
      'errcode = \'P0002\'',
      'errcode = \'42501\'',
      'errcode = \'45600\'',
      'errcode = \'45601\'',
      'errcode = \'45602\'',
      'order by t.id\n    for share',
      'insert into public.test_plans',
      'insert into public.test_plan_tests',
      'insert into public.activity_log',
      'return jsonb_build_object',
    ]);
  });

  it('never writes to the source plan, its closure record or a Milestone', () => {
    expect(code).not.toMatch(/\b(?:update|delete from) public\./);
    expect(code).not.toMatch(/verdict|summary|progress_snapshot|closed_|milestone/);
  });

  it('copies active Tests only, in the source order with an increasing created_at', () => {
    expect(code).toContain('row_number() over (order by m.created_at, m.id)');
    expect(code).toContain('v_row.created_at + s.position * interval \'1 microsecond\'');
    expect(code).toContain('t.archived_at is null');
  });

  it('is executable by signed-in users only', () => {
    const signature = 'public.bunkai_duplicate_test_plan(uuid, text, text, text)';
    expect(code).toContain(`revoke execute on function ${signature} from public, anon;`);
    expect(code).toContain(`grant execute on function ${signature} to authenticated;`);
    expect(code).toContain(`revoke all on function ${signature} from qa_inspector_ro;`);
  });
});
