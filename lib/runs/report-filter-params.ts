import type { ReportExecutor, ReportStatus } from './report-constants';
import type { ReportFilterState } from './report-view';
import { isValidDateParam } from '@lib/traceability/chain-view';
import { REPORT_EXECUTOR_VALUES, REPORT_STATUS_VALUES } from './report-constants';

// BK-2549 — the Project Test Runs page's filters as address parameters, in the
// same flat shape as the BK-443 lists: `from`, `to`, `module`, `status`,
// `executor` (comma lists) and `branch`. Mode is a preset over the Executor
// choice, so it has no parameter of its own. Shared by the server page (the
// first paint is already the filtered list) and the client view (which mirrors
// the address). Pure, no framework imports.

export const REPORT_FILTER_PARAM_KEYS = ['from', 'to', 'module', 'status', 'executor', 'branch'] as const;

const BRANCH_MAX_LENGTH = 255;
const CONTROL_CHARACTER = /\p{Cc}/u;

type RawSearchParams = Record<string, string | string[] | undefined>;

function pick<T extends string>(csv: string | undefined, allowed: readonly T[]): T[] {
  const wanted = new Set((csv ?? '').split(',').map(v => v.trim()));
  return allowed.filter(v => wanted.has(v));
}

function firstValue(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

function dateOrNull(value: string | undefined): string | null {
  return value !== undefined && isValidDateParam(value) ? value : null;
}

function branchOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '' || trimmed.length > BRANCH_MAX_LENGTH || CONTROL_CHARACTER.test(trimmed)) { return null; }
  return trimmed;
}

// Lenient on purpose: every axis is judged alone, so one junk value never
// takes the valid ones of the same address down with it. A module that is not
// one of the Project's active Modules falls back to "all modules".
export function reportFiltersFromSearchParams(searchParams: RawSearchParams, knownModuleIds: ReadonlySet<string>): ReportFilterState {
  const moduleRaw = firstValue(searchParams.module)?.trim().toLowerCase();
  return {
    dateFrom: dateOrNull(firstValue(searchParams.from)),
    dateTo: dateOrNull(firstValue(searchParams.to)),
    moduleId: moduleRaw !== undefined && knownModuleIds.has(moduleRaw) ? moduleRaw : null,
    status: pick<ReportStatus>(firstValue(searchParams.status), REPORT_STATUS_VALUES),
    executor: pick<ReportExecutor>(firstValue(searchParams.executor), REPORT_EXECUTOR_VALUES),
    branch: branchOrNull(firstValue(searchParams.branch)),
  };
}

export function reportFiltersToParams(filters: ReportFilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.dateFrom !== null) { params.set('from', filters.dateFrom); }
  if (filters.dateTo !== null) { params.set('to', filters.dateTo); }
  if (filters.moduleId !== null) { params.set('module', filters.moduleId); }
  if (filters.status.length > 0) { params.set('status', filters.status.join(',')); }
  if (filters.executor.length > 0) { params.set('executor', filters.executor.join(',')); }
  if (filters.branch !== null) { params.set('branch', filters.branch); }
  return params;
}

// Clears exactly this page's keys and writes the current choices, leaving every
// other parameter of the address alone.
export function mergeReportFiltersIntoParams(params: URLSearchParams, filters: ReportFilterState): URLSearchParams {
  const merged = new URLSearchParams(params);
  for (const key of REPORT_FILTER_PARAM_KEYS) { merged.delete(key); }
  for (const [key, value] of reportFiltersToParams(filters)) { merged.set(key, value); }
  return merged;
}

export function reportFiltersDiffer(a: ReportFilterState, b: ReportFilterState): boolean {
  return reportFiltersToParams(a).toString() !== reportFiltersToParams(b).toString();
}

export function isInvertedDateRange(filters: ReportFilterState): boolean {
  return filters.dateFrom !== null && filters.dateTo !== null && filters.dateTo < filters.dateFrom;
}

export function searchParamsToRecord(params: URLSearchParams): RawSearchParams {
  const record: Record<string, string> = {};
  for (const [key, value] of params) {
    if (!Object.hasOwn(record, key)) { record[key] = value; }
  }
  return record;
}
