import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, mock } from 'bun:test';

const NOT_FOUND = 'NEXT_NOT_FOUND';
const ROW = { id: 't1', title: 'Smoke - guest checkout' };

let workspaces: { id: string }[] = [];
let project: { id: string } | null = null;
let projectError: { message: string } | null = null;
let filters: Array<[string, unknown]> = [];
let scopes: unknown[] = [];

function table(name: string) {
  if (name === 'workspaces') {
    return { select: () => ({ order: async () => ({ data: workspaces, error: null }) }) };
  }
  const query = {
    select: () => query,
    eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
    maybeSingle: async () => ({ data: projectError ? null : project, error: projectError }),
  };
  return query;
}

function ActiveTestsList() { return null; }
function ArchivedTestsList() { return null; }

void mock.module('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
void mock.module('next/navigation', () => ({
  notFound: () => { throw new Error(NOT_FOUND); },
  useRouter: () => ({ refresh: () => {} }),
}));
void mock.module('@app/(app)/atcs/actions', () => ({ revalidateAfterArchiveChange: async () => {} }));
void mock.module('@lib/supabase/server', () => ({ createClient: async () => ({ from: table }) }));
void mock.module('@lib/tests/project-tests', () => ({
  fetchArchivedProjectTests: async (_db: unknown, scope: unknown) => { scopes.push(scope); return [ROW]; },
}));
void mock.module('./active-tests-list', () => ({ default: ActiveTestsList }));
void mock.module('./archived-tests-list', () => ({ ArchivedTestsList }));

const { default: ProjectTestsPage } = await import('./page');

async function open(view?: string | string[]): Promise<ReactElement> {
  const page = await ProjectTestsPage({
    params: Promise.resolve({ projectSlug: 'checkout' }),
    searchParams: Promise.resolve({ view }),
  }) as ReactElement<{ children?: ReactElement }>;
  if (page.type === ActiveTestsList) { return page; }
  const section = page.props.children as ReactElement<object>;
  return (section.type as (props: object) => Promise<ReactElement>)(section.props);
}

async function failure(): Promise<string> {
  return open('archived').then(() => 'rendered', (err: Error) => err.message);
}

beforeEach(() => {
  workspaces = [{ id: 'ws-1' }];
  project = { id: 'p-1' };
  projectError = null;
  filters = [];
  scopes = [];
});

describe('BK-3308 the Tests list route', () => {
  it('opens the active list by default and for an unknown view, without reading archived Tests', async () => {
    expect((await open()).type).toBe(ActiveTestsList);
    expect((await open('garbage')).type).toBe(ActiveTestsList);
    expect(scopes).toEqual([]);
  });

  it('reads the archived Tests of this Project in the active workspace', async () => {
    const list = await open('archived');
    expect(list.type).toBe(ArchivedTestsList);
    expect(list.props).toEqual({ rows: [ROW], error: null });
    expect(filters).toEqual([['workspace_id', 'ws-1'], ['slug', 'checkout']]);
    expect(scopes).toEqual([{ workspaceId: 'ws-1', projectId: 'p-1' }]);
  });

  it('hands a failed read to the view as its error', async () => {
    projectError = { message: 'connection reset' };
    expect((await open('archived')).props).toEqual({ rows: [], error: 'connection reset' });
    expect(scopes).toEqual([]);
  });

  it('answers not found when the caller has no such Project or no workspace', async () => {
    project = null;
    expect(await failure()).toBe(NOT_FOUND);
    workspaces = [];
    expect(await failure()).toBe(NOT_FOUND);
  });
});
