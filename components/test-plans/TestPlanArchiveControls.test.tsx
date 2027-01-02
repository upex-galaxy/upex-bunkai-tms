import type { TestPlanDetail } from './TestPlanDetailView';
import type { TestPlanListItem } from './TestPlansListView';
import { describe, expect, it, mock } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

const ROUTER = { push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));

const { TestPlanDetailView } = await import('./TestPlanDetailView');
const { TestPlansListView } = await import('./TestPlansListView');

const ARCHIVED_AT = '2027-01-02T12:00:00Z';
const OPEN: TestPlanDetail = {
  id: 'p1',
  projectId: 'proj',
  projectSlug: 'checkout',
  name: 'Release 1',
  description: '',
  goal: '',
  status: 'open',
  creatorLabel: 'mateo@x.test',
  createdAtLabel: '2026-11-01',
  verdict: null,
  summary: null,
  closedByLabel: '',
  closedAtIso: null,
  archivedAt: null,
  archivedByLabel: '',
};
const CLOSED: TestPlanDetail = { ...OPEN, status: 'closed', verdict: 'passed', summary: 'Ready to ship', closedByLabel: 'mateo@x.test', closedAtIso: '2026-11-10T12:00:00Z' };
const archive = (plan: TestPlanDetail): TestPlanDetail => ({ ...plan, archivedAt: ARCHIVED_AT, archivedByLabel: 'lucia@x.test' });
const MEMBER = { id: 't1', title: 'Checkout happy path', tags: [], archivedAt: null, addedByLabel: 'mateo@x.test' };

const ITEM: TestPlanListItem = {
  id: 'p1',
  name: 'Sprint 12',
  description: '',
  goal: '',
  status: 'open',
  testCount: 1,
  progress: null,
  verdict: null,
  creatorLabel: 'mateo@x.test',
  archivedAt: null,
};
const ARCHIVED_ITEM: TestPlanListItem = { ...ITEM, id: 'p2', name: 'Release 1', archivedAt: ARCHIVED_AT };

function has(html: string, testId: string): boolean {
  return html.includes(`data-testid="${testId}"`);
}

function renderDetail(plan: TestPlanDetail, access: { canEdit?: boolean, readOnly?: boolean } = {}): string {
  const { canEdit = true, readOnly = false } = access;
  return renderToStaticMarkup(
    <TestPlanDetailView testPlan={plan} initialTests={[MEMBER]} progress={null} canEdit={canEdit} canClose={canEdit} readOnly={readOnly} />,
  );
}

function renderList(props: Partial<Parameters<typeof TestPlansListView>[0]> = {}): string {
  return renderToStaticMarkup(
    <TestPlansListView projectId="proj" projectSlug="checkout" testPlans={[ITEM]} canCreate {...props} />,
  );
}

describe('an archived plan on its own screen', () => {
  for (const [status, plan] of [['open', OPEN], ['closed', CLOSED]] as const) {
    it(`leaves Restore and Duplicate as the only actions of an ${status} plan`, () => {
      const html = renderDetail(archive(plan));
      expect(has(html, 'test-plan-detail-restore-button')).toBe(true);
      expect(has(html, 'test-plan-detail-duplicate-button')).toBe(true);
      for (const gone of ['test-plan-detail-archive-button', 'test-plan-detail-add-tests-button', 'test-plan-detail-close-button', 'test-plan-detail-edit-button', 'test-plan-reopen-button', 'test-plan-test-remove-t1']) {
        expect(`${gone}: ${has(html, gone)}`).toBe(`${gone}: false`);
      }
    });
  }

  it('says it is read-only, who archived it and when, and keeps its content', () => {
    const html = renderDetail(archive(CLOSED));
    expect(has(html, 'test-plan-detail-archived-badge')).toBe(true);
    expect(html).toContain('This test plan is archived. It is read-only until it is restored.');
    expect(html).toContain('Archived by lucia@x.test');
    expect(html).toContain('2027-01-02');
    expect(html).toContain('Checkout happy path');
    expect(html).toContain('Ready to ship');
    expect(has(html, 'test-plan-closed-banner')).toBe(true);
  });

  it('offers Archive on an active plan, open or closed', () => {
    for (const plan of [OPEN, CLOSED]) {
      const html = renderDetail(plan);
      expect(has(html, 'test-plan-detail-archive-button')).toBe(true);
      expect(has(html, 'test-plan-detail-restore-button')).toBe(false);
      expect(has(html, 'test-plan-detail-archived-note')).toBe(false);
    }
  });

  it('shows a Viewer and a read-only Project the marking and no action', () => {
    for (const access of [{ canEdit: false }, { readOnly: true }]) {
      for (const plan of [OPEN, archive(OPEN)]) {
        const html = renderDetail(plan, access);
        expect(has(html, 'test-plan-detail-archive-button')).toBe(false);
        expect(has(html, 'test-plan-detail-restore-button')).toBe(false);
        expect(has(html, 'test-plan-detail-archived-badge')).toBe(plan.archivedAt !== null);
      }
      expect(has(renderDetail(archive(OPEN), access), 'test-plan-test-remove-t1')).toBe(false);
    }
  });
});

describe('the Plans list', () => {
  const shown = { testPlans: [ITEM, { ...ITEM, id: 'p3' }, ARCHIVED_ITEM], showArchived: true, archivedInProject: 1, archivedInFilter: 1 };

  it('offers no Show archived link when nothing is archived', () => {
    const html = renderList();
    expect(has(html, 'test-plans-show-archived-toggle')).toBe(false);
    expect(has(html, 'test-plan-archive-p1')).toBe(true);
  });

  it('marks archived rows, counts them and offers Restore with Show archived on', () => {
    const html = renderList(shown);
    expect(html).toContain('3 plans · 1 archived');
    expect(has(html, 'test-plan-archived-p2')).toBe(true);
    expect(has(html, 'test-plan-restore-p2')).toBe(true);
    expect(has(html, 'test-plan-archived-p1')).toBe(false);
    expect(html).toContain('Hide archived');
    expect(html).toContain('href="/projects/checkout/plans"');
  });

  it('keeps Show archived when the status filter changes, and the filter when it is toggled', () => {
    const html = renderList({ ...shown, statusFilter: 'open' });
    expect(html).toContain('href="/projects/checkout/plans?status=closed&amp;archived=show"');
    expect(html).toContain('href="/projects/checkout/plans?archived=show"');
    expect(html).toContain('href="/projects/checkout/plans?status=open"');
  });

  it('points at the archived plans when the default list is empty because of them', () => {
    const html = renderList({ testPlans: [], archivedInProject: 1, archivedInFilter: 1 });
    expect(html).toContain('The only test plan of this project is archived.');
    expect(has(html, 'test-plans-all-archived-show')).toBe(true);
    expect(has(html, 'test-plans-empty')).toBe(false);
  });

  it('does not blame the archive for a status nobody has', () => {
    const html = renderList({ testPlans: [], statusFilter: 'closed', archivedInProject: 1, archivedInFilter: 0 });
    expect(has(html, 'test-plans-all-archived')).toBe(false);
    expect(html).toContain('No closed test plans');
  });

  it('gives a Viewer and a read-only Project Show archived and no Archive or Restore', () => {
    for (const access of [{ canCreate: false }, { readOnly: true }]) {
      const html = renderList({ ...shown, ...access });
      expect(has(html, 'test-plans-show-archived-toggle')).toBe(true);
      expect(has(html, 'test-plan-archived-p2')).toBe(true);
      expect(has(html, 'test-plan-archive-p1')).toBe(false);
      expect(has(html, 'test-plan-restore-p2')).toBe(false);
    }
  });
});
