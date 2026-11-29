import type { TestBulkEditReport, TestBulkOutcome, TestBulkRefusalReason, TestBulkTagMode } from '@lib/tests/bulk-edit';
import { TEST_BULK_CEILING, TEST_BULK_REFUSAL_REASONS } from '@lib/tests/bulk-edit';
import { normalizeTestTagForCompare } from '@lib/tests/tag-input';
import { TEST_TAG_MAX_LEN, TEST_TAGS_MAX_COUNT, testTagLength } from '@lib/tests/validation';

// BK-2474 — what the Tests list bulk bar and its confirmation say and send. The
// Test tag rules (BK-33, BK-2099) apply, never the ATC ones: only a comma
// separates, empty entries are dropped, reserved suite tags are lowercased,
// custom tags keep their casing and length counts code points.

export function parseTestBulkTagInput(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of text.split(',')) {
    const tag = normalizeTestTagForCompare(part);
    if (tag === '' || seen.has(tag)) { continue; }
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

export function testBulkTagsProblem(tags: readonly string[]): string | null {
  if (tags.length === 0) { return 'Enter at least one tag.'; }
  if (tags.length > TEST_TAGS_MAX_COUNT) { return `Enter at most ${TEST_TAGS_MAX_COUNT} tags at a time.`; }
  if (tags.some(t => testTagLength(t) > TEST_TAG_MAX_LEN)) {
    return `A tag can be at most ${TEST_TAG_MAX_LEN} characters.`;
  }
  return null;
}

export function testBulkSelectionProblem(count: number): string | null {
  if (count > TEST_BULK_CEILING) {
    return `You can bulk-edit at most ${TEST_BULK_CEILING} Tests at a time. Deselect ${count - TEST_BULK_CEILING} to continue.`;
  }
  return null;
}

export function pluralTests(count: number): string {
  return `${count} ${count === 1 ? 'Test' : 'Tests'}`;
}

export function describeTestBulkChange(mode: TestBulkTagMode, tags: readonly string[]): string {
  const noun = tags.length === 1 ? 'tag' : 'tags';
  const quoted = tags.map(t => `“${t}”`).join(', ');
  return `${mode === 'add' ? 'Add' : 'Remove'} ${noun} ${quoted}`;
}

export const TEST_BULK_REASON_LABEL: Record<TestBulkRefusalReason, string> = {
  not_found: 'No longer available',
  archived: 'Archived',
  tags_limit_exceeded: `Would pass ${TEST_TAGS_MAX_COUNT} tags`,
  write_failed: 'Could not be saved',
};

function isRefusalReason(reason: string | null): reason is TestBulkRefusalReason {
  return reason !== null && (TEST_BULK_REFUSAL_REASONS as readonly string[]).includes(reason);
}

export interface TestRefusalGroup {
  reason: TestBulkRefusalReason
  label: string
  outcomes: TestBulkOutcome[]
}

export function groupTestRefusals(report: TestBulkEditReport): TestRefusalGroup[] {
  const groups = new Map<TestBulkRefusalReason, TestBulkOutcome[]>();
  for (const outcome of report.outcomes) {
    if (outcome.outcome !== 'refused') { continue; }
    const reason = isRefusalReason(outcome.reason) ? outcome.reason : 'write_failed';
    groups.set(reason, [...(groups.get(reason) ?? []), outcome]);
  }
  return TEST_BULK_REFUSAL_REASONS
    .filter(reason => groups.has(reason))
    .map(reason => ({ reason, label: TEST_BULK_REASON_LABEL[reason], outcomes: groups.get(reason) ?? [] }));
}

export function refusedTestIds(report: TestBulkEditReport): string[] {
  return report.outcomes.filter(o => o.outcome === 'refused').map(o => o.test_id);
}

export function testBulkSuccessMessage(report: TestBulkEditReport): string {
  const changed = `${pluralTests(report.changed)} changed.`;
  return report.unchanged > 0 ? `${changed} ${report.unchanged} already as requested.` : changed;
}
