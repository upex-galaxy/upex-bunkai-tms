import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

const dir = new URL('../../supabase/migrations/', import.meta.url);

function latest(name: string): string {
  const header = `create or replace function public.${name}(`;
  const sql = readdirSync(dir)
    .filter(file => file.endsWith('.sql'))
    .sort()
    .map(file => readFileSync(new URL(file, dir), 'utf8'))
    .filter(text => text.includes(header))
    .at(-1)!;
  const start = sql.indexOf(header);
  return sql
    .slice(start, sql.indexOf('\n$$;', start))
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');
}

describe('BK-3622: a run of another workspace answers as an unknown run', () => {
  for (const [name, unknown] of [
    ['bunkai_mark_run_step', 'run_step_not_found'],
    ['bunkai_finish_run', 'run_not_found'],
    ['bunkai_abort_run', 'run_not_found'],
  ]) {
    it(`${name} hides the run from a non-member before it locks it`, () => {
      const sql = latest(name);
      const beforeLock = sql.slice(0, sql.indexOf('for update'));
      expect(beforeLock).toContain('join public.workspace_members wm on wm.workspace_id = r.workspace_id');
      expect(beforeLock).toContain('and wm.user_id = p_actor_user_id\n');
      expect(beforeLock).toContain('and wm.status = \'active\'');
      expect(beforeLock).toContain(`raise exception '${unknown}' using errcode = 'P0002'`);
    });

    it(`${name} answers an outsider and an unknown run with one message, and still refuses a viewer`, () => {
      const sql = latest(name);
      const messages = [...sql.matchAll(/raise exception '(\w+)' using errcode = 'P0002'/g)].map(match => match[1]);
      expect(messages).toEqual([unknown, unknown]);
      expect(sql).toContain('perform public.bunkai_assert_actor_can_write_workspace(p_actor_user_id, v_workspace_id)');
    });
  }
});
