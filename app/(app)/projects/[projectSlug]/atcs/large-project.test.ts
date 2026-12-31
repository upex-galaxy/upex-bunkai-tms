import type { Database } from '@lib/types/supabase';
import { createClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, mock } from 'bun:test';

type Row = Record<string, unknown>;
interface Failure { table: string, column?: string }

const GATEWAY_ADDRESS_LIMIT = 24_000;
const MAX_ROWS = 1000;
const CONTROL_PARAMS = new Set(['select', 'order', 'limit', 'offset']);

const uuid = (kind: number, index: number) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(index).padStart(12, '0')}`;

const state: { tables: Record<string, Row[]>, failure: Failure | null } = { tables: {}, failure: null };

function matches(row: Row, column: string, filter: string): boolean {
  const value = row[column] ?? null;
  if (filter.startsWith('eq.')) { return String(value) === filter.slice(3); }
  if (filter === 'is.null') { return value === null; }
  if (filter.startsWith('in.(')) { return filter.slice(4, -1).split(',').includes(String(value)); }
  throw new Error(`the fake gateway does not know the filter ${column}=${filter}`);
}

function sortRows(rows: Row[], order: string | null): Row[] {
  const columns = (order ?? '').split(',').filter(Boolean).map(part => part.split('.')[0]);
  return [...rows].sort((a, b) => {
    for (const column of columns) {
      const [x, y] = [a[column] as string | number, b[column] as string | number];
      if (x !== y) { return x < y ? -1 : 1; }
    }
    return 0;
  });
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function gateway(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname.includes('/rpc/')) { return json([]); }
  if (url.href.length > GATEWAY_ADDRESS_LIMIT) { return json({ message: 'Bad Request' }, 400); }

  const table = url.pathname.split('/').at(-1) ?? '';
  const { failure } = state;
  if (failure?.table === table && (failure.column === undefined || url.searchParams.has(failure.column))) {
    return json({ message: `${table} could not be read` }, 400);
  }
  const filters = [...url.searchParams].filter(([name]) => !CONTROL_PARAMS.has(name));
  const found = (state.tables[table] ?? []).filter(row => filters.every(([column, filter]) => matches(row, column, filter)));
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Math.min(Number(url.searchParams.get('limit') ?? MAX_ROWS), MAX_ROWS);
  return json(sortRows(found, url.searchParams.get('order')).slice(offset, offset + limit));
}

const client = createClient<Database>('http://gateway.test', 'test-key', {
  global: { fetch: gateway as typeof fetch },
  auth: { persistSession: false, autoRefreshToken: false },
});
const pageClient = {
  from: client.from.bind(client),
  rpc: client.rpc.bind(client),
  auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
};

void mock.module('@lib/supabase/server', () => ({ createClient: async () => pageClient }));
void mock.module('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));

const { default: AtcEditorPage } = await import('./[atcId]/page');
const { default: NewAtcPage } = await import('./new/page');

interface EditorProps {
  modules: { id: string }[]
  stories: { id: string }[]
  storyAcs: Record<string, { id: string }[]>
  initialAcIds: string[]
  initialStoryId: string | null
  initialModuleId: string | null
  acs: { id: string }[]
}

const moduleId = (index: number) => uuid(1, index);
const storyId = (index: number) => uuid(2, index);
const criterionId = (story: number, position: number) => uuid(3, story * 10 + position);
const ATC_ID = uuid(4, 1);
const LAST_STORY = 60;

function seedProject({ modules, stories }: { modules: number, stories: number }) {
  state.failure = null;
  state.tables = {
    workspaces: [{ id: 'workspace-1', created_at: '1' }],
    projects: [{ id: 'project-1', slug: 'storefront', workspace_id: 'workspace-1' }],
    modules: Array.from({ length: modules }, (_, i) => ({
      id: moduleId(i),
      project_id: 'project-1',
      name: `Module ${i}`,
      path: `module-${String(modules - i).padStart(5, '0')}`,
      position: i,
      archived_at: null,
    })),
    user_stories: Array.from({ length: stories }, (_, i) => ({
      id: storyId(i),
      module_id: moduleId((i * 7) % modules),
      title: `Story ${i}`,
      created_at: `2026-01-01T00:00:00.${String(i).padStart(6, '0')}+00:00`,
      archived_at: null,
    })),
    acceptance_criteria: Array.from({ length: stories }, (_, i) => [2, 1].map(position => ({
      id: criterionId(i, position),
      user_story_id: storyId(i),
      position,
      archived_at: null,
    }))).flat(),
    atcs: [{ id: ATC_ID, project_id: 'project-1', module_id: moduleId((LAST_STORY * 7) % modules), user_story_id: storyId(LAST_STORY), archived_at: null, archived_by: null, status: 'unrun' }],
    atc_acceptance_criteria: [1, 2].map(position => ({ atc_id: ATC_ID, acceptance_criterion_id: criterionId(LAST_STORY, position) })),
    atc_steps: [],
    atc_assertions: [],
    test_steps: [],
  };
}

async function openEditor(): Promise<EditorProps> {
  const element = await AtcEditorPage({ params: Promise.resolve({ projectSlug: 'storefront', atcId: ATC_ID }) });
  return element.props as unknown as EditorProps;
}

async function openNewAtc(searchParams: { story?: string, ac?: string } = {}): Promise<EditorProps> {
  const element = await NewAtcPage({ params: Promise.resolve({ projectSlug: 'storefront' }), searchParams: Promise.resolve(searchParams) });
  return element.props as unknown as EditorProps;
}

const failureOf = async (page: Promise<unknown>) => page.then(() => 'the page rendered', (error: Error) => error.message);
const criteriaOf = (props: EditorProps, story: number) => (props.storyAcs[storyId(story)] ?? []).map(ac => ac.id);
const bothCriteria = (story: number) => [criterionId(story, 1), criterionId(story, 2)];

describe('ATC pages in a large Project (BK-3695)', () => {
  beforeEach(() => { seedProject({ modules: 244, stories: 61 }); });

  for (const size of [{ modules: 244, stories: 61 }, { modules: 610, stories: 61 }, { modules: 640, stories: 61 }, { modules: 247, stories: 640 }, { modules: 1200, stories: 1100 }]) {
    it(`the editor shows the Story and its criteria with ${size.modules} Modules and ${size.stories} Stories`, async () => {
      seedProject(size);
      const props = await openEditor();

      expect(props.stories).toHaveLength(size.stories);
      expect(criteriaOf(props, LAST_STORY)).toEqual(bothCriteria(LAST_STORY));
      expect([...props.initialAcIds].sort()).toEqual(bothCriteria(LAST_STORY));
    });

    it(`New ATC lists every Module, Story and criterion with ${size.modules} Modules and ${size.stories} Stories`, async () => {
      seedProject(size);
      const props = await openNewAtc();

      expect(props.modules).toHaveLength(size.modules);
      expect(props.modules[0].id).toBe(moduleId(size.modules - 1));
      expect(props.stories.map(story => story.id)).toEqual(Array.from({ length: size.stories }, (_, i) => storyId(i)));
      expect(criteriaOf(props, size.stories - 1)).toEqual(bothCriteria(size.stories - 1));
    });
  }

  it('New ATC keeps the Story and criterion carried by the address in a large Project', async () => {
    seedProject({ modules: 650, stories: 61 });
    const props = await openNewAtc({ story: storyId(LAST_STORY), ac: criterionId(LAST_STORY, 2) });

    expect(props.initialStoryId).toBe(storyId(LAST_STORY));
    expect(props.initialAcIds).toEqual([criterionId(LAST_STORY, 2)]);
    expect(props.initialModuleId).toBe(moduleId((LAST_STORY * 7) % 650));
  });

  it('leaves archived Modules, Stories and criteria out of the picker', async () => {
    state.tables.modules[7].archived_at = '2026-01-02';
    state.tables.user_stories[2].archived_at = '2026-01-02';
    state.tables.acceptance_criteria.find(ac => ac.id === criterionId(3, 1))!.archived_at = '2026-01-02';
    const props = await openNewAtc();

    const listed = new Set(props.stories.map(story => story.id));
    expect(listed.has(storyId(1))).toBe(false);
    expect(listed.has(storyId(2))).toBe(false);
    expect(criteriaOf(props, 3)).toEqual([criterionId(3, 2)]);
  });

  it('opens both pages in a Project with no Modules', async () => {
    seedProject({ modules: 1, stories: 0 });
    state.tables.modules = [];

    expect((await openEditor()).stories).toEqual([]);
    expect(await openNewAtc()).toMatchObject({ modules: [], stories: [], storyAcs: {} });
  });

  for (const failure of [{ table: 'modules', column: 'project_id' }, { table: 'user_stories', column: 'module_id' }, { table: 'acceptance_criteria' }]) {
    it(`neither page shows an empty list when the ${failure.table} read fails`, async () => {
      state.failure = failure;
      expect(await failureOf(openEditor())).toBe(`${failure.table} could not be read`);
      expect(await failureOf(openNewAtc())).toBe(`${failure.table} could not be read`);
    });
  }

  it('an archived ATC lists every criterion it covers, in order, past the address limit', async () => {
    state.tables.atcs[0].archived_at = '2026-01-02';
    const criteria = Array.from({ length: 700 }, (_, i) => ({ id: uuid(5, i), user_story_id: storyId(LAST_STORY), position: 700 - i, archived_at: null }));
    state.tables.acceptance_criteria = criteria;
    state.tables.atc_acceptance_criteria = criteria.map(ac => ({ atc_id: ATC_ID, acceptance_criterion_id: ac.id }));

    expect((await openEditor()).acs.map(ac => ac.id)).toEqual(criteria.map(ac => ac.id).reverse());
  });

  it('an archived ATC does not open without its criteria when their read fails', async () => {
    state.tables.atcs[0].archived_at = '2026-01-02';
    state.failure = { table: 'acceptance_criteria' };

    expect(await failureOf(openEditor())).toBe('acceptance_criteria could not be read');
  });

  for (const failure of [{ table: 'atc_steps' }, { table: 'atc_assertions' }, { table: 'atc_acceptance_criteria' }, { table: 'modules', column: 'id' }, { table: 'user_stories', column: 'id' }]) {
    it(`the editor does not open half empty when the ${failure.table} read of the ATC fails`, async () => {
      state.failure = failure;
      expect(await failureOf(openEditor())).toBe(`${failure.table} could not be read`);
    });
  }
});
