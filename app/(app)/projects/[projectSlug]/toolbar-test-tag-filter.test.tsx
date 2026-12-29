import { describe, expect, it, mock } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

let pathname = '';
let search = '';
void mock.module('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
}));
void mock.module('./workbench-context', () => ({
  useWorkbench: () => ({ setTestTagFilter: () => {}, tagInput: 'smoke', setTagInput: () => {}, tagLookupAttempt: 0 }),
}));

const { ToolbarTestTagFilter } = await import('./test-tag-filter');

function render(path: string, query = ''): string {
  pathname = path;
  search = query;
  return renderToStaticMarkup(<ToolbarTestTagFilter projectSlug="checkout" />);
}

describe('BK-3308 the toolbar tag box', () => {
  it('is absent in the archived Tests view, where no tag filter applies', () => {
    expect(render('/projects/checkout/tests', 'view=archived')).toBe('');
  });

  it('stays, with the typed tag, everywhere else', () => {
    for (const [path, query] of [
      ['/projects/checkout/tests', ''],
      ['/projects/checkout/tests', 'view=garbage'],
      ['/projects/checkout', 'view=archived'],
      ['/projects/checkout/tests/t1', 'view=archived'],
    ]) {
      expect(render(path, query)).toContain('value="smoke"');
    }
  });
});
