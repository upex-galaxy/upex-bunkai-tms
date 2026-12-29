import type { TestListView } from '@lib/tests/test-list';
import { testListViewHref } from '@lib/tests/test-list';
import { cn } from '@lib/utils';
import Link from 'next/link';

const VIEW_LABEL: Record<TestListView, string> = { active: 'Active', archived: 'Archived' };
const VIEWS: readonly TestListView[] = ['active', 'archived'];

export function TestsListViewToggle({ projectSlug, active }: { projectSlug: string, active: TestListView }) {
  return (
    <div
      role="group"
      aria-label="Tests list view"
      data-testid="tests-list-view-toggle"
      className="inline-flex overflow-hidden rounded-2 border border-stroke-2 bg-surface-2"
    >
      {VIEWS.map(view => (
        <Link
          key={view}
          href={testListViewHref(projectSlug, view)}
          data-testid={`tests-list-view-${view}`}
          aria-current={active === view ? 'page' : undefined}
          className={cn(
            'inline-flex h-6.5 items-center border-r border-stroke-1 px-2.5 text-xs font-medium tracking-[0.02em] transition-colors duration-token ease-token last:border-r-0',
            active === view ? 'bg-surface-5 text-fg-0' : 'text-fg-2 hover:bg-surface-4 hover:text-fg-1',
          )}
        >
          {VIEW_LABEL[view]}
        </Link>
      ))}
    </div>
  );
}
