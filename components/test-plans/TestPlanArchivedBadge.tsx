import { ARCHIVED_LABEL } from '@lib/milestones/archive-view';
import { Archive } from 'lucide-react';

export function TestPlanArchivedBadge({ testId }: { testId: string }) {
  return (
    <span data-testid={testId} className="status-chip flex-shrink-0" data-status="skipped">
      <Archive size={11} aria-hidden="true" />
      {ARCHIVED_LABEL}
    </span>
  );
}
