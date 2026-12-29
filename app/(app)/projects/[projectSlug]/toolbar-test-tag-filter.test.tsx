import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DEBOUNCE_WAIT_MS = 300;
const LIST = '/projects/checkout/tests';

let pathname = LIST;
let search = '';
let lookups: string[] = [];
let applied: Array<[string | null, string[] | null, boolean | undefined]> = [];
const workbench = {
  tagInput: '',
  tagLookupAttempt: 0,
  setTagInput: (value: string) => { workbench.tagInput = value; },
  setTestTagFilter: (tag: string | null, ids: string[] | null, failed?: boolean) => { applied.push([tag, ids, failed]); },
};

void mock.module('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
}));
void mock.module('./workbench-context', () => ({ useWorkbench: () => workbench }));
void mock.module('@lib/tests/tag-filter-lookup', () => ({
  lookupTestIdsByTag: async (tag: string) => {
    lookups.push(tag);
    return { status: 'ok', ids: ['t1'] };
  },
}));

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ToolbarTestTagFilter } = await import('./test-tag-filter');

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

async function draw(path = LIST, query = '') {
  pathname = path;
  search = query;
  await act(async () => { root.render(<ToolbarTestTagFilter projectSlug="checkout" />); });
}

async function waitForLookup() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, DEBOUNCE_WAIT_MS)); });
}

function isHidden(): boolean {
  const box = container.querySelector('[data-testid="test-tag-filter-box"]');
  if (box === null) { throw new Error('the tag box is not mounted'); }
  return box.classList.contains('hidden');
}

beforeEach(() => {
  lookups = [];
  applied = [];
  workbench.tagInput = '';
  workbench.tagLookupAttempt = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe('BK-3308 the toolbar tag box', () => {
  it('is hidden in the archived Tests view only while it is empty', async () => {
    await draw(LIST, 'view=archived');
    expect(isHidden()).toBe(true);
    workbench.tagInput = 'smoke';
    await draw(LIST, 'view=archived');
    expect(isHidden()).toBe(false);
  });

  it('is never hidden elsewhere', async () => {
    for (const [path, query] of [[LIST, ''], [LIST, 'view=garbage'], ['/projects/checkout', 'view=archived'], [`${LIST}/t1`, 'view=archived']]) {
      await draw(path, query);
      expect(isHidden()).toBe(false);
    }
  });

  it('still looks up a tag typed just before switching to Archived', async () => {
    workbench.tagInput = 'smoke';
    await draw();
    await draw(LIST, 'view=archived');
    expect(lookups).toEqual([]);
    await waitForLookup();
    expect(lookups).toEqual(['smoke']);
    expect(applied).toEqual([['smoke', ['t1'], undefined]]);
  });

  it('answers the explorer Retry while Archived is open', async () => {
    workbench.tagInput = 'smoke';
    await draw(LIST, 'view=archived');
    await waitForLookup();
    workbench.tagLookupAttempt = 1;
    await draw(LIST, 'view=archived');
    await waitForLookup();
    expect(lookups).toEqual(['smoke', 'smoke']);
  });

  it('clears an applied tag from Archived, by its button or by emptying the box', async () => {
    workbench.tagInput = 'smoke';
    await draw(LIST, 'view=archived');
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="test-tag-filter-clear"]')?.click(); });
    expect(workbench.tagInput).toBe('');
    expect(applied).toEqual([[null, null, undefined]]);

    workbench.tagInput = 'smoke';
    await draw(LIST, 'view=archived');
    applied = [];
    workbench.tagInput = '';
    await draw(LIST, 'view=archived');
    expect(applied).toEqual([[null, null, undefined]]);
  });
});
