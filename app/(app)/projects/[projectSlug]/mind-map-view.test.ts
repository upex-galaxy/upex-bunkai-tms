import type { ModuleTreeNode } from '@lib/types';
import { describe, expect, it, mock } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const router = { push: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));
const { MindMapView } = await import('./mind-map-view');

const AT = '2026-11-05T10:30:00+00:00';

function atc(id: string, title: string, status: string) {
  return { id, slug: `checkout/${id}`, title, status, layer: 'API', user_story_id: null, archived_at: null };
}

const TREE = [{
  id: 'checkout',
  project_id: 'p',
  parent_module_id: null,
  path: 'checkout',
  name: 'Checkout',
  position: 0,
  description: null,
  created_at: AT,
  archived_at: null,
  children: [],
  user_stories: [],
  atcs: [
    atc('atc-1', 'Checkout total rounds half-cents to the nearest cent', 'skipped'),
    atc('atc-2', 'Card declined', 'running'),
  ],
}] as unknown as ModuleTreeNode[];

const html = renderToStaticMarkup(createElement(MindMapView, { tree: TREE, projectId: 'p', projectSlug: 'web' }));
const links = [...html.matchAll(/<g role="link"([^>]*)>/g)].map(([, attrs]) => /aria-label="([^"]*)"/.exec(attrs)?.[1] ?? null);

describe('bK-2787 — Mind map latest Run result legibility', () => {
  it('names each ATC node link with its id, its full title and its latest Run result', () => {
    expect(links).toEqual([
      'atc-1 Checkout total rounds half-cents to the nearest cent, Latest Run result: Skipped',
      'atc-2 Card declined, Latest Run result: Running',
    ]);
  });

  it('lists every latest Run result a node can show in the legend, with no new colour', () => {
    const legend = [...html.matchAll(/background:(var\(--[a-z0-9-]+\))"><\/span>([^<]+)</g)].map(([, color, label]) => [label, color]);
    expect(legend).toEqual([
      ['Module', 'var(--fg-3)'],
      ['User story', 'var(--accent)'],
      ['Pass', 'var(--pass)'],
      ['Fail', 'var(--fail)'],
      ['Blocked', 'var(--blocked)'],
      ['Running', 'var(--running)'],
      ['Unrun or skipped', 'var(--skipped)'],
    ]);
  });
});
