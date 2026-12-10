import { describe, expect, it } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ProjectBugsLoading from '../projects/[projectSlug]/bugs/loading';
import WorkspaceBugsLoading from './loading';

describe('BK-3189 Bug Reports loading boundaries', () => {
  it('workspace index shows the header and a busy, labelled skeleton', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceBugsLoading));
    expect(html).toContain('Bug Reports');
    expect(html).toContain('data-testid="workspace-bugs-skeleton"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Loading Bug Reports"');
    expect(html).not.toContain('workspace-bugs-empty');
  });

  it('project list shows a busy, labelled skeleton and no empty state', () => {
    const html = renderToStaticMarkup(createElement(ProjectBugsLoading));
    expect(html).toContain('data-testid="bugs-list-skeleton"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Loading Bug Reports"');
    expect(html).not.toContain('bugs-empty');
  });
});
