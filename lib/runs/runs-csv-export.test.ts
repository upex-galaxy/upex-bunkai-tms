import type { RunExportRow } from './runs-csv-export';
import { UTF8_BOM } from '@lib/atcs/csv-export';
import { describe, expect, it } from 'bun:test';
import {
  chunkStream,
  formatUtcTimestamp,
  renderRunsCsvChunks,
  RUNS_CSV_BATCH_ROWS,
  RUNS_EXPORT_MAX_ROWS,
  runsExportFilename,
} from './runs-csv-export';

const HEADER = 'Run ID,Test,Branch,Module,Environment,Executor,Mode,Outcome,Ran (UTC),Finished (UTC)';

function row(overrides: Partial<RunExportRow> = {}): RunExportRow {
  return {
    id: '7f3c2a10-1b2c-4d5e-8f90-a1b2c3d4e5f6',
    test_title: 'Checkout happy path',
    branch: 'main',
    module_name: 'Checkout',
    environment_name: 'Staging',
    executor_mode: 'human',
    status: 'passed',
    started_at: '2026-11-30T09:15:04.123+00:00',
    finished_at: '2026-11-30T09:20:00+00:00',
    ...overrides,
  };
}

async function streamedBytes(rows: RunExportRow[]): Promise<Uint8Array> {
  return new Uint8Array(await new Response(chunkStream(renderRunsCsvChunks(rows))).arrayBuffer());
}

async function streamedFile(rows: RunExportRow[]): Promise<string> {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await streamedBytes(rows));
}

async function renderRunsCsv(rows: RunExportRow[]): Promise<string> {
  return (await streamedFile(rows)).slice(UTF8_BOM.length);
}

function records(csv: string): string[] {
  return csv.split('\r\n').slice(0, -1);
}

describe('renderRunsCsvChunks', () => {
  it('writes the fixed header and one record per Run with CRLF delimiters', async () => {
    const csv = await renderRunsCsv([row()]);
    expect(records(csv)).toEqual([
      HEADER,
      '7f3c2a10-1b2c-4d5e-8f90-a1b2c3d4e5f6,Checkout happy path,main,Checkout,Staging,Human,Manual,Passed,2026-11-30 09:15:04,2026-11-30 09:20:00',
    ]);
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('writes a header-only file for zero Runs', async () => {
    expect(await renderRunsCsv([])).toBe(`${HEADER}\r\n`);
  });

  it('labels every executor, mode and outcome', async () => {
    const csv = await renderRunsCsv([
      row({ executor_mode: 'agent', status: 'failed' }),
      row({ executor_mode: 'ci', status: 'aborted' }),
      row({ executor_mode: 'human', status: 'running', finished_at: null }),
    ]);
    const cells = records(csv).slice(1).map(r => r.split(',').slice(5, 10));
    expect(cells).toEqual([
      ['Agent', 'Automated', 'Failed', '2026-11-30 09:15:04', '2026-11-30 09:20:00'],
      ['CI', 'Automated', 'Aborted', '2026-11-30 09:15:04', '2026-11-30 09:20:00'],
      ['Human', 'Manual', 'Running', '2026-11-30 09:15:04', ''],
    ]);
  });

  it('leaves empty cells for a missing branch, module, environment and finish', async () => {
    const csv = await renderRunsCsv([row({ branch: null, module_name: null, environment_name: null, finished_at: null })]);
    expect(records(csv)[1]).toBe('7f3c2a10-1b2c-4d5e-8f90-a1b2c3d4e5f6,Checkout happy path,,,,Human,Manual,Passed,2026-11-30 09:15:04,');
  });

  it('quotes commas, double quotes and line breaks and keeps accented text', async () => {
    const csv = await renderRunsCsv([row({ test_title: 'Validación "pago", paso\n2', module_name: 'Módulo, uno' })]);
    expect(csv).toContain('"Validación ""pago"", paso\n2",main,"Módulo, uno",Staging');
  });

  it('neutralises formula-like text in every text column', async () => {
    const csv = await renderRunsCsv([row({ test_title: '=HYPERLINK("x")', branch: '+cmd', module_name: '-1', environment_name: '@SUM(A1)' })]);
    expect(records(csv)[1]).toContain('"\'=HYPERLINK(""x"")",\'+cmd,\'-1,\'@SUM(A1)');
    const control = await renderRunsCsv([row({ test_title: '\tTab', branch: '\rCr' })]);
    expect(control).toContain('\'\tTab,"\'\rCr"');
  });
});

describe('the streamed file', () => {
  it('starts with one UTF-8 byte-order mark', async () => {
    const file = await streamedFile([row({ test_title: 'é' })]);
    expect(file.startsWith(UTF8_BOM)).toBe(true);
    expect(file.startsWith(UTF8_BOM + UTF8_BOM)).toBe(false);
  });

  it('sends the header first and the records in batches, in order', async () => {
    const rows = Array.from({ length: RUNS_CSV_BATCH_ROWS * 2 + 1 }, (_, i) => row({ id: `run-${i}` }));
    const reader = chunkStream(renderRunsCsvChunks(rows)).getReader();
    const chunks: string[] = [];
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      chunks.push(decoder.decode(read.value));
    }
    expect(chunks).toHaveLength(4);
    expect(chunks[0]).toBe(`${UTF8_BOM}${HEADER}\r\n`);
    expect(records(chunks.slice(1).join('')).map(r => r.split(',')[0])).toEqual(rows.map(r => r.id));
  });

  it('writes every one of 5,000 Runs in the shape of BK-3032, multibyte Module and Environment included', async () => {
    const rows = Array.from({ length: RUNS_EXPORT_MAX_ROWS }, (_, i) => row({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      test_title: 'T'.repeat(200),
      branch: '分'.repeat(255),
      module_name: '分'.repeat(80),
      environment_name: '分'.repeat(50),
    }));
    const bytes = await streamedBytes(rows);
    expect(bytes.byteLength).toBeGreaterThan(4_500_000);
    const ids = records(new TextDecoder().decode(bytes)).slice(1).map(r => r.split(',')[0]);
    expect(new Set(ids).size).toBe(RUNS_EXPORT_MAX_ROWS);
  });

  it('writes every one of 5,000 Runs at every field limit in four-byte characters', async () => {
    const rows = Array.from({ length: RUNS_EXPORT_MAX_ROWS }, (_, i) => row({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      test_title: '😀'.repeat(200),
      branch: '😀'.repeat(255),
      module_name: '😀'.repeat(100),
      environment_name: '😀'.repeat(60),
    }));
    const csv = new TextDecoder().decode(await streamedBytes(rows));
    expect(records(csv)).toHaveLength(RUNS_EXPORT_MAX_ROWS + 1);
    expect(records(csv).at(-1)?.startsWith('00000000-0000-4000-8000-000000004999,')).toBe(true);
  });
});

describe('formatUtcTimestamp', () => {
  it('renders any offset as UTC YYYY-MM-DD HH:mm:ss', () => {
    expect(formatUtcTimestamp('2026-12-01T01:30:59.999-03:00')).toBe('2026-12-01 04:30:59');
    expect(formatUtcTimestamp(null)).toBe('');
  });
});

describe('runsExportFilename', () => {
  it('stamps the slug with the UTC date and time', () => {
    expect(runsExportFilename('checkout-revamp', new Date('2026-12-01T04:05:06.789Z'))).toBe('checkout-revamp-runs-20261201-040506.csv');
  });

  it('reduces the slug to safe characters', () => {
    expect(runsExportFilename('Bad"; name/../x', new Date('2026-12-01T00:00:00Z'))).toBe('badnamex-runs-20261201-000000.csv');
    expect(runsExportFilename('"";', new Date('2026-12-01T00:00:00Z'))).toBe('project-runs-20261201-000000.csv');
  });
});
