import { JUNIT_MAX_BYTES, JUNIT_MAX_ENTRIES, JUNIT_MESSAGE_MAX, JUNIT_TEXT_MAX } from '@lib/runs/junit-report';

export const JUNIT_CHUNK_BYTES = 256 * 1024;

export interface JunitExportStep {
  position: number
  status: string
  note: string | null
}

export interface JunitExportAtc {
  position: number
  title: string
  steps: JunitExportStep[]
}

export interface JunitExportUnmatched {
  index: number
  name: string
  classname: string
  result: string
}

export interface JunitExportRun {
  id: string
  status: string
  executorMode: string
  environment: string | null
  abortReason: string | null
  branch: string | null
  commit: string | null
  pipelineName: string | null
  pipelineUrl: string | null
  testTitle: string
  startedAt: string
  finishedAt: string | null
  atcs: JunitExportAtc[]
  unmatched: JunitExportUnmatched[]
}

export interface ExpandedRunForExport {
  id: string
  status: string
  executor_mode: string
  environment_name?: string | null
  abort_reason?: string | null
  branch?: string | null
  commit?: string | null
  pipeline_name?: string | null
  pipeline_url?: string | null
  report?: { unmapped?: JunitExportUnmatched[] | null } | null
  test_title: string
  started_at: string
  finished_at: string | null
  atcs: { position: number, atc_title: string, steps: JunitExportStep[] }[]
}

export type JunitTestcaseResult
  = | { kind: 'passed' }
    | { kind: 'failure', message: string }
    | { kind: 'skipped', message: 'Blocked' | 'Not run' };

export interface JunitExport {
  xml: string
  tests: number
  failures: number
  skipped: number
}

export function toJunitExportRun(run: ExpandedRunForExport): JunitExportRun {
  return {
    id: run.id,
    status: run.status,
    executorMode: run.executor_mode,
    environment: run.environment_name ?? null,
    abortReason: run.abort_reason ?? null,
    branch: run.branch ?? null,
    commit: run.commit ?? null,
    pipelineName: run.pipeline_name ?? null,
    pipelineUrl: run.pipeline_url ?? null,
    testTitle: run.test_title,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    atcs: run.atcs.map(atc => ({
      position: atc.position,
      title: atc.atc_title,
      steps: atc.steps.map(step => ({ position: step.position, status: step.status, note: step.note })),
    })),
    unmatched: (run.report?.unmapped ?? []).map(entry => ({
      index: entry.index,
      name: entry.name,
      classname: entry.classname,
      result: entry.result,
    })),
  };
}

// eslint-disable-next-line no-control-regex -- strips the characters XML 1.0 forbids, plus 0x7F and lone surrogates
const NOT_XML_CHARS = /[\u0000-\u0008\v\f\u000E-\u001F\u007F\uD800-\uDFFF￾￿]/gu;

export function stripNonXml(value: string): string {
  return value.replace(NOT_XML_CHARS, '');
}

export function cutCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : value;
}

function clean(value: string, max?: number): string {
  const stripped = stripNonXml(value);
  return max === undefined ? stripped : cutCodePoints(stripped, max);
}

const ATTRIBUTE_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  '\'': '&apos;',
  '\t': '&#9;',
  '\n': '&#10;',
  '\r': '&#13;',
};

function attribute(value: string): string {
  return value.replace(/[&<>"'\t\n\r]/g, char => ATTRIBUTE_ESCAPES[char] ?? char);
}

function byPosition<T extends { position: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.position - b.position);
}

export function testcaseResult(steps: JunitExportStep[]): JunitTestcaseResult {
  const ordered = byPosition(steps);
  const failed = ordered.filter(step => step.status === 'failed');
  if (failed.length > 0) {
    const lines = failed.map((step) => {
      const note = step.note === null ? '' : stripNonXml(step.note).trim();
      return note === '' ? `Step ${step.position} failed` : `Step ${step.position} failed: ${note}`;
    });
    return { kind: 'failure', message: cutCodePoints(lines.join('\n'), JUNIT_MESSAGE_MAX) };
  }
  if (ordered.some(step => step.status === 'blocked')) {
    return { kind: 'skipped', message: 'Blocked' };
  }
  if (ordered.length > 0 && ordered.every(step => step.status === 'passed')) {
    return { kind: 'passed' };
  }
  return { kind: 'skipped', message: 'Not run' };
}

function isoSecond(value: string): string {
  return new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function durationSeconds(startedAt: string, finishedAt: string | null): number | null {
  if (finishedAt === null) {
    return null;
  }
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null;
}

function properties(run: JunitExportRun): [string, string][] {
  const details: [string, string | null][] = [
    ['bunkai.run_id', run.id],
    ['bunkai.status', run.status],
    ['bunkai.executor_mode', run.executorMode],
    ['bunkai.environment', run.environment],
    ['bunkai.abort_reason', run.abortReason],
    ['bunkai.branch', run.branch],
    ['bunkai.commit', run.commit],
    ['bunkai.pipeline_name', run.pipelineName],
    ['bunkai.pipeline_url', run.pipelineUrl],
  ];
  const present = details
    .filter((pair): pair is [string, string] => pair[1] !== null && pair[1] !== '')
    .map(([name, value]): [string, string] => [name, clean(value)]);
  const unmatched = [...run.unmatched]
    .sort((a, b) => a.index - b.index)
    .flatMap((entry): [string, string][] => [
      [`bunkai.unmatched.${entry.index}.name`, clean(entry.name)],
      [`bunkai.unmatched.${entry.index}.classname`, clean(entry.classname)],
      [`bunkai.unmatched.${entry.index}.result`, clean(entry.result)],
    ]);
  return [...present, ...unmatched];
}

export function renderJunitReport(run: JunitExportRun): JunitExport {
  const classname = clean(run.testTitle, JUNIT_TEXT_MAX);
  const cases = byPosition(run.atcs).map(atc => ({ name: clean(atc.title, JUNIT_TEXT_MAX), result: testcaseResult(atc.steps) }));
  const failures = cases.filter(c => c.result.kind === 'failure').length;
  const skipped = cases.filter(c => c.result.kind === 'skipped').length;
  const time = durationSeconds(run.startedAt, run.finishedAt);

  const suiteAttributes = [
    `name="${attribute(classname)}"`,
    `tests="${cases.length}"`,
    `failures="${failures}"`,
    `skipped="${skipped}"`,
    'errors="0"',
    `timestamp="${isoSecond(run.startedAt)}"`,
    ...(time === null ? [] : [`time="${time}"`]),
  ].join(' ');

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<testsuites>',
    `  <testsuite ${suiteAttributes}>`,
    '    <properties>',
    ...properties(run).map(([name, value]) => `      <property name="${attribute(name)}" value="${attribute(value)}"/>`),
    '    </properties>',
    ...cases.map(({ name, result }) => {
      const open = `    <testcase name="${attribute(name)}" classname="${attribute(classname)}"`;
      if (result.kind === 'passed') {
        return `${open}/>`;
      }
      const child = result.kind === 'failure'
        ? `<failure message="${attribute(result.message)}"/>`
        : `<skipped message="${result.message}"/>`;
      return `${open}>\n      ${child}\n    </testcase>`;
    }),
    '  </testsuite>',
    '</testsuites>',
    '',
  ];
  return { xml: lines.join('\n'), tests: cases.length, failures, skipped };
}

export function junitImportWarning(tests: number, bytes: number): string | null {
  const reasons: string[] = [];
  if (tests > JUNIT_MAX_ENTRIES) {
    reasons.push(`it has ${tests} testcases and an upload accepts at most ${JUNIT_MAX_ENTRIES}`);
  }
  if (bytes > JUNIT_MAX_BYTES) {
    reasons.push(`it is larger than the ${JUNIT_MAX_BYTES / (1024 * 1024)} MB an upload accepts`);
  }
  return reasons.length === 0 ? null : `This report cannot be uploaded back to Bunkai: ${reasons.join(' and ')}.`;
}

export function junitChunks(xml: string): Uint8Array[] {
  const bytes = new TextEncoder().encode(xml);
  const chunks: Uint8Array[] = [];
  for (let start = 0; start < bytes.byteLength; start += JUNIT_CHUNK_BYTES) {
    chunks.push(bytes.subarray(start, start + JUNIT_CHUNK_BYTES));
  }
  return chunks;
}

export function junitReportFilename(projectSlug: string, runId: string): string {
  const slug = projectSlug.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'project';
  return `${slug}-run-${runId.slice(0, 8)}-junit.xml`;
}
