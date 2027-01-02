import type { TestPlanArchiveAction, TestPlanArchiveResult } from '@lib/test-plans/archive-client';
import {
  alreadyActiveToast,
  alreadyArchivedToast,
  archivedToast,
  archiveFailedToast,
  restoredToast,
  restoreFailedToast,
} from '@lib/milestones/archive-view';
import { ARCHIVE_PLAN_FORBIDDEN_COPY } from '@lib/test-plans/archive-view';

interface ToastAction { label: string, onClick: () => void }

export interface PlanArchiveDeps {
  request: (testPlanId: string, action: TestPlanArchiveAction) => Promise<TestPlanArchiveResult>
  success: (message: string, options?: { action?: ToastAction }) => void
  error: (message: string, options?: { description?: string, action?: ToastAction }) => void
  push: (href: string) => void
  refresh: () => void
}

export interface PlanArchiveTarget {
  testPlanId: string
  name: string
  archived: boolean
  showArchivedHref: string
}

export async function runPlanArchiveAction(target: PlanArchiveTarget, deps: PlanArchiveDeps, retry: () => void): Promise<TestPlanArchiveResult> {
  const result = await deps.request(target.testPlanId, target.archived ? 'restore' : 'archive');
  if (!result.ok) {
    if (result.forbidden) {
      deps.error(ARCHIVE_PLAN_FORBIDDEN_COPY);
      return result;
    }
    deps.error(target.archived ? restoreFailedToast(target.name) : archiveFailedToast(target.name), {
      description: result.errorMessage,
      action: { label: 'Try again', onClick: retry },
    });
    return result;
  }
  if (target.archived) {
    deps.success(result.changed ? restoredToast(target.name) : alreadyActiveToast(target.name));
  }
  else {
    deps.success(result.changed ? archivedToast(target.name) : alreadyArchivedToast(target.name), {
      action: { label: 'Show archived', onClick: () => { deps.push(target.showArchivedHref); } },
    });
  }
  deps.refresh();
  return result;
}
