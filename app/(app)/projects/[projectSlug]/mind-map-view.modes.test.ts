import type { ModuleTreeNode } from '@lib/types';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pushed: string[] = [];
const router = { push: (href: string) => { pushed.push(href); } };
void mock.module('next/navigation', () => ({ useRouter: () => router }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { heatBucketForCount } = await import('@lib/metrics/defect-heatmap');
const { MindMapView } = await import('./mind-map-view');

const COVERAGE_URL = '/api/v1/projects/p1/coverage';
const HEATMAP_URL = '/api/v1/projects/p1/bugs/heatmap?window=30d';
const NEUTRAL = 'var(--stroke-strong)';
const LONG_NAME = 'Checkout payments and refunds for every region';

function moduleNode(id: string, name: string, children: unknown[] = [], stories: unknown[] = []) {
  return { id, name, path: id, project_id: 'p1', parent_module_id: null, position: 0, description: null, created_at: '2026-01-01T00:00:00Z', archived_at: null, children, user_stories: stories, atcs: [] };
}

const ATC = { id: 'atc-1', slug: 'pay/atc-1', title: 'Card declined', status: 'fail', layer: 'API', user_story_id: 's1', archived_at: null };
const STORY = { id: 's1', external_id: 'US-1', title: 'Pay by card', atcs: [ATC] };
const TREE = [
  moduleNode('parent', 'Shop', [moduleNode('child', 'Payments', [], [STORY])]),
  moduleNode('long', LONG_NAME),
] as unknown as ModuleTreeNode[];

function covered(id: string, total: number, uncovered: number, notRun: number) {
  const status = total === 0 ? 'no_acs' : uncovered > 0 ? 'uncovered' : notRun > 0 ? 'not_run' : 'fully_covered';
  return { module_id: id, module_name: id, ac_total: total, ac_uncovered: uncovered, ac_not_run: notRun, ac_executed: total - uncovered - notRun, status };
}

const COVERAGE = { modules: [covered('parent', 0, 0, 0), covered('child', 1, 1, 0), covered('long', 4, 0, 2)] };

function heat(id: string, count: number) {
  return { module_id: id, module_name: id, module_path: id, defect_count: count, heat: heatBucketForCount(count) };
}

const HEATMAP = { window: '30d', generated_at: '2026-12-27T00:00:00Z', items: [heat('parent', 6), heat('child', 6), heat('long', 0)] };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface Pending { url: string, resolve: (response: Response) => void, reject: (error: Error) => void }

const realFetch = globalThis.fetch;
let requests: Pending[] = [];
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

async function mount(tree = TREE) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await render(tree);
}

async function render(tree: ModuleTreeNode[]) {
  await act(async () => { root.render(createElement(MindMapView, { tree, projectId: 'p1', projectSlug: 'web' })); });
}

async function unmount() {
  await act(async () => { root.unmount(); });
  container.remove();
}

const $ = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const button = (label: string) => [...container.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === label)!;
const urls = () => requests.map(r => r.url);

async function click(label: string) {
  await act(async () => { button(label).click(); });
}

async function answer(index: number, response: Response) {
  await act(async () => { requests[index].resolve(response); });
}

function nodes() {
  return [...container.querySelectorAll('svg[viewBox^="0 0"] > g')].filter(g => g.querySelector('rect')).map((g) => {
    const [box, bar] = [...g.querySelectorAll('rect')];
    const [label, right] = [...g.querySelectorAll('text')];
    return {
      role: g.getAttribute('role'),
      name: g.getAttribute('aria-label'),
      label: label.textContent,
      right: right?.textContent ?? null,
      accent: bar.getAttribute('fill'),
      border: box.getAttribute('stroke'),
      at: `${box.getAttribute('x')},${box.getAttribute('y')}`,
    };
  });
}

const modules = () => nodes().filter(n => n.role === 'img');
const legend = () => $('mind-map-legend')!.textContent;
const pressed = () => [...$('mind-map-modes')!.querySelectorAll('button')].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent);

beforeEach(async () => {
  requests = [];
  pushed.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => new Promise<Response>((resolve, reject) => {
    requests.push({ url: String(input), resolve, reject });
  })) as typeof fetch;
});

afterEach(async () => {
  await unmount();
  globalThis.fetch = realFetch;
});

describe('Mind map modes', () => {
  test('AC1: opens in Topology with every mode enabled and no request', async () => {
    await mount();
    const buttons = [...$('mind-map-modes')!.querySelectorAll('button')];
    expect(buttons.map(b => b.textContent)).toEqual(['Topology', 'Coverage', 'Bug density']);
    expect(buttons.some(b => b.disabled || b.title !== '')).toBe(false);
    expect(pressed()).toEqual(['Topology']);
    expect(requests).toEqual([]);
  });

  test('AC2, AC4, AC16: Coverage paints each Module with its own state, in text and in its accessible name', async () => {
    await mount();
    await click('Coverage');
    await answer(0, json(COVERAGE));

    expect(modules().map(({ name, right, accent }) => ({ name, right, accent }))).toEqual([
      { name: 'Payments, 0/1 acceptance criteria with an ATC, No coverage', right: '0/1 · gap', accent: 'var(--fail)' },
      { name: 'Shop, No ACs yet', right: 'no ACs', accent: NEUTRAL },
      { name: `${LONG_NAME}, 4/4 acceptance criteria with an ATC, 2 never run`, right: '4/4 · never run', accent: 'var(--skipped)' },
    ]);
    expect(modules()[0].border).toBe('var(--fail)');
    expect(pressed()).toEqual(['Coverage']);
  });

  test('AC5, AC16: Bug density paints the heat bucket', async () => {
    await mount();
    await click('Bug density');
    await answer(0, json(HEATMAP));

    expect(modules().map(({ name, right, accent }) => ({ name, right, accent }))).toEqual([
      { name: 'Payments, 6 bugs in the last 30 days, Hotspot', right: '6 · Hotspot', accent: 'var(--fail)' },
      { name: 'Shop, 6 bugs in the last 30 days, Hotspot', right: '6 · Hotspot', accent: 'var(--fail)' },
      { name: `${LONG_NAME}, 0 bugs in the last 30 days, Clean`, right: '0 · Clean', accent: NEUTRAL },
    ]);
  });

  test('cuts a long Module name so the annotation has its room, in overlay modes only', async () => {
    await mount();
    expect(nodes().some(n => n.label === LONG_NAME)).toBe(true);
    await click('Coverage');
    await answer(0, json(COVERAGE));
    const long = modules().find(n => n.name?.startsWith(LONG_NAME))!;
    expect(long.label).toBe('Checkout p…');
    expect(12 + long.label.length * 7 + 8 + long.right.length * 6 + 10).toBeLessThanOrEqual(200);
  });

  test('AC7: User Story and ATC nodes are muted and the ATC still opens by click and Enter', async () => {
    await mount();
    await click('Coverage');
    await answer(0, json(COVERAGE));

    const context = nodes().filter(n => n.role !== 'img');
    expect(context).toHaveLength(2);
    expect(context.every(n => n.accent === 'var(--stroke-3)' && n.right === null)).toBe(true);
    const link = container.querySelector('g[role="link"]')!;
    expect(link.getAttribute('aria-label')).toBe('atc-1 Card declined, Latest Run result: Fail');
    expect(link.innerHTML).not.toMatch(/--(?:accent|pass|fail|blocked|running|skipped)/);
    await act(async () => {
      link.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(pushed).toEqual(['/projects/web/atcs/atc-1', '/projects/web/atcs/atc-1']);
  });

  test('AC8: the legend follows the mode and Topology comes back as it was, with no request', async () => {
    await mount();
    const topology = { nodes: nodes(), legend: legend() };
    await click('Coverage');
    await answer(0, json(COVERAGE));
    expect(legend()).toBe('CoveredNever runGapNo ACsCounts each Module\'s own user stories');
    await click('Bug density');
    await answer(1, json(HEATMAP));
    expect(legend()).toBe('Clean (0)Low (1-2)Elevated (3-4)Hotspot (5+)Bugs of any status filed in the last 30 days, sub-Modules included');
    await click('Topology');
    expect({ nodes: nodes(), legend: legend() }).toEqual(topology);
    expect(requests).toHaveLength(2);
  });

  test('AC9: zoom, scroll and node positions survive every switch, loading and failure included', async () => {
    await mount();
    await click('Zoom in');
    await click('Zoom in');
    const canvas = $('mind-map-canvas')!;
    canvas.scrollTop = 40;
    canvas.scrollLeft = 25;
    const view = () => {
      const svg = canvas.querySelector('svg')!;
      return { same: $('mind-map-canvas') === canvas, top: canvas.scrollTop, left: canvas.scrollLeft, width: svg.getAttribute('width'), box: svg.getAttribute('viewBox'), at: nodes().map(n => n.at) };
    };
    const before = view();
    expect(Number(before.width)).toBeCloseTo(Number(before.box!.split(' ')[2]) * 1.4);

    await click('Coverage');
    expect(view()).toEqual(before);
    await answer(0, json({}, 500));
    expect(view()).toEqual(before);
    await click('Bug density');
    await answer(1, json(HEATMAP));
    expect(view()).toEqual(before);
    await click('Topology');
    expect(view()).toEqual(before);
  });

  test('AC10: each rollup loads once per mounted map and a new map starts over in Topology', async () => {
    await mount();
    await click('Coverage');
    await click('Coverage');
    await click('Topology');
    await click('Coverage');
    await answer(0, json(COVERAGE));
    await click('Bug density');
    await answer(1, json(HEATMAP));
    await click('Coverage');
    await click('Bug density');
    expect(urls()).toEqual([COVERAGE_URL, HEATMAP_URL]);

    await unmount();
    await mount();
    expect(pressed()).toEqual(['Topology']);
    await click('Coverage');
    expect(urls()).toEqual([COVERAGE_URL, HEATMAP_URL, COVERAGE_URL]);
  });

  test('AC11: loading keeps the graph, neutral and with no annotation', async () => {
    await mount();
    await click('Bug density');
    expect($('mind-map-loading')?.textContent).toBe('Loading bug density…');
    expect(modules()).toHaveLength(3);
    expect(modules().every(n => n.accent === NEUTRAL && n.right === null)).toBe(true);
    expect(modules().map(n => n.name)).toEqual(['Payments', 'Shop', LONG_NAME]);
    await answer(0, json(HEATMAP));
    expect($('mind-map-loading')).toBeNull();
  });

  test.each([
    ['an error answer', async () => answer(0, json({ error: { message: 'boom' } }, 500))],
    ['a dropped network', async () => act(async () => { requests[0].reject(new TypeError('Failed to fetch')); })],
    ['an answer with no rows field', async () => answer(0, json({}))],
  ])('AC12: %s shows Retry, keeps the graph neutral and recovers', async (_case, fail) => {
    await mount();
    await click('Coverage');
    await fail();
    expect($('mind-map-error')?.textContent).toBe('Could not load coverage.Retry');
    expect(modules().every(n => n.accent === NEUTRAL && n.right === null)).toBe(true);

    await click('Bug density');
    expect($('mind-map-error')).toBeNull();
    await answer(1, json(HEATMAP));
    expect(modules()[0].right).toBe('6 · Hotspot');

    await click('Coverage');
    await click('Retry');
    expect($('mind-map-error')).toBeNull();
    expect(urls()).toEqual([COVERAGE_URL, HEATMAP_URL, COVERAGE_URL]);
    await answer(2, json(COVERAGE));
    expect(modules()[0].right).toBe('0/1 · gap');
  });

  test('AC13: a late coverage answer or failure never shows in Bug density', async () => {
    await mount();
    await click('Coverage');
    await click('Bug density');
    await answer(0, json(COVERAGE));
    expect(modules().every(n => n.accent === NEUTRAL && n.right === null)).toBe(true);
    await answer(1, json(HEATMAP));
    await click('Coverage');
    expect(modules()[0].right).toBe('0/1 · gap');

    await unmount();
    await mount();
    await click('Coverage');
    await click('Bug density');
    await answer(2, json({}, 500));
    expect($('mind-map-error')).toBeNull();
    expect($('mind-map-loading')?.textContent).toBe('Loading bug density…');
  });

  test('AC14: a Module added after the rollup loaded stays neutral', async () => {
    await mount();
    await click('Bug density');
    await answer(0, json(HEATMAP));
    await render([...TREE, moduleNode('new', 'Returns')] as unknown as ModuleTreeNode[]);
    const added = modules().find(n => n.name === 'Returns')!;
    expect(added).toMatchObject({ right: null, accent: NEUTRAL });
    expect(modules()[0].right).toBe('6 · Hotspot');
    expect(requests).toHaveLength(1);
  });

  test('AC17: an empty Project keeps its message in the three modes', async () => {
    await mount([]);
    for (const [label, response] of [['Coverage', json({ modules: [] })], ['Bug density', json({ items: [] })], ['Topology', null]] as const) {
      await click(label);
      if (response) { await answer(requests.length - 1, response); }
      expect(container.textContent).toContain('Nothing to map yet');
      expect($('mind-map-error')).toBeNull();
    }
  });
});
