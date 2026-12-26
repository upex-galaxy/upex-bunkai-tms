import { bugArchivedByCopy, bugArchivedToast, bugRestoredToast } from '@lib/bugs/archive-copy';
import { describe, expect, test } from 'bun:test';

describe('BK-3309 archive copy', () => {
  test('an archive says where to restore the defect from', () => {
    expect(bugArchivedToast('Pay button', true)).toBe('Archived “Pay button”. Restore it from Bug Reports > Archived any time.');
  });

  test('a repeated archive says it was already archived', () => {
    expect(bugArchivedToast('Pay button', false)).toBe('“Pay button” was already archived. Nothing changed.');
  });

  test('a restore says the defect is back', () => {
    expect(bugRestoredToast('Pay button', { changed: true, moduleArchived: false }))
      .toBe('Restored “Pay button”. It is back in the lists, counts and heatmap.');
  });

  test('a repeated restore says it was already active', () => {
    expect(bugRestoredToast('Pay button', { changed: false, moduleArchived: false }))
      .toBe('“Pay button” was already active. Nothing changed.');
  });

  test('a restore on an archived module never claims the defect is back', () => {
    const text = bugRestoredToast('Pay button', { changed: true, moduleArchived: true });
    expect(text).toBe('Restored “Pay button”. It stays out of the active lists until its Module is restored.');
  });

  test('the banner names who and when, and survives an unknown archiver', () => {
    expect(bugArchivedByCopy('qa@example.com', '2026-12-26T10:05:00+00:00')).toBe('Archived by qa@example.com on 2026-12-26 10:05.');
    expect(bugArchivedByCopy(null, '2026-12-26T10:05:00+00:00')).toBe('Archived by Unknown on 2026-12-26 10:05.');
  });
});
