import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

function withoutComments(text: string): string {
  return text
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .map(line => line.replace(/\s--.*$/, ''))
    .join('\n');
}

const file = '0162_qa_failpoints_test_bulk_edit_and_story_traceability.sql';
const raw = readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8');
const code = withoutComments(raw);
const read = (name: string) => withoutComments(readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8'));

const functionBody = (text: string, name: string) => {
  const start = text.indexOf(`create or replace function public.${name}(`);
  return text.slice(start, text.indexOf('$$;', start));
};

describe('0162 QA failpoints for Test bulk edit and story traceability', () => {
  it('documents both names with their arm and disarm statements in the header', () => {
    for (const name of ['test_bulk_edit.before_event', 'test_bulk_edit.before_event:<test-id>', 'story_traceability.read']) {
      expect(raw).toContain(`values ('${name}', '<workspace-id>')`);
      expect(raw).toContain(`where name = '${name}' and workspace_id = '<workspace-id>'`);
    }
  });

  it('fails every Test or only the suffixed Test, and keeps the older names', () => {
    const body = functionBody(code, 'bunkai_bulk_edit_test_tags');
    expect(body).toContain('\'test_bulk_edit.before_event\'');
    expect(body).toContain('\'test_bulk_edit.before_event:\' || v_test.id::text');
    expect(body).toContain('\'test_bulk_tags.before_event:\' || v_test.id::text');
    expect(body).toMatch(/f\.workspace_id = p_workspace_id/);
  });

  it('reads the Test failpoint only on a real write, inside the per-Test subtransaction', () => {
    const body = functionBody(code, 'bunkai_bulk_edit_test_tags');
    const realWrite = body.indexOf('if not p_dry_run then');
    const failpoint = body.indexOf('test_bulk_edit.before_event');
    const handler = body.indexOf('when others then');
    expect(realWrite).toBeGreaterThan(-1);
    expect(failpoint).toBeGreaterThan(realWrite);
    expect(handler).toBeGreaterThan(failpoint);
    expect(body).toMatch(/v_reason := 'write_failed'/);
  });

  it('changes nothing else in the bulk function against 0139', () => {
    const previous = functionBody(read('0139_test_bulk_edit_tags.sql'), 'bunkai_bulk_edit_test_tags');
    const next = functionBody(code, 'bunkai_bulk_edit_test_tags');
    const added = `
                 where f.name in (
                         'test_bulk_tags.before_event', 'test_bulk_tags.before_event:' || v_test.id::text,
                         'test_bulk_edit.before_event', 'test_bulk_edit.before_event:' || v_test.id::text
                       )`;
    const original = `
                 where f.name in ('test_bulk_tags.before_event', 'test_bulk_tags.before_event:' || v_test.id::text)`;
    expect(next).toBe(previous.replace(original, added));
  });

  it('raises test_failpoint after the read-membership check of the traceability report', () => {
    const body = functionBody(code, 'bunkai_report_story_traceability');
    const membership = body.indexOf('bunkai_assert_actor_can_read_workspace');
    const failpoint = body.indexOf('f.name = \'story_traceability.read\'');
    expect(membership).toBeGreaterThan(-1);
    expect(failpoint).toBeGreaterThan(membership);
    expect(body).toMatch(/f\.workspace_id = v_workspace_id[\s\S]*raise exception 'test_failpoint' using errcode = 'P0001'/);
  });

  it('changes nothing else in the traceability report against 0134', () => {
    const previous = functionBody(read('0134_test_archive_restore.sql'), 'bunkai_report_story_traceability');
    const next = functionBody(code, 'bunkai_report_story_traceability');
    const anchor = '  perform public.bunkai_assert_actor_can_read_workspace(p_actor_user_id, v_workspace_id);\n';
    const inserted = `
  if exists (
    select 1 from public.bunkai_test_failpoints f
     where f.name = 'story_traceability.read'
       and f.workspace_id = v_workspace_id
  ) then
    raise exception 'test_failpoint' using errcode = 'P0001';
  end if;
`;
    expect(next).toBe(previous.replace(anchor, anchor + inserted));
  });

  it('adds no privilege: no grant, no table change, no drop', () => {
    expect(code).not.toMatch(/\bgrant\b/i);
    expect(code).not.toMatch(/\bdrop\b/i);
    expect(code).not.toMatch(/\b(create|alter) table\b/i);
  });
});
