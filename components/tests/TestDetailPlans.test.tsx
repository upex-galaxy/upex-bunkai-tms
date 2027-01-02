import type { ExpandedTest } from './TestDetailView';
import { describe, expect, it, mock } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

const ROUTER = { push: () => {}, refresh: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER }));
const { TestDetailView } = await import('./TestDetailView');

const TEST: ExpandedTest = {
  id: 't1',
  workspace_id: 'w1',
  title: 'Checkout - guest',
  version: 1,
  tags: [],
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  archived_at: null,
  archived_by: null,
  run_count: 0,
  plans: [
    { id: 'p1', name: 'Sprint 12', status: 'open', archived_at: null },
    { id: 'p2', name: 'Release 1', status: 'closed', archived_at: '2027-01-02T12:00:00Z' },
  ],
  atc_count: 0,
  atcs: [],
};

describe('the Test Plans line of a Test', () => {
  for (const canReorder of [true, false]) {
    it(`links every plan that holds the Test and marks the archived one (${canReorder ? 'Member' : 'Viewer'})`, () => {
      const html = renderToStaticMarkup(<TestDetailView test={TEST} projectSlug="checkout" canReorder={canReorder} />);
      expect(html).toContain('href="/projects/checkout/plans/p1"');
      expect(html).toContain('href="/projects/checkout/plans/p2"');
      expect(html).toContain('data-testid="test-detail-plan-archived-p2"');
      expect(html).not.toContain('data-testid="test-detail-plan-archived-p1"');
    });
  }

  it('is absent when no plan holds the Test', () => {
    const html = renderToStaticMarkup(<TestDetailView test={{ ...TEST, plans: [] }} projectSlug="checkout" />);
    expect(html).not.toContain('data-testid="test-detail-plans"');
  });
});
