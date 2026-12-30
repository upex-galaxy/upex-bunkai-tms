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

describe('BK-3619: the live bunkai_mark_run_step', () => {
  const sql = latest('bunkai_mark_run_step');
  const lock = sql.indexOf('for update');
  const read = sql.search(/select status, note, evidence_url\s+into v_previous_status, v_previous_note, v_previous_evid/);

  it('reads the stored result in a statement that starts after the run is locked', () => {
    expect(lock).toBeGreaterThan(-1);
    expect(read).toBeGreaterThan(lock);
    expect(sql.slice(0, lock)).not.toContain('v_previous_status,');
  });

  it('decides the conflict after that read and before the write', () => {
    const conflict = sql.indexOf('errcode = \'45239\'');
    expect(conflict).toBeGreaterThan(read);
    expect(sql.indexOf('update public.run_steps')).toBeGreaterThan(conflict);
  });
});
