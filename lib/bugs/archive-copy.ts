import { formatActivityTime } from '@lib/activity/view';

export const BUG_ARCHIVE_REVERSIBLE_COPY = 'Archiving is reversible: restore it any time from Bug Reports > Archived.';
export const BUG_ARCHIVE_EFFECT_COPY = 'It leaves the lists, counts, heatmap and search. Its status, severity, assignee, evidence and links are kept, and nobody is notified.';
export const BUG_ARCHIVED_BANNER_COPY = 'This defect is archived. It is read-only until it is restored.';
export const BUG_ARCHIVED_BANNER_DETAIL_COPY = 'It is hidden from the lists, counts, heatmap and search.';
export const BUG_ARCHIVE_FAILURE_COPY = 'Could not archive this defect. Nothing changed.';
export const BUG_RESTORE_FAILURE_COPY = 'Could not restore this defect. Nothing changed.';
export const BUG_ARCHIVER_UNKNOWN = 'Unknown';

export function bugArchivedByCopy(archiver: string | null, archivedAt: string): string {
  return `Archived by ${archiver ?? BUG_ARCHIVER_UNKNOWN} on ${formatActivityTime(archivedAt)}.`;
}

export function bugArchivedToast(title: string, changed: boolean): string {
  return changed
    ? `Archived “${title}”. Restore it from Bug Reports > Archived any time.`
    : `“${title}” was already archived. Nothing changed.`;
}

export function bugRestoredToast(title: string, outcome: { changed: boolean, moduleArchived: boolean }): string {
  const lead = outcome.changed ? `Restored “${title}”.` : `“${title}” was already active. Nothing changed.`;
  if (outcome.moduleArchived) {
    return `${lead} It stays out of the active lists until its Module is restored.`;
  }
  return outcome.changed ? `${lead} It is back in the lists, counts and heatmap.` : lead;
}
