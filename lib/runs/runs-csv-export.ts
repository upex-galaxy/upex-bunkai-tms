import { csvRow, withUtf8Bom } from '@lib/atcs/csv-export';
import { deriveRunMode, RUN_MODE_LABEL } from '@lib/runs/run-mode';

export const RUNS_EXPORT_MAX_ROWS = 5000;
export const RUNS_EXPORT_TOO_MANY_MESSAGE = 'More than 5,000 runs match. Narrow the filters and export again.';
export const RUNS_CSV_BATCH_ROWS = 500;

export interface RunExportRow {
  id: string
  test_title: string
  branch: string | null
  module_name: string | null
  environment_name: string | null
  executor_mode: string
  status: string
  started_at: string
  finished_at: string | null
}

export const RUNS_CSV_HEADER = ['Run ID', 'Test', 'Branch', 'Module', 'Environment', 'Executor', 'Mode', 'Outcome', 'Ran (UTC)', 'Finished (UTC)'];

const EXECUTOR_LABEL: Record<string, string> = { human: 'Human', agent: 'Agent', ci: 'CI' };
const OUTCOME_LABEL: Record<string, string> = { passed: 'Passed', failed: 'Failed', aborted: 'Aborted', running: 'Running' };

export function formatUtcTimestamp(iso: string | null): string {
  return iso === null ? '' : new Date(iso).toISOString().slice(0, 19).replace('T', ' ');
}

function runCsvRecord(row: RunExportRow): string {
  return `${csvRow([
    row.id,
    row.test_title,
    row.branch ?? '',
    row.module_name ?? '',
    row.environment_name ?? '',
    EXECUTOR_LABEL[row.executor_mode] ?? row.executor_mode,
    RUN_MODE_LABEL[deriveRunMode(row.executor_mode)],
    OUTCOME_LABEL[row.status] ?? row.status,
    formatUtcTimestamp(row.started_at),
    formatUtcTimestamp(row.finished_at),
  ])}\r\n`;
}

export function renderRunsCsvChunks(rows: RunExportRow[]): Uint8Array[] {
  const encoder = new TextEncoder();
  const chunks = [encoder.encode(withUtf8Bom(`${csvRow(RUNS_CSV_HEADER)}\r\n`))];
  for (let start = 0; start < rows.length; start += RUNS_CSV_BATCH_ROWS) {
    chunks.push(encoder.encode(rows.slice(start, start + RUNS_CSV_BATCH_ROWS).map(runCsvRecord).join('')));
  }
  return chunks;
}

export function chunkStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[next]);
      next += 1;
    },
  });
}

export function runsExportFilename(projectSlug: string, at: Date): string {
  const slug = projectSlug.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'project';
  const stamp = at.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return `${slug}-runs-${stamp}.csv`;
}
