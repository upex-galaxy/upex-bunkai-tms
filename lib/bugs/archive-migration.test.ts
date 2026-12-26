import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

const raw = readFileSync(new URL('../../supabase/migrations/0163_bug_archive_restore.sql', import.meta.url), 'utf8');
const code = raw.split('\n').filter(line => !line.trim().startsWith('--')).join('\n');

function body(name: string): string {
  const start = code.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = code.indexOf('$$', start);
  return code.slice(start, code.indexOf('$$;', open + 2));
}

describe('0163 archive state', () => {
  it('is additive and safe to re-apply', () => {
    expect(code).toContain('add column if not exists archived_at timestamptz');
    expect(code).toContain('add column if not exists archived_by uuid references auth.users(id) on delete set null');
    expect(code).toContain('create index if not exists bugs_workspace_archived_idx');
    expect(code).not.toMatch(/create function /);
  });
});

describe('0163 archive and restore', () => {
  for (const [name, action, change] of [
    ['bunkai_archive_bug', 'bug.archived', 'if v_archived_at is null then'],
    ['bunkai_restore_bug', 'bug.restored', 'if v_archived_at is not null then'],
  ] as const) {
    it(`${name} checks membership, role and the read-only Project before it writes once`, () => {
      const sql = body(name);
      const order = ['bug_not_found', 'forbidden', 'project_read_only', 'for no key update', change, 'update public.bugs', 'insert into public.activity_log'].map(text => sql.indexOf(text));
      expect(order.every(index => index > -1)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      expect(sql.split('insert into public.activity_log')).toHaveLength(2);
      expect(sql).toContain(`'${action}'`);
    });

    it(`${name} touches only the archive columns`, () => {
      const sql = body(name);
      const update = sql.slice(sql.indexOf('update public.bugs'), sql.indexOf('insert into public.activity_log'));
      expect(update).not.toMatch(/status|severity|assignee_user_id|sync_|content_version/);
    });

    it(`${name} is callable by a signed-in user and never by the read-only QA role`, () => {
      expect(code).toContain(`revoke execute on function public.${name}(uuid) from public, anon, service_role;`);
      expect(code).toContain(`grant execute on function public.${name}(uuid) to authenticated;`);
      expect(code).toContain(`revoke all on function public.${name}(uuid) from qa_inspector_ro;`);
    });
  }

  it('keeps the member-removal unassign internal', () => {
    expect(code).toContain('revoke execute on function public.bunkai_unassign_archived_bug(uuid) from public, anon, authenticated, service_role;');
    expect(code).toContain('revoke all on function public.bunkai_unassign_archived_bug(uuid) from qa_inspector_ro;');
    expect(code).toContain('revoke all on function public.bunkai_unassign_archived_bug(uuid) from qa_inspector_rw;');
    for (const name of ['bunkai_remove_workspace_member', 'bunkai_change_workspace_member_role']) {
      expect(body(name)).toMatch(/if v_bug_archived then\s+perform public\.bunkai_unassign_archived_bug\(v_bug_id\);\s+else\s+perform public\.bunkai_assign_bug\(v_bug_id, null\);/);
    }
  });
});

describe('0163 read-only guard', () => {
  for (const name of ['bunkai_assign_bug', 'bunkai_transition_bug_status', 'bunkai_correct_bug']) {
    it(`${name} refuses an archived defect with 45321 after the row lock and the role check`, () => {
      const sql = body(name);
      const guard = sql.lastIndexOf('raise exception \'bug_archived\' using errcode = \'45321\'');
      expect(guard).toBeGreaterThan(sql.lastIndexOf('for update'));
      expect(guard).toBeGreaterThan(sql.indexOf('errcode = \'42501\''));
      expect(guard).toBeLessThan(sql.indexOf('update public.bugs'));
    });
  }

  it('bulk edit refuses the archived row alone, in the preview and in the write', () => {
    const sql = body('bunkai_bulk_edit_bugs');
    expect(sql.split('b.assignee_user_id, b.archived_at')).toHaveLength(3);
    expect(sql).toMatch(/if v_bug\.archived_at is not null then\s+v_outcome := 'refused';\s+v_reason := 'bug_archived';/);
  });
});

describe('0163 reads', () => {
  it('leaves no overload behind the replaced list functions and gives the new parameter a default', () => {
    for (const [dropped, parameter] of [
      ['bunkai_list_bugs(uuid, uuid, text[], text[], int, text, timestamptz, uuid)', 'p_include_archived  boolean default false'],
      ['bunkai_list_project_bugs(uuid, uuid)', 'p_include_archived boolean default false'],
      ['bunkai_list_workspace_bugs(uuid, uuid, text[], text[], int, text, timestamptz, uuid)', 'p_archived_only     boolean default false'],
    ]) {
      const drop = code.indexOf(`drop function if exists public.${dropped};`);
      expect(drop).toBeGreaterThan(-1);
      expect(code.indexOf(parameter, drop)).toBeGreaterThan(drop);
    }
  });

  it('drops archived defects from the heatmap, search, traceability and the email digest', () => {
    for (const name of ['bunkai_report_project_defect_heatmap', 'bunkai_search_workspace', 'bunkai_report_story_traceability', 'bunkai_notification_digest_candidates']) {
      expect(body(name)).toContain('and b.archived_at is null');
    }
  });

  it('never counts nor queues an archived defect for the tracker', () => {
    expect(body('bunkai_upsert_project_tracker_settings').split('and b.archived_at is null')).toHaveLength(3);
  });

  it('puts both actions in the activity feed', () => {
    const sql = body('bunkai_list_activity');
    expect(sql).toContain('\'bug.archived\', \'bug.restored\'');
    expect(sql).toContain('when \'bug.restored\' then');
  });
});
