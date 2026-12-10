import { describe, expect, it, mock } from 'bun:test';

const state: { rpcCalls: { name: string, args: Record<string, unknown> }[] } = { rpcCalls: [] };

const MODULE_ID = '3f2b8c1e-9d4a-4b7e-8a61-2c5d9e0f7a13';

function table(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'order', 'limit']) { chain[method] = () => chain; }
  chain.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
  chain.then = (resolve: (value: unknown) => void) => resolve({ data: rows, error: null });
  return chain;
}

const client = {
  auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
  from: (name: string) => {
    if (name === 'workspaces') { return table([{ id: 'workspace-1' }]); }
    if (name === 'projects') { return table([{ id: 'project-1' }]); }
    return table([{ id: MODULE_ID, name: 'Payments' }]);
  },
  rpc: async (name: string, args: Record<string, unknown>) => {
    state.rpcCalls.push({ name, args });
    if (name === 'bunkai_report_project_runs') {
      return { data: { items: [], totals: { passed: 0, failed: 0, manual: 0, automated: 0 }, scope: null, next_cursor: null }, error: null };
    }
    return { data: ['main'], error: null };
  },
};

void mock.module('@lib/supabase/server', () => ({ createClient: async () => client }));
void mock.module('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));

const { default: ProjectRunsReportPage } = await import('./page');
const { ProjectRunsReportView } = await import('@components/runs/ProjectRunsReportView');

interface ElementLike { type: unknown, props: Record<string, unknown>, key: string | null }

async function renderPage(searchParams: Record<string, string | string[] | undefined>): Promise<ElementLike> {
  state.rpcCalls = [];
  const suspense = await ProjectRunsReportPage({ params: Promise.resolve({ projectSlug: 'storefront' }), searchParams: Promise.resolve(searchParams) }) as unknown as ElementLike;
  const section = suspense.props.children as ElementLike;
  const view = await (section.type as (props: unknown) => Promise<ElementLike>)(section.props);
  expect(view.type).toBe(ProjectRunsReportView);
  return view;
}

const reportCall = () => state.rpcCalls.find(call => call.name === 'bunkai_report_project_runs');

describe('Test Runs page reads its filters from the address', () => {
  it('queries the first page with every filter the address carries', async () => {
    const view = await renderPage({
      from: '2026-11-01',
      to: '2026-11-15',
      module: MODULE_ID,
      status: 'failed,aborted',
      executor: 'human',
      branch: 'release/2.4',
    });

    expect(reportCall()?.args).toMatchObject({
      p_project_id: 'project-1',
      p_date_from: '2026-11-01',
      p_date_to: '2026-11-15',
      p_module_id: MODULE_ID,
      p_status: ['failed', 'aborted'],
      p_executor_mode: ['human'],
      p_branch: 'release/2.4',
    });
    expect(view.props.initialFilters).toEqual({
      dateFrom: '2026-11-01',
      dateTo: '2026-11-15',
      moduleId: MODULE_ID,
      status: ['failed', 'aborted'],
      executor: ['human'],
      branch: 'release/2.4',
    });
    expect(view.props.refetchOnMount).toBeUndefined();
  });

  it('queries the unfiltered first page for a clean address', async () => {
    const view = await renderPage({});

    const args = reportCall()?.args ?? {};
    expect(args.p_status).toBeUndefined();
    expect(args.p_executor_mode).toBeUndefined();
    expect(args.p_branch).toBeUndefined();
    expect(args.p_date_from).toBeUndefined();
    expect(args.p_module_id).toBeUndefined();
    expect(view.key).toBe('');
  });

  it('drops invalid values and keeps the valid ones', async () => {
    await renderPage({ status: 'failed,exploded', from: '2026-02-30', module: '11111111-2222-4333-8444-555555555555', executor: 'robot' });

    const args = reportCall()?.args ?? {};
    expect(args.p_status).toEqual(['failed']);
    expect(args.p_date_from).toBeUndefined();
    expect(args.p_module_id).toBeUndefined();
    expect(args.p_executor_mode).toBeUndefined();
  });

  it('skips the server read for an inverted range and lets the view fetch it', async () => {
    const view = await renderPage({ from: '2026-11-15', to: '2026-11-01', status: 'failed' });

    expect(reportCall()).toBeUndefined();
    expect(view.props.refetchOnMount).toBe(true);
    expect(view.props.initialFilters).toMatchObject({ dateFrom: '2026-11-15', dateTo: '2026-11-01', status: ['failed'] });
    expect(view.props.initialPage).toEqual({ items: [], totals: { passed: 0, failed: 0, manual: 0, automated: 0 }, next_cursor: null });
  });

  it('remounts the view when the address filters change', async () => {
    const filtered = await renderPage({ status: 'failed' });
    const clean = await renderPage({});

    expect(filtered.key).toBe('status=failed');
    expect(clean.key).not.toBe(filtered.key);
  });
});
