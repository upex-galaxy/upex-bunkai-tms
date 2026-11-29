import { describe, expect, mock, test } from 'bun:test';

void mock.module('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string, children?: unknown }) => createElementLater('a', { href, ...rest }, children),
}));

const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { ChainedAtcCard } = await import('@components/tests/ChainedAtcCard');

function createElementLater(type: string, props: Record<string, unknown>, children: unknown) {
  return createElement(type, props, children as never);
}

function render(status: string) {
  const atc = { position: 1, step_id: 's1', id: 'a1', slug: 'm/atc-1', title: 'ATC 1', layer: 'UI' as const, status, archived_at: null, steps: [], assertions: [] };
  return renderToStaticMarkup(createElement(ChainedAtcCard, { atc, projectSlug: 'p' }));
}

describe('chained ATC card', () => {
  test('the dot shows the latest Run result of the ATC and names it', () => {
    const html = render('pass');
    expect(html).toContain('class="dot shrink-0" data-status="pass"');
    expect(html).toContain('aria-label="Latest Run result: Pass"');
  });

  test('an ATC no Run holds reads Unrun', () => {
    expect(render('unrun')).toContain('data-status="unrun"');
  });
});
