import type { PlanStatusFilter } from '@lib/test-plans/close-view';
import { SHOW_ARCHIVED_PARAM, SHOW_ARCHIVED_VALUE } from '@lib/milestones/archive-view';

export const ARCHIVED_PLAN_NOTE = 'This test plan is archived. It is read-only until it is restored.';
export const ARCHIVE_PLAN_FORBIDDEN_COPY = 'Archiving and restoring test plans require the member role or higher.';

export function plansListHref(projectSlug: string, view: { status?: PlanStatusFilter | null, showArchived?: boolean } = {}): string {
  const params = new URLSearchParams();
  if (view.status) {
    params.set('status', view.status);
  }
  if (view.showArchived) {
    params.set(SHOW_ARCHIVED_PARAM, SHOW_ARCHIVED_VALUE);
  }
  const query = params.toString();
  return `/projects/${projectSlug}/plans${query ? `?${query}` : ''}`;
}

export function plansSubline(args: { shownCount: number, shownArchivedCount: number }): string {
  const head = `${args.shownCount} ${args.shownCount === 1 ? 'plan' : 'plans'}`;
  return args.shownArchivedCount === 0 ? head : `${head} · ${args.shownArchivedCount} archived`;
}

export function allPlansArchivedCopy(archivedCount: number, status: PlanStatusFilter | null): string {
  const noun = status ? `${status} test plan` : 'test plan';
  return archivedCount === 1
    ? `The only ${noun} of this project is archived.`
    : `All ${archivedCount} ${noun}s of this project are archived.`;
}
