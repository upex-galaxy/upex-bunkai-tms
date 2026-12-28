import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

const raw = readFileSync(new URL('../../supabase/migrations/0164_saved_views_test_runs.sql', import.meta.url), 'utf8');
const code = raw.split('\n').filter(line => !line.trim().startsWith('--')).join('\n');

describe('0164 saved views on Test Runs', () => {
  it('replaces the surface rule in a way that can be applied twice', () => {
    const drop = code.indexOf('drop constraint if exists user_view_state_view_kind_check');
    const add = code.indexOf('add constraint user_view_state_view_kind_check');
    expect(drop).toBeGreaterThan(-1);
    expect(add).toBeGreaterThan(drop);
  });

  it('allows Test Runs and keeps the four surfaces that already have views', () => {
    const allowed = code.match(/check \(view_kind in \(([^)]+)\)\)/)?.[1] ?? '';
    expect(allowed.split(',').map(value => value.trim().replaceAll('\'', '')).sort()).toEqual(['bugs', 'run_history', 'test_runs', 'traceability', 'workbench']);
  });

  it('never touches stored rows', () => {
    expect(code).not.toMatch(/\b(?:delete|update|truncate|insert)\b/i);
  });
});
