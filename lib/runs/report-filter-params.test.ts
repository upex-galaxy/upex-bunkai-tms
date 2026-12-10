import { describe, expect, test } from 'bun:test';
import {
  isInvertedDateRange,
  mergeReportFiltersIntoParams,
  reportFiltersDiffer,
  reportFiltersFromSearchParams,
  reportFiltersToParams,
  searchParamsToRecord,
} from './report-filter-params';
import { EMPTY_REPORT_FILTERS } from './report-view';

const MODULE_ID = '3f2b8c1e-9d4a-4b7e-8a61-2c5d9e0f7a13';
const KNOWN = new Set([MODULE_ID]);

describe('reportFiltersFromSearchParams', () => {
  test('restores every axis from a full address', () => {
    const filters = reportFiltersFromSearchParams({
      from: '2026-11-01',
      to: '2026-11-15',
      module: MODULE_ID,
      status: 'failed,aborted',
      executor: 'human',
      branch: 'release/2.4',
    }, KNOWN);
    expect(filters).toEqual({
      dateFrom: '2026-11-01',
      dateTo: '2026-11-15',
      moduleId: MODULE_ID,
      status: ['failed', 'aborted'],
      executor: ['human'],
      branch: 'release/2.4',
    });
  });

  test('an empty address gives the empty filters', () => {
    expect(reportFiltersFromSearchParams({}, KNOWN)).toEqual(EMPTY_REPORT_FILTERS);
  });

  test('drops an unknown status and keeps the valid one of the same value', () => {
    expect(reportFiltersFromSearchParams({ status: 'failed,exploded' }, KNOWN).status).toEqual(['failed']);
    expect(reportFiltersFromSearchParams({ status: 'running' }, KNOWN).status).toEqual([]);
  });

  test('drops an unknown executor and keeps the valid ones', () => {
    expect(reportFiltersFromSearchParams({ executor: 'human,robot,ci' }, KNOWN).executor).toEqual(['human', 'ci']);
  });

  test('ignores empty, repeated and whitespace values', () => {
    expect(reportFiltersFromSearchParams({ status: '', executor: ',', branch: '   ' }, KNOWN)).toEqual(EMPTY_REPORT_FILTERS);
    expect(reportFiltersFromSearchParams({ status: 'failed,failed,failed' }, KNOWN).status).toEqual(['failed']);
    expect(reportFiltersFromSearchParams({ status: ['failed', 'passed'] }, KNOWN).status).toEqual(['failed']);
  });

  test.each(['2026-02-30', '2026-13-01', '2026-11-1', 'yesterday', ''])('ignores the impossible date %p', (bad) => {
    const filters = reportFiltersFromSearchParams({ from: bad, to: bad, status: 'failed' }, KNOWN);
    expect(filters.dateFrom).toBeNull();
    expect(filters.dateTo).toBeNull();
    expect(filters.status).toEqual(['failed']);
  });

  test('accepts a leap day', () => {
    expect(reportFiltersFromSearchParams({ from: '2028-02-29' }, KNOWN).dateFrom).toBe('2028-02-29');
  });

  test('ignores a module of another Project, an archived one and junk', () => {
    const other = '11111111-2222-4333-8444-555555555555';
    for (const value of [other, 'not-a-uuid', '']) {
      expect(reportFiltersFromSearchParams({ module: value, status: 'failed' }, KNOWN)).toEqual({ ...EMPTY_REPORT_FILTERS, status: ['failed'] });
    }
  });

  test('matches a module id written in upper case', () => {
    expect(reportFiltersFromSearchParams({ module: MODULE_ID.toUpperCase() }, KNOWN).moduleId).toBe(MODULE_ID);
  });

  test('ignores a branch over 255 characters or with a control character', () => {
    expect(reportFiltersFromSearchParams({ branch: 'a'.repeat(256) }, KNOWN).branch).toBeNull();
    expect(reportFiltersFromSearchParams({ branch: `a${String.fromCharCode(0)}b` }, KNOWN).branch).toBeNull();
    expect(reportFiltersFromSearchParams({ branch: 'a'.repeat(255) }, KNOWN).branch).toBe('a'.repeat(255));
  });

  test('keeps an inverted range as chosen', () => {
    const filters = reportFiltersFromSearchParams({ from: '2026-11-15', to: '2026-11-01' }, KNOWN);
    expect(filters.dateFrom).toBe('2026-11-15');
    expect(filters.dateTo).toBe('2026-11-01');
    expect(isInvertedDateRange(filters)).toBe(true);
  });

  test('does not read inherited property names as filters', () => {
    const params = searchParamsToRecord(new URLSearchParams('__proto__=x&constructor=y&status=failed'));
    expect(reportFiltersFromSearchParams(params, KNOWN)).toEqual({ ...EMPTY_REPORT_FILTERS, status: ['failed'] });
  });
});

describe('round trip', () => {
  test.each([
    'release/2.4',
    'feat/a&b#c%d e',
    'fix/ñandú-日本',
    'a=b+c',
  ])('keeps the branch %p through the address', (branch) => {
    const filters = { ...EMPTY_REPORT_FILTERS, branch };
    const query = reportFiltersToParams(filters).toString();
    const restored = reportFiltersFromSearchParams(searchParamsToRecord(new URLSearchParams(query)), KNOWN);
    expect(restored.branch).toBe(branch);
  });

  test('writes only the axes that are set', () => {
    expect(reportFiltersToParams(EMPTY_REPORT_FILTERS).toString()).toBe('');
    expect(reportFiltersToParams({ ...EMPTY_REPORT_FILTERS, dateFrom: '2026-11-01' }).toString()).toBe('from=2026-11-01');
  });

  test('all five filters restore together', () => {
    const filters = {
      dateFrom: '2026-11-01',
      dateTo: '2026-11-15',
      moduleId: MODULE_ID,
      status: ['failed'],
      executor: ['agent', 'ci'],
      branch: 'main',
    };
    const query = reportFiltersToParams(filters).toString();
    expect(reportFiltersFromSearchParams(searchParamsToRecord(new URLSearchParams(query)), KNOWN)).toEqual(filters);
  });
});

describe('mergeReportFiltersIntoParams', () => {
  test('replaces only this page\'s keys and keeps the unrelated one', () => {
    const merged = mergeReportFiltersIntoParams(new URLSearchParams('ref=email&status=passed&from=2026-01-01'), { ...EMPTY_REPORT_FILTERS, status: ['failed'] });
    expect(merged.get('ref')).toBe('email');
    expect(merged.get('status')).toBe('failed');
    expect(merged.has('from')).toBe(false);
  });

  test('clearing removes every filter key and nothing else', () => {
    const merged = mergeReportFiltersIntoParams(new URLSearchParams('ref=email&status=failed&branch=main&module=x&executor=ci&to=2026-01-01'), EMPTY_REPORT_FILTERS);
    expect(merged.toString()).toBe('ref=email');
  });
});

describe('reportFiltersDiffer', () => {
  test('is false for the same choices and true otherwise', () => {
    expect(reportFiltersDiffer(EMPTY_REPORT_FILTERS, { ...EMPTY_REPORT_FILTERS })).toBe(false);
    expect(reportFiltersDiffer(EMPTY_REPORT_FILTERS, { ...EMPTY_REPORT_FILTERS, branch: 'main' })).toBe(true);
  });
});
