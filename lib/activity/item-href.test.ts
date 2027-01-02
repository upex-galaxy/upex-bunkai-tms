import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'bun:test';
import { isLinkableActivityEntity } from './constants';
import {
  activityItemKey,
  buildActivityItemHref,
  resolveActivityItemHrefs,
} from './item-href';

const WS = '00000000-0000-4000-8000-0000000000a1';
const PROJECT_A = '00000000-0000-4000-8000-0000000000b1';
const PROJECT_B = '00000000-0000-4000-8000-0000000000b2';
const ATC = '00000000-0000-4000-8000-0000000000c1';
const BUG = '00000000-0000-4000-8000-0000000000c2';
const RUN = '00000000-0000-4000-8000-0000000000c3';
const MILESTONE = '00000000-0000-4000-8000-0000000000c4';
const PLAN = 'abababab-abab-4bab-8bab-abababababab';
const TEST = '00000000-0000-4000-8000-0000000000c5';
const GONE = '00000000-0000-4000-8000-0000000000c9';

interface Call { table: string, filters: Array<[string, unknown]> }
type Fixtures = Record<string, { data: unknown[] | null, error: { message: string } | null }>;

function fakeDb(fixtures: Fixtures, calls: Call[] = []): SupabaseClient<Database> {
  return {
    from(table: string) {
      const call: Call = { table, filters: [] };
      calls.push(call);
      const chain = {
        select: () => chain,
        eq: (column: string, value: unknown) => { call.filters.push([column, value]); return chain; },
        in: (column: string, value: unknown) => { call.filters.push([column, value]); return chain; },
        then: (resolve: (value: unknown) => void) => resolve(fixtures[table] ?? { data: [], error: null }),
      };
      return chain;
    },
  } as unknown as SupabaseClient<Database>;
}

const FIXTURES: Fixtures = {
  atcs: { data: [{ id: ATC, project_id: PROJECT_A }], error: null },
  bugs: { data: [{ id: BUG, project_id: PROJECT_A }], error: null },
  runs: { data: [{ id: RUN, project_id: PROJECT_B }], error: null },
  milestones: { data: [{ id: MILESTONE, project_id: PROJECT_A }], error: null },
  test_plans: { data: [{ id: PLAN, project_id: PROJECT_A }], error: null },
  test_steps: {
    data: [
      { test_id: TEST, atcs: { project_id: PROJECT_A } },
      { test_id: TEST, atcs: { project_id: PROJECT_A } },
    ],
    error: null,
  },
  projects: {
    data: [{ id: PROJECT_A, slug: 'checkout' }, { id: PROJECT_B, slug: 'payments' }],
    error: null,
  },
};

describe('isLinkableActivityEntity', () => {
  it('accepts the six kinds that have a page and nothing else', () => {
    for (const type of ['atc', 'test', 'run', 'bug', 'milestone', 'test_plan']) {
      expect(isLinkableActivityEntity(type)).toBe(true);
    }
    for (const type of ['module', 'workspace_member', 'workspace', 'workspace_jira_connection', '']) {
      expect(isLinkableActivityEntity(type)).toBe(false);
    }
  });
});

describe('buildActivityItemHref', () => {
  it('builds the page of each kind under its Project', () => {
    const base = { entityId: ATC, projectSlug: 'checkout' };
    expect(buildActivityItemHref({ ...base, entityType: 'atc' })).toBe(`/projects/checkout/atcs/${ATC}`);
    expect(buildActivityItemHref({ ...base, entityType: 'test' })).toBe(`/projects/checkout/tests/${ATC}`);
    expect(buildActivityItemHref({ ...base, entityType: 'run' })).toBe(`/projects/checkout/runs/${ATC}`);
    expect(buildActivityItemHref({ ...base, entityType: 'bug' })).toBe(`/projects/checkout/bugs/${ATC}`);
    expect(buildActivityItemHref({ ...base, entityType: 'milestone' })).toBe(`/projects/checkout/milestones/${ATC}`);
    expect(buildActivityItemHref({ ...base, entityType: 'test_plan' })).toBe(`/projects/checkout/plans/${ATC}`);
  });
});

describe('resolveActivityItemHrefs', () => {
  it('resolves every kind of a page together, one read per kind plus one for the Projects', async () => {
    const calls: Call[] = [];
    const hrefs = await resolveActivityItemHrefs(fakeDb(FIXTURES, calls), {
      workspaceId: WS,
      refs: [
        { entityType: 'atc', entityId: ATC },
        { entityType: 'atc', entityId: ATC },
        { entityType: 'bug', entityId: BUG },
        { entityType: 'run', entityId: RUN },
        { entityType: 'milestone', entityId: MILESTONE },
        { entityType: 'test_plan', entityId: PLAN },
        { entityType: 'test', entityId: TEST },
      ],
    });

    expect(hrefs.get(activityItemKey('atc', ATC))).toBe(`/projects/checkout/atcs/${ATC}`);
    expect(hrefs.get(activityItemKey('bug', BUG))).toBe(`/projects/checkout/bugs/${BUG}`);
    expect(hrefs.get(activityItemKey('run', RUN))).toBe(`/projects/payments/runs/${RUN}`);
    expect(hrefs.get(activityItemKey('milestone', MILESTONE))).toBe(`/projects/checkout/milestones/${MILESTONE}`);
    expect(hrefs.get(activityItemKey('test_plan', PLAN))).toBe(`/projects/checkout/plans/${PLAN}`);
    expect(hrefs.get(activityItemKey('test', TEST))).toBe(`/projects/checkout/tests/${TEST}`);
    expect(calls.map(call => call.table).sort()).toEqual(['atcs', 'bugs', 'milestones', 'projects', 'runs', 'test_plans', 'test_steps']);
  });

  it('reads each id once however many entries name it', async () => {
    const calls: Call[] = [];
    await resolveActivityItemHrefs(fakeDb(FIXTURES, calls), {
      workspaceId: WS,
      refs: [{ entityType: 'atc', entityId: ATC }, { entityType: 'atc', entityId: ATC }],
    });
    expect(calls.find(call => call.table === 'atcs')?.filters).toEqual([['id', [ATC]]]);
  });

  it('keeps the Project read inside the workspace', async () => {
    const calls: Call[] = [];
    await resolveActivityItemHrefs(fakeDb(FIXTURES, calls), {
      workspaceId: WS,
      refs: [{ entityType: 'atc', entityId: ATC }],
    });
    expect(calls.find(call => call.table === 'projects')?.filters).toContainEqual(['workspace_id', WS]);
  });

  it('answers no address for an item that no longer exists', async () => {
    const hrefs = await resolveActivityItemHrefs(fakeDb(FIXTURES), {
      workspaceId: WS,
      refs: [{ entityType: 'bug', entityId: GONE }],
    });
    expect(hrefs.size).toBe(0);
  });

  it('answers no address for an item whose Project is not in this workspace', async () => {
    const hrefs = await resolveActivityItemHrefs(fakeDb({ ...FIXTURES, projects: { data: [], error: null } }), {
      workspaceId: WS,
      refs: [{ entityType: 'atc', entityId: ATC }],
    });
    expect(hrefs.size).toBe(0);
  });

  it('answers no address for a Test whose chain spans two Projects, is empty or hides an ATC', async () => {
    for (const steps of [
      [{ test_id: TEST, atcs: { project_id: PROJECT_A } }, { test_id: TEST, atcs: { project_id: PROJECT_B } }],
      [],
      [{ test_id: TEST, atcs: null }],
    ]) {
      const hrefs = await resolveActivityItemHrefs(fakeDb({ ...FIXTURES, test_steps: { data: steps, error: null } }), {
        workspaceId: WS,
        refs: [{ entityType: 'test', entityId: TEST }],
      });
      expect(hrefs.size).toBe(0);
    }
  });

  it('never reads for kinds without a page, a missing id or an empty page', async () => {
    const calls: Call[] = [];
    const hrefs = await resolveActivityItemHrefs(fakeDb(FIXTURES, calls), {
      workspaceId: WS,
      refs: [
        { entityType: 'module', entityId: ATC },
        { entityType: 'workspace_member', entityId: BUG },
        { entityType: 'bug', entityId: null },
      ],
    });
    expect(hrefs.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('fails the read when a lookup fails, instead of answering a false "no longer available"', async () => {
    const db = fakeDb({ ...FIXTURES, runs: { data: null, error: { message: 'boom' } } });
    const failure = await resolveActivityItemHrefs(db, {
      workspaceId: WS,
      refs: [{ entityType: 'run', entityId: RUN }],
    }).then(() => null, (error: unknown) => error);
    expect((failure as Error).message).toBe('boom');
  });
});
