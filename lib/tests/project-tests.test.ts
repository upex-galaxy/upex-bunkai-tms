import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'bun:test';
import { fetchArchivedProjectTests, loadProjectTests } from './project-tests';

const SCOPE = { workspaceId: 'ws-1', projectId: 'p-1' };
const DIEGO = '11111111-1111-4111-8111-111111111111';
const GONE = '22222222-2222-4222-8222-222222222222';

interface Row {
  id: string
  title: string
  created_at: string
  tags: string[]
  automation_status: string
  archived_at: string | null
  archived_by: string | null
  test_steps: { atcs: { project_id: string } | null }[]
}

function row(id: string, over: Partial<Row> = {}, chain: (string | null)[] = ['p-1']): Row {
  return {
    id,
    title: `Test ${id}`,
    created_at: '2026-11-01T10:00:00+00:00',
    tags: ['smoke'],
    automation_status: 'manual-only',
    archived_at: null,
    archived_by: null,
    test_steps: chain.map(projectId => ({ atcs: projectId === null ? null : { project_id: projectId } })),
    ...over,
  };
}

function fakeDb(rows: Row[], options: { actors?: { user_id: string, email: string | null }[], actorsError?: boolean, failAt?: number } = {}) {
  const ops: unknown[][] = [];
  const builder = {
    select: (...args: unknown[]) => { ops.push(['select', ...args]); return builder; },
    eq: (...args: unknown[]) => { ops.push(['eq', ...args]); return builder; },
    is: (...args: unknown[]) => { ops.push(['is', ...args]); return builder; },
    not: (...args: unknown[]) => { ops.push(['not', ...args]); return builder; },
    order: (...args: unknown[]) => { ops.push(['order', ...args]); return builder; },
    range: async (from: number, to: number) => {
      ops.push(['range', from, to]);
      return options.failAt === from
        ? { data: null, error: { message: 'page failed' } }
        : { data: rows.slice(from, to + 1), error: null };
    },
  };
  const db = {
    from: (table: string) => { ops.push(['from', table]); return builder; },
    rpc: async (name: string) => {
      ops.push(['rpc', name]);
      return options.actorsError ? { data: null, error: { message: 'no' } } : { data: options.actors ?? [], error: null };
    },
  };
  return { ops, db: db as unknown as SupabaseClient<Database> };
}

const named = (ops: unknown[][], name: string) => ops.filter(op => op[0] === name);

describe('BK-3308 — loadProjectTests, the API read', () => {
  it('without the opt-in asks for active Tests only and carries neither archive field', async () => {
    const { ops, db } = fakeDb([row('a')]);
    const tests = await loadProjectTests(db, SCOPE, false);
    expect(named(ops, 'is')).toEqual([['is', 'archived_at', null]]);
    expect(tests).toEqual([{ id: 'a', title: 'Test a', created_at: '2026-11-01T10:00:00+00:00', step_count: 1, tags: ['smoke'], automation_status: 'manual-only' }]);
  });

  it('with the opt-in returns active and archived Tests, each with who and when', async () => {
    const { ops, db } = fakeDb([row('a'), row('b', { archived_at: '2026-12-01T00:00:00+00:00', archived_by: DIEGO })]);
    const tests = await loadProjectTests(db, SCOPE, true);
    expect(named(ops, 'is')).toEqual([]);
    expect(named(ops, 'not')).toEqual([]);
    expect(named(ops, 'eq')).toEqual([['eq', 'workspace_id', 'ws-1']]);
    expect(tests.map(t => [t.id, t.archived_at, t.archived_by])).toEqual([
      ['a', null, null],
      ['b', '2026-12-01T00:00:00+00:00', DIEGO],
    ]);
  });

  it('keeps out a Test of another Project, one that spans two and one it cannot fully read', async () => {
    const rows = [row('in'), row('other', {}, ['p-2']), row('spans', {}, ['p-1', 'p-2']), row('hidden', {}, ['p-1', null]), row('empty', {}, [])];
    for (const includeArchived of [false, true]) {
      expect((await loadProjectTests(fakeDb(rows).db, SCOPE, includeArchived)).map(t => t.id)).toEqual(['in']);
    }
  });
});

describe('BK-3308 — fetchArchivedProjectTests, the Archived view', () => {
  it('asks for archived rows only, newest archive first with an id tie-break', async () => {
    const { ops, db } = fakeDb([]);
    expect(await fetchArchivedProjectTests(db, SCOPE)).toEqual([]);
    expect(named(ops, 'eq')).toEqual([['eq', 'workspace_id', 'ws-1']]);
    expect(named(ops, 'not')).toEqual([['not', 'archived_at', 'is', null]]);
    expect(named(ops, 'order')).toEqual([
      ['order', 'archived_at', { ascending: false }],
      ['order', 'id', { ascending: false }],
    ]);
  });

  it('names who archived each Test and falls back to Unknown', async () => {
    const at = '2026-12-01T00:00:00+00:00';
    const rows = [row('known', { archived_at: at, archived_by: DIEGO }), row('left', { archived_at: at, archived_by: GONE }), row('deleted', { archived_at: at })];
    const { db } = fakeDb(rows, { actors: [{ user_id: DIEGO, email: 'diego@example.test' }] });
    const listed = await fetchArchivedProjectTests(db, SCOPE);
    expect(listed.map(t => [t.id, t.archivedAt, t.archivedByLabel])).toEqual([
      ['known', at, 'diego@example.test'],
      ['left', at, 'Unknown'],
      ['deleted', at, 'Unknown'],
    ]);
  });

  it('still lists the Tests when the people cannot be resolved', async () => {
    const { db } = fakeDb([row('a', { archived_at: '2026-12-01T00:00:00+00:00', archived_by: DIEGO })], { actorsError: true });
    expect((await fetchArchivedProjectTests(db, SCOPE)).map(t => t.archivedByLabel)).toEqual(['Unknown']);
  });

  it('lists all 1001 archived Tests, past the 1000-row cap', async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => row(String(i), { archived_at: '2026-12-01T00:00:00+00:00' }));
    expect(await fetchArchivedProjectTests(fakeDb(rows).db, SCOPE)).toHaveLength(1001);
  });

  it('keeps out another Project and a chain that spans two', async () => {
    const at = { archived_at: '2026-12-01T00:00:00+00:00' };
    const rows = [row('in', at), row('other', at, ['p-2']), row('spans', at, ['p-1', 'p-2'])];
    expect((await fetchArchivedProjectTests(fakeDb(rows).db, SCOPE)).map(t => t.id)).toEqual(['in']);
  });

  it('fails loudly when a page fails, never a partial list', async () => {
    const rows = Array.from({ length: 1500 }, (_, i) => row(String(i), { archived_at: '2026-12-01T00:00:00+00:00' }));
    let message = '';
    await fetchArchivedProjectTests(fakeDb(rows, { failAt: 1000 }).db, SCOPE).catch((error: Error) => { message = error.message; });
    expect(message).toBe('page failed');
  });
});
