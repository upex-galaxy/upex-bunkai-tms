import type { ReportFilterState } from '@lib/runs/report-view';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { toast } = await import('sonner');
const { EMPTY_REPORT_FILTERS } = await import('@lib/runs/report-view');
const { ExportRunsCsvButton, RUNS_EXPORT_FAILED_MESSAGE, runsCsvFilenameFrom } = await import('./ExportRunsCsvButton');

const PROJECT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const FILENAME = 'checkout-runs-20261201-140309.csv';
const FILTERS: ReportFilterState = { ...EMPTY_REPORT_FILTERS, dateFrom: '2026-11-01', status: ['failed'], executor: ['agent', 'ci'], branch: 'release/1.2' };

const realFetch = globalThis.fetch;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let saved: string[];
let blobs: Blob[];
let respond: (response: Response | Error) => void;
let requested: string[];

beforeEach(() => {
  saved = [];
  blobs = [];
  requested = [];
  globalThis.fetch = (async (input: string) => {
    requested.push(input);
    return new Promise<Response>((resolve, reject) => {
      respond = r => (r instanceof Error ? reject(r) : resolve(r));
    });
  }) as unknown as typeof fetch;
  spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    blobs.push(blob as Blob);
    return 'blob:export';
  });
  spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = realFetch;
});

function button(): HTMLButtonElement {
  return container.querySelector('[data-testid="report-export-csv"]') as HTMLButtonElement;
}

async function renderAndClick(filters: ReportFilterState = FILTERS) {
  await act(async () => root.render(createElement(ExportRunsCsvButton, { projectId: PROJECT_ID, resolveFilters: () => filters })));
  await act(async () => button().click());
}

describe('ExportRunsCsvButton', () => {
  it('reads "Export CSV" and asks the export route with the applied filters and no paging', async () => {
    await renderAndClick();
    expect(requested).toEqual([`/api/v1/projects/${PROJECT_ID}/runs/export?date_from=2026-11-01&status=failed&executor=agent&executor=ci&branch=release%2F1.2`]);
  });

  it('asks for the whole Project when no filter is applied', async () => {
    await renderAndClick(EMPTY_REPORT_FILTERS);
    expect(requested).toEqual([`/api/v1/projects/${PROJECT_ID}/runs/export`]);
  });

  it('reads "Exporting…" and cannot be chosen again until the file arrives', async () => {
    await renderAndClick();
    expect(button().textContent).toBe('Exporting…');
    expect(button().disabled).toBe(true);
    expect(button().getAttribute('aria-busy')).toBe('true');
    await act(async () => button().click());
    expect(requested).toHaveLength(1);
  });

  it('saves one file under the server name, keeps the byte-order mark and confirms it by name', async () => {
    const success = spyOn(toast, 'success').mockImplementation(() => 1);
    await renderAndClick();
    await act(async () => respond(new Response('﻿Run ID\r\n', {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${FILENAME}"` },
    })));
    expect(saved).toEqual([FILENAME]);
    const bytes = new Uint8Array(await blobs[0].arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xEF, 0xBB, 0xBF]);
    expect(success).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledWith('Test Runs exported', { description: `Saved as ${FILENAME}.` });
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe('Export CSV');
  });

  it('shows the server message when the route refuses, saves nothing and is available again', async () => {
    const failure = spyOn(toast, 'error').mockImplementation(() => 1);
    await renderAndClick();
    await act(async () => respond(Response.json(
      { error: { code: 'export_too_large', message: 'More than 5,000 runs match. Narrow the filters and export again.' } },
      { status: 422 },
    )));
    expect(saved).toEqual([]);
    expect(failure).toHaveBeenCalledWith('More than 5,000 runs match. Narrow the filters and export again.');
    expect(button().disabled).toBe(false);
  });

  it('explains a dropped connection and saves nothing', async () => {
    const failure = spyOn(toast, 'error').mockImplementation(() => 1);
    await renderAndClick();
    await act(async () => respond(new TypeError('Failed to fetch')));
    expect(saved).toEqual([]);
    expect(failure).toHaveBeenCalledWith(RUNS_EXPORT_FAILED_MESSAGE);
  });

  it('saves nothing when the body breaks off mid-download', async () => {
    const failure = spyOn(toast, 'error').mockImplementation(() => 1);
    await renderAndClick();
    const broken = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('Run ID,'));
        controller.error(new Error('network reset'));
      },
    });
    await act(async () => respond(new Response(broken, { headers: { 'content-disposition': `attachment; filename="${FILENAME}"` } })));
    expect(saved).toEqual([]);
    expect(failure).toHaveBeenCalledWith(RUNS_EXPORT_FAILED_MESSAGE);
  });
});

describe('runsCsvFilenameFrom', () => {
  it('reads the attachment file name, with a fallback', () => {
    expect(runsCsvFilenameFrom(`attachment; filename="${FILENAME}"`)).toBe(FILENAME);
    expect(runsCsvFilenameFrom(null)).toBe('runs.csv');
  });
});
