import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { countOpenBugs } from '@lib/home/open-bugs';
import { describe, expect, test } from 'bun:test';

interface CountQuery {
  select: () => CountQuery
  eq: () => CountQuery
  in: () => CountQuery
  is: (column: string, value: unknown) => CountQuery
}

function fakeDb(filters: [string, unknown][][]): SupabaseClient<Database> {
  return {
    from: () => {
      const applied: [string, unknown][] = [];
      filters.push(applied);
      const query: CountQuery = Object.assign(Promise.resolve({ count: 1, error: null }), {
        select: () => query,
        eq: () => query,
        in: () => query,
        is: (column: string, value: unknown) => {
          applied.push([column, value]);
          return query;
        },
      });
      return query;
    },
  } as unknown as SupabaseClient<Database>;
}

describe('countOpenBugs', () => {
  test('leaves archived defects and defects on archived modules out of every severity count (BK-3309 AC-04)', async () => {
    const filters: [string, unknown][][] = [];
    await countOpenBugs(fakeDb(filters), { workspaceId: 'w1' });
    expect(filters).toHaveLength(4);
    for (const applied of filters) {
      expect(applied).toEqual([['archived_at', null], ['modules.archived_at', null]]);
    }
  });
});
