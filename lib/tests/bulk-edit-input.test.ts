import type { TestBulkEditReport, TestBulkOutcome } from '@lib/tests/bulk-edit';
import {
  describeTestBulkChange,
  groupTestRefusals,
  parseTestBulkTagInput,
  pluralTests,
  refusedTestIds,
  testBulkSelectionProblem,
  testBulkSuccessMessage,
  testBulkTagsProblem,
} from '@lib/tests/bulk-edit-input';
import { describe, expect, test } from 'bun:test';

function outcome(id: string, kind: TestBulkOutcome['outcome'], reason: TestBulkOutcome['reason'] = null): TestBulkOutcome {
  return { test_id: id, outcome: kind, reason, tags: null, version: 1 };
}

function report(outcomes: TestBulkOutcome[]): TestBulkEditReport {
  return {
    dry_run: false,
    mode: 'add',
    requested: outcomes.length,
    changed: outcomes.filter(o => o.outcome === 'changed').length,
    unchanged: outcomes.filter(o => o.outcome === 'unchanged').length,
    refused: outcomes.filter(o => o.outcome === 'refused').length,
    outcomes,
  };
}

function distinct(count: number, prefix = 't'): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
}

describe('parseTestBulkTagInput', () => {
  test('drops empty entries, so only commas and spaces is no tag (S8)', () => {
    expect(parseTestBulkTagInput(' , ,  ,')).toEqual([]);
    expect(parseTestBulkTagInput('')).toEqual([]);
  });

  test('de-duplicates before counting, so 20 distinct plus a repeat is 20 tags (E1)', () => {
    const tags = parseTestBulkTagInput([...distinct(20), 't3'].join(', '));
    expect(tags).toHaveLength(20);
    expect(testBulkTagsProblem(tags)).toBeNull();
  });

  test('custom tags that differ in casing are two, reserved ones are one (E2)', () => {
    expect(parseTestBulkTagInput('Login, login')).toEqual(['Login', 'login']);
    expect(parseTestBulkTagInput('smoke, SMOKE')).toEqual(['smoke']);
  });

  test('keeps inner spaces after trimming the ends (E3)', () => {
    expect(parseTestBulkTagInput('  api  v2 ')).toEqual(['api  v2']);
  });

  test('only the comma separates (E5)', () => {
    expect(parseTestBulkTagInput('smoke sanity, a;b')).toEqual(['smoke sanity', 'a;b']);
  });

  test('lowercases a reserved tag and keeps a custom one as typed (E6, S15)', () => {
    expect(parseTestBulkTagInput(' Smoke ,')).toEqual(['smoke']);
    expect(parseTestBulkTagInput('SMOKE, Login')).toEqual(['smoke', 'Login']);
    expect(parseTestBulkTagInput('REGRESSION')).toEqual(['regression']);
  });
});

describe('testBulkTagsProblem', () => {
  test('names the rule an invalid entry breaks (S8)', () => {
    expect(testBulkTagsProblem([])).toBe('Enter at least one tag.');
    expect(testBulkTagsProblem(distinct(21))).toBe('Enter at most 20 tags at a time.');
    expect(testBulkTagsProblem(['x'.repeat(51)])).toBe('A tag can be at most 50 characters.');
  });

  test('accepts 20 distinct tags with one of 50 characters (S9)', () => {
    expect(testBulkTagsProblem([...distinct(19), 'x'.repeat(50)])).toBeNull();
  });

  test('counts characters, not UTF-16 units (E4)', () => {
    expect(testBulkTagsProblem(['a'.repeat(49)])).toBeNull();
    expect(testBulkTagsProblem(['😀'.repeat(50)])).toBeNull();
    expect(testBulkTagsProblem(['😀'.repeat(51)])).toBe('A tag can be at most 50 characters.');
  });
});

describe('testBulkSelectionProblem', () => {
  test('allows 1 to 200 and names how many to deselect above (S10, E12, E13)', () => {
    expect(testBulkSelectionProblem(1)).toBeNull();
    expect(testBulkSelectionProblem(199)).toBeNull();
    expect(testBulkSelectionProblem(200)).toBeNull();
    expect(testBulkSelectionProblem(201)).toBe('You can bulk-edit at most 200 Tests at a time. Deselect 1 to continue.');
    expect(testBulkSelectionProblem(250)).toContain('Deselect 50 to continue.');
  });
});

describe('wording', () => {
  test('pluralises Tests and states the change', () => {
    expect(pluralTests(1)).toBe('1 Test');
    expect(pluralTests(3)).toBe('3 Tests');
    expect(describeTestBulkChange('add', ['smoke'])).toBe('Add tag “smoke”');
    expect(describeTestBulkChange('remove', ['smoke', 'Login'])).toBe('Remove tags “smoke”, “Login”');
  });

  test('success names the unchanged Tests only when there are some (PO-5)', () => {
    expect(testBulkSuccessMessage(report([outcome('a', 'changed'), outcome('b', 'changed')]))).toBe('2 Tests changed.');
    expect(testBulkSuccessMessage(report([outcome('a', 'changed'), outcome('b', 'unchanged')]))).toBe('1 Test changed. 1 already as requested.');
  });
});

describe('refusals', () => {
  test('groups by reason in the vocabulary order and keeps the refused ids', () => {
    const r = report([
      outcome('a', 'refused', 'tags_limit_exceeded'),
      outcome('b', 'changed'),
      outcome('c', 'refused', 'archived'),
      outcome('d', 'refused', 'write_failed'),
    ]);
    expect(groupTestRefusals(r).map(g => [g.reason, g.label, g.outcomes.map(o => o.test_id)])).toEqual([
      ['archived', 'Archived', ['c']],
      ['tags_limit_exceeded', 'Would pass 20 tags', ['a']],
      ['write_failed', 'Could not be saved', ['d']],
    ]);
    expect(refusedTestIds(r)).toEqual(['a', 'c', 'd']);
  });

  test('an unknown reason reads as could not be saved', () => {
    const r = report([{ ...outcome('a', 'refused'), reason: 'mystery' as never }]);
    expect(groupTestRefusals(r)[0]?.label).toBe('Could not be saved');
  });
});
