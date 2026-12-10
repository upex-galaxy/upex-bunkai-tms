import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { toast } = await import('sonner');
const { DownloadJunitButton, JUNIT_DOWNLOAD_FAILED_MESSAGE, junitFilenameFrom } = await import('./DownloadJunitButton');

const RUN_ID = '1a2b3c4d-2222-4333-8444-555555555555';
const FILENAME = 'checkout-run-1a2b3c4d-junit.xml';

const realFetch = globalThis.fetch;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let saved: string[];
let respond: (response: Response | Error) => void;
let requested: string[];

beforeEach(() => {
  saved = [];
  requested = [];
  globalThis.fetch = (async (input: string) => {
    requested.push(input);
    return new Promise<Response>((resolve, reject) => {
      respond = r => (r instanceof Error ? reject(r) : resolve(r));
    });
  }) as unknown as typeof fetch;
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
  return container.querySelector('[data-testid="runner-download-junit-button"]') as HTMLButtonElement;
}

async function renderAndClick() {
  await act(async () => root.render(createElement(DownloadJunitButton, { runId: RUN_ID })));
  await act(async () => button().click());
}

describe('DownloadJunitButton', () => {
  it('reads "Download JUnit XML" and asks the Run report route', async () => {
    await act(async () => root.render(createElement(DownloadJunitButton, { runId: RUN_ID })));
    expect(button().textContent).toBe('Download JUnit XML');
    await act(async () => button().click());
    expect(requested).toEqual([`/api/v1/runs/${RUN_ID}/junit`]);
  });

  it('reads "Downloading…" and cannot be chosen again until the file arrives', async () => {
    await renderAndClick();
    expect(button().textContent).toBe('Downloading…');
    expect(button().disabled).toBe(true);
    expect(button().getAttribute('aria-busy')).toBe('true');
    await act(async () => button().click());
    expect(requested).toHaveLength(1);
  });

  it('saves the file under the server name and confirms it by name', async () => {
    const success = spyOn(toast, 'success').mockImplementation(() => 1);
    await renderAndClick();
    await act(async () => respond(new Response('<testsuites/>', {
      headers: { 'content-type': 'application/xml', 'content-disposition': `attachment; filename="${FILENAME}"` },
    })));
    expect(saved).toEqual([FILENAME]);
    expect(success).toHaveBeenCalledWith('JUnit XML report downloaded', { description: `Saved as ${FILENAME}.` });
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe('Download JUnit XML');
  });

  it('explains a dropped connection, saves nothing and is available again', async () => {
    const failure = spyOn(toast, 'error').mockImplementation(() => 1);
    await renderAndClick();
    await act(async () => respond(new TypeError('Failed to fetch')));
    expect(saved).toEqual([]);
    expect(failure).toHaveBeenCalledWith(JUNIT_DOWNLOAD_FAILED_MESSAGE);
    expect(button().disabled).toBe(false);
  });

  it('shows the server message when the route refuses, and saves nothing', async () => {
    const failure = spyOn(toast, 'error').mockImplementation(() => 1);
    await renderAndClick();
    await act(async () => respond(Response.json(
      { error: { code: 'conflict', message: 'This run is still running. Finish or abort it to download its report.' } },
      { status: 409 },
    )));
    expect(saved).toEqual([]);
    expect(failure).toHaveBeenCalledWith('This run is still running. Finish or abort it to download its report.');
  });

  it('still saves the file and warns when the server says an upload would refuse it', async () => {
    const success = spyOn(toast, 'success').mockImplementation(() => 1);
    const warning = spyOn(toast, 'warning').mockImplementation(() => 1);
    const message = 'This report cannot be uploaded back to Bunkai: it has 1100 testcases and an upload accepts at most 1000.';
    await renderAndClick();
    await act(async () => respond(new Response('<testsuites/>', {
      headers: { 'content-type': 'application/xml', 'content-disposition': `attachment; filename="${FILENAME}"`, 'x-bunkai-import-warning': message },
    })));
    expect(saved).toEqual([FILENAME]);
    expect(success).toHaveBeenCalledWith('JUnit XML report downloaded', { description: `Saved as ${FILENAME}.` });
    expect(warning).toHaveBeenCalledWith(message);
  });

  it('saves a streamed file that arrives in several chunks, under the server name', async () => {
    const success = spyOn(toast, 'success').mockImplementation(() => 1);
    const parts = ['<?xml version="1.0" encoding="UTF-8"?>\n', '<testsuites>', '</testsuites>\n'];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) {
          controller.enqueue(new TextEncoder().encode(part));
        }
        controller.close();
      },
    });
    await renderAndClick();
    await act(async () => respond(new Response(body, {
      headers: { 'content-type': 'application/xml', 'content-disposition': `attachment; filename="${FILENAME}"` },
    })));
    expect(saved).toEqual([FILENAME]);
    expect(success).toHaveBeenCalledWith('JUnit XML report downloaded', { description: `Saved as ${FILENAME}.` });
  });

  it('saves nothing and explains the failure when the stream breaks mid-file', async () => {
    const failure = spyOn(toast, 'error').mockImplementation(() => 1);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<testsuites>'));
        controller.error(new TypeError('network error'));
      },
    });
    await renderAndClick();
    await act(async () => respond(new Response(body, {
      headers: { 'content-type': 'application/xml', 'content-disposition': `attachment; filename="${FILENAME}"` },
    })));
    expect(saved).toEqual([]);
    expect(failure).toHaveBeenCalledWith(JUNIT_DOWNLOAD_FAILED_MESSAGE);
    expect(button().disabled).toBe(false);
  });
});

describe('junitFilenameFrom', () => {
  it('reads the attachment file name, with a fallback', () => {
    expect(junitFilenameFrom(`attachment; filename="${FILENAME}"`)).toBe(FILENAME);
    expect(junitFilenameFrom(null)).toBe('run-junit.xml');
  });
});
