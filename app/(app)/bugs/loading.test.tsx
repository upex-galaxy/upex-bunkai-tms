import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ProjectBugsLoading from '../projects/[projectSlug]/bugs/(list)/loading';
import WorkspaceBugsLoading from './loading';

describe('BK-3189 Bug Reports loading boundaries', () => {
  it('workspace index shows the header and a busy, labelled skeleton', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceBugsLoading));
    expect(html).toContain('Bug Reports');
    expect(html).toContain('data-testid="workspace-bugs-skeleton"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Loading Bug Reports"');
    expect(html).not.toContain('workspace-bugs-empty');
  });

  it('project list shows a busy, labelled skeleton and no empty state', () => {
    const html = renderToStaticMarkup(createElement(ProjectBugsLoading));
    expect(html).toContain('data-testid="bugs-list-skeleton"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Loading Bug Reports"');
    expect(html).not.toContain('bugs-empty');
  });

  it('keeps the list loading boundary off the bug detail route', () => {
    const bugsDir = join(import.meta.dir, '../projects/[projectSlug]/bugs');
    expect(existsSync(join(bugsDir, '(list)/loading.tsx'))).toBe(true);
    expect(existsSync(join(bugsDir, '(list)/page.tsx'))).toBe(true);
    expect(existsSync(join(bugsDir, 'loading.tsx'))).toBe(false);
    expect(existsSync(join(bugsDir, 'page.tsx'))).toBe(false);
  });
});
