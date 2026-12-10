import type { ExpandedRunForExport, JunitExportRun, JunitExportStep } from './junit-export';
import { ATC_TITLE_MAX } from '@lib/atcs/validation';
import { TEST_TITLE_MAX } from '@lib/tests/validation';
import { describe, expect, it } from 'bun:test';
import { buildUploadPreview } from './ci-upload';
import {
  cutCodePoints,
  JUNIT_CHUNK_BYTES,
  junitChunks,
  junitImportWarning,
  junitReportFilename,
  renderJunitReport,
  stripNonXml,
  testcaseResult,
  toJunitExportRun,
} from './junit-export';
import { JUNIT_MAX_BYTES, JUNIT_MAX_ENTRIES, readJunitReport } from './junit-report';
import { RUN_STEP_NOTE_MAX } from './validation';

const RUN_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const BUFFERED_RESPONSE_LIMIT = 4_500_000;

function step(position: number, status: string, note: string | null = null): JunitExportStep {
  return { position, status, note };
}

function run(overrides: Partial<JunitExportRun> = {}): JunitExportRun {
  return {
    id: RUN_ID,
    status: 'failed',
    executorMode: 'human',
    environment: 'Staging',
    abortReason: null,
    branch: null,
    commit: null,
    pipelineName: null,
    pipelineUrl: null,
    testTitle: 'Pay with card',
    startedAt: '2026-11-30T10:00:00.123456+00:00',
    finishedAt: '2026-11-30T10:01:30.400000+00:00',
    atcs: [
      { position: 1, title: 'Open checkout', steps: [step(1, 'passed'), step(2, 'passed')] },
      { position: 2, title: 'Fill the card form', steps: [step(1, 'passed'), step(2, 'failed', 'Card form stays disabled')] },
      { position: 3, title: 'Confirm payment', steps: [step(1, 'blocked')] },
    ],
    unmatched: [],
    ...overrides,
  };
}

function chainOf(r: JunitExportRun) {
  return r.atcs.map(atc => ({ position: atc.position, atcId: `atc-${atc.position}`, title: atc.title }));
}

function reupload(r: JunitExportRun) {
  const report = readJunitReport(renderJunitReport(r).xml);
  return buildUploadPreview({ test: { id: 't', title: r.testTitle }, environment: 'Staging', fileName: 'x.xml', chain: chainOf(r), report });
}

describe('testcaseResult: the testcase is decided by the steps', () => {
  it.each([
    ['every step passed', [step(1, 'passed'), step(2, 'passed')], { kind: 'passed' }],
    ['one failed step and the others passed', [step(1, 'passed'), step(2, 'failed')], { kind: 'failure', message: 'Step 2 failed' }],
    ['one failed step and one never executed', [step(1, 'failed'), step(2, 'skipped')], { kind: 'failure', message: 'Step 1 failed' }],
    ['one blocked step and none failed', [step(1, 'passed'), step(2, 'blocked')], { kind: 'skipped', message: 'Blocked' }],
    ['passed steps and one never executed', [step(1, 'passed'), step(2, 'pending')], { kind: 'skipped', message: 'Not run' }],
    ['no steps', [], { kind: 'skipped', message: 'Not run' }],
    ['one failed and one blocked step', [step(1, 'blocked'), step(2, 'failed')], { kind: 'failure', message: 'Step 2 failed' }],
    ['one blocked and one never executed', [step(1, 'blocked'), step(2, 'skipped')], { kind: 'skipped', message: 'Blocked' }],
    ['one blocked and one passed step', [step(1, 'passed'), step(2, 'blocked')], { kind: 'skipped', message: 'Blocked' }],
  ] as const)('%s', (_label, steps, expected) => {
    expect(testcaseResult([...steps])).toEqual(expected);
  });

  it('5.0: names the step with the number the screen shows, unpadded, and its note', () => {
    expect(testcaseResult([step(1, 'passed'), step(2, 'failed', 'Card form stays disabled')]))
      .toEqual({ kind: 'failure', message: 'Step 2 failed: Card form stays disabled' });
  });

  it('E2/E3: writes one line per failed step in step order, with the note only when there is one', () => {
    const result = testcaseResult([step(3, 'failed', 'B'), step(1, 'failed', 'A'), step(2, 'failed', '   ')]);
    expect(result).toEqual({ kind: 'failure', message: 'Step 1 failed: A\nStep 2 failed\nStep 3 failed: B' });
  });

  it('5.2: keeps a failure text of 1,999 or 2,000 characters whole and cuts 2,001 to 2,000', () => {
    const prefix = 'Step 1 failed: ';
    for (const [length, written] of [[1999, 1999], [2000, 2000], [2001, 2000]] as const) {
      const result = testcaseResult([step(1, 'failed', 'x'.repeat(length - prefix.length))]);
      if (result.kind !== 'failure') {
        throw new Error('expected a failure');
      }
      expect(Array.from(result.message)).toHaveLength(written);
      expect(result.message.endsWith('…')).toBe(length > 2000);
    }
  });
});

describe('text rules', () => {
  it('5.1: keeps 254 and 255 characters whole and cuts 256 to 254 plus an ellipsis', () => {
    expect(cutCodePoints('a'.repeat(254), 255)).toBe('a'.repeat(254));
    expect(cutCodePoints('a'.repeat(255), 255)).toBe('a'.repeat(255));
    expect(cutCodePoints('a'.repeat(256), 255)).toBe(`${'a'.repeat(254)}…`);
  });

  it('E5: cuts by code point, so an emoji at the cut is never split', () => {
    const title = `${'a'.repeat(253)}😀😀😀`;
    const cut = cutCodePoints(title, 255);
    expect(cut).toBe(`${'a'.repeat(253)}😀…`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut)).toBe(false);
  });

  it('10.1: strips characters outside XML 1.0, 0x7F and lone surrogates, and keeps tab, LF and CR', () => {
    expect(stripNonXml('a\u0000b\u0008c\u000Bd\u001Fe\u007Ff￾g￿h\uD800i\uDC00j')).toBe('abcdefghij');
    expect(stripNonXml('a\tb\nc\rd😀')).toBe('a\tb\nc\rd😀');
  });
});

describe('renderJunitReport', () => {
  it('writes one testsuite with one testcase per ATC in chain order, ATC title as name and Test title as classname', () => {
    const report = readJunitReport(renderJunitReport(run({ atcs: [...run().atcs].reverse() })).xml);
    expect(report.entries.map(e => e.name)).toEqual(['Open checkout', 'Fill the card form', 'Confirm payment']);
    expect(report.entries.every(e => e.classname === 'Pay with card')).toBe(true);
  });

  it('counts 3 tests, 1 failure, 1 skipped and 0 errors and writes no error element', () => {
    const out = renderJunitReport(run());
    expect(out.xml).toContain('tests="3" failures="1" skipped="1" errors="0"');
    expect(out.xml).not.toContain('<error');
    expect([out.tests, out.failures, out.skipped]).toEqual([3, 1, 1]);
  });

  it('E7: writes the suite name, timestamp in UTC to the second and time from start to finish, and no testcase time', () => {
    const { xml } = renderJunitReport(run());
    expect(xml).toContain('<testsuite name="Pay with card" tests="3" failures="1" skipped="1" errors="0" timestamp="2026-11-30T10:00:00Z" time="90">');
    expect(xml).not.toMatch(/<testcase[^>]*time=/);
  });

  it('writes the details of the Run as properties, and none for a detail the Run does not have', () => {
    const { xml } = renderJunitReport(run({
      status: 'aborted',
      abortReason: 'Env down',
      branch: 'main',
      commit: 'a1b2c3d',
      pipelineName: 'nightly',
      pipelineUrl: 'https://ci.example.com/p/1',
      executorMode: 'ci',
    }));
    for (const [name, value] of [
      ['bunkai.run_id', RUN_ID],
      ['bunkai.status', 'aborted'],
      ['bunkai.executor_mode', 'ci'],
      ['bunkai.environment', 'Staging'],
      ['bunkai.abort_reason', 'Env down'],
      ['bunkai.branch', 'main'],
      ['bunkai.commit', 'a1b2c3d'],
      ['bunkai.pipeline_name', 'nightly'],
      ['bunkai.pipeline_url', 'https://ci.example.com/p/1'],
    ]) {
      expect(xml).toContain(`<property name="${name}" value="${value}"/>`);
    }
    const bare = renderJunitReport(run({ environment: null })).xml;
    for (const name of ['environment', 'abort_reason', 'branch', 'commit', 'pipeline_name', 'pipeline_url']) {
      expect(bare).not.toContain(`bunkai.${name}"`);
    }
  });

  it('E6: keeps quotes and line breaks of a property value as entities', () => {
    const { xml } = renderJunitReport(run({ status: 'aborted', abortReason: 'He said\n"stop"' }));
    expect(xml).toContain('value="He said&#10;&quot;stop&quot;"');
  });

  it('writes report entries that matched no step as properties, not testcases', () => {
    const r = run({ unmatched: [
      { index: 5, name: 'extra two', classname: 'suite', result: 'fail' },
      { index: 4, name: 'extra one', classname: 'suite', result: 'pass' },
    ] });
    const { xml, tests } = renderJunitReport(r);
    expect(tests).toBe(3);
    expect(xml).toContain('<property name="bunkai.unmatched.4.name" value="extra one"/>');
    expect(xml).toContain('<property name="bunkai.unmatched.4.result" value="pass"/>');
    expect(xml).toContain('<property name="bunkai.unmatched.5.classname" value="suite"/>');
    expect(xml.indexOf('unmatched.4.name')).toBeLessThan(xml.indexOf('unmatched.5.name'));
    expect(readJunitReport(xml).entries).toHaveLength(3);
  });

  it('escapes special characters, never writes CDATA or a raw DOCTYPE, and reads the text back unchanged', () => {
    const note = 'a < b & c > d "quoted" \'single\' ñandú <!DOCTYPE html> <!ENTITY x "y">';
    const r = run({ atcs: [{ position: 1, title: 'Título <&>', steps: [step(1, 'failed', note)] }] });
    const { xml } = renderJunitReport(r);
    expect(xml).toContain('&lt;!DOCTYPE html&gt;');
    expect(xml).not.toContain('<!DOCTYPE');
    expect(xml).not.toContain('<!ENTITY');
    expect(xml).not.toContain('CDATA');
    const [entry] = readJunitReport(xml).entries;
    expect(entry.name).toBe('Título <&>');
    expect(entry.message).toBe(`Failure: Step 1 failed: ${note}`);
  });

  it('10.1: stays well-formed with illegal characters in a note and keeps a multi-line note intact', () => {
    const r = run({ atcs: [{ position: 1, title: 'A\u0000￾', steps: [step(1, 'failed', 'one\u0008\nt\two\uD800')] }] });
    const [entry] = readJunitReport(renderJunitReport(r).xml).entries;
    expect(entry.name).toBe('A');
    expect(entry.message).toBe('Failure: Step 1 failed: one\nt\two');
  });

  it('cuts ATC and Test titles at 255 code points', () => {
    const r = run({ testTitle: 'T'.repeat(300), atcs: [{ position: 1, title: 'N'.repeat(256), steps: [step(1, 'passed')] }] });
    const [entry] = readJunitReport(renderJunitReport(r).xml).entries;
    expect(entry.name).toBe(`${'N'.repeat(254)}…`);
    expect(entry.classname).toBe(`${'T'.repeat(254)}…`);
  });
});

describe('the report can be uploaded back', () => {
  it('maps every testcase to its chain step with nothing unmatched or uncovered', () => {
    const preview = reupload(run());
    expect(preview.mapped).toHaveLength(3);
    expect(preview.gaps).toHaveLength(0);
    expect(preview.unmapped).toHaveLength(0);
    expect(preview.mapped.map(m => m.entry.result)).toEqual(['pass', 'fail', 'block']);
  });

  it.each([
    ['only plain testcases', [step(1, 'passed')], 'passed'],
    ['at least one failure', [step(1, 'failed')], 'failed'],
    ['a skipped testcase', [step(1, 'skipped')], 'failed'],
  ] as const)('re-uploads %s as %s', (_label, steps, verdict) => {
    const r = run({ status: 'passed', atcs: [{ position: 1, title: 'A', steps: [...steps] }, { position: 2, title: 'B', steps: [step(1, 'passed')] }] });
    expect(reupload(r).verdict).toBe(verdict);
  });

  it('11.1: a 500-position Run with long hostile notes renders whole and reads back with every testcase', () => {
    const note = '&'.repeat(1990);
    const atcs = Array.from({ length: 500 }, (_v, i) => ({
      position: i + 1,
      title: '&'.repeat(300),
      steps: [step(1, 'failed', note)],
    }));
    const out = renderJunitReport(run({ testTitle: '&'.repeat(300), atcs }));
    expect(new TextEncoder().encode(out.xml).byteLength).toBeGreaterThan(BUFFERED_RESPONSE_LIMIT);
    expect(readJunitReport(out.xml).entries).toHaveLength(500);
  });
});

function legalWorstCase(positions: number, char: string): JunitExportRun {
  const atcTitle = char.repeat(ATC_TITLE_MAX / char.length);
  const note = char.repeat(RUN_STEP_NOTE_MAX / char.length);
  return run({
    testTitle: char.repeat(TEST_TITLE_MAX),
    atcs: Array.from({ length: positions }, (_v, i) => ({ position: i + 1, title: atcTitle, steps: [step(1, 'failed', note)] })),
  });
}

function utf8Bytes(xml: string): number {
  return new TextEncoder().encode(xml).byteLength;
}

describe('BK-3034: legal Runs outgrow the 4,500,000-byte buffered response limit', () => {
  it.each([
    ['double quotes, escaped to 6 bytes', '"', 313],
    ['CJK, 3 bytes', '試', 621],
    ['emoji, 4 bytes and 2 UTF-16 units', '😀', 850],
    ['plain ASCII', 'a', 1813],
  ] as const)('with %s at every field limit, %i chain positions pass the limit', (_label, char, positions) => {
    expect(utf8Bytes(renderJunitReport(legalWorstCase(positions, char)).xml)).toBeGreaterThan(BUFFERED_RESPONSE_LIMIT);
    expect(utf8Bytes(renderJunitReport(legalWorstCase(positions - 1, char)).xml)).toBeLessThanOrEqual(BUFFERED_RESPONSE_LIMIT);
  });
});

describe('junitChunks: the file is sent in pieces that rejoin byte for byte', () => {
  it('splits a file over the buffered limit into bounded chunks that decode back to the same XML', () => {
    const xml = renderJunitReport(legalWorstCase(500, '"')).xml;
    const chunks = junitChunks(xml);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every(chunk => chunk.byteLength > 0 && chunk.byteLength <= JUNIT_CHUNK_BYTES)).toBe(true);
    const joined = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    expect(new TextDecoder('utf-8', { fatal: true }).decode(joined)).toBe(xml);
    expect(readJunitReport(xml).entries).toHaveLength(500);
  });

  it('keeps a multibyte character whole across a chunk boundary once rejoined', () => {
    const xml = '試'.repeat(JUNIT_CHUNK_BYTES);
    const chunks = junitChunks(xml);
    expect(chunks.length).toBe(3);
    expect(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))).toBe(xml);
  });

  it('sends a small file as one chunk', () => {
    expect(junitChunks('<testsuites/>')).toHaveLength(1);
  });
});

describe('toJunitExportRun: only allowlisted fields reach the file', () => {
  it('8.1: never writes the executor name or id, evidence images or evidence links', () => {
    const expanded = {
      id: RUN_ID,
      project_id: 'p-1',
      workspace_id: 'w-1',
      status: 'failed',
      executor_mode: 'human',
      executor_name: 'Sara Iglesias',
      executor_user_id: '99999999-8888-4777-8666-555555555555',
      evidence_urls: ['https://evidence.example.com/run.png'],
      environment_name: 'Staging',
      abort_reason: null,
      branch: null,
      commit: null,
      pipeline_name: null,
      pipeline_url: null,
      report: null,
      test_title: 'Pay with card',
      started_at: '2026-11-30T10:00:00+00:00',
      finished_at: '2026-11-30T10:01:30+00:00',
      atcs: [{
        id: 'ra-1',
        atc_id: 'atc-1',
        position: 1,
        atc_title: 'Open checkout',
        status: 'failed',
        steps: [{ id: 's-1', position: 1, status: 'failed', note: 'Broke', evidence_url: 'https://evidence.example.com/step.png', content: 'Secret step content', expected: 'Shown', input_data: 'card 4242', executed_at: '2026-11-30T10:00:10+00:00' }],
      }],
    } as unknown as ExpandedRunForExport;
    const { xml } = renderJunitReport(toJunitExportRun(expanded));
    for (const leak of ['Sara Iglesias', '99999999-8888', 'evidence.example.com', 'Secret step content', 'card 4242', 'w-1', 'p-1']) {
      expect(xml).not.toContain(leak);
    }
    expect(xml).toContain('Step 1 failed: Broke');
  });

  it('reads the unmatched report entries from the Run report', () => {
    const exported = toJunitExportRun({
      id: RUN_ID,
      status: 'passed',
      executor_mode: 'ci',
      report: { unmapped: [{ index: 4, name: 'n', classname: 'c', result: 'pass', extra: 'x' } as never] },
      test_title: 'T',
      started_at: '2026-11-30T10:00:00Z',
      finished_at: '2026-11-30T10:00:01Z',
      atcs: [],
    });
    expect(exported.unmatched).toEqual([{ index: 4, name: 'n', classname: 'c', result: 'pass' }]);
    expect(exported.environment).toBeNull();
  });
});

describe('junitReportFilename', () => {
  it('uses the Project slug and the first 8 characters of the Run id', () => {
    expect(junitReportFilename('checkout', RUN_ID)).toBe('checkout-run-1a2b3c4d-junit.xml');
  });

  it('keeps only slug characters, so a stored slug can never break the attachment header', () => {
    expect(junitReportFilename('Check"out\r\nX-Evil: 1', RUN_ID)).toBe('checkoutx-evil1-run-1a2b3c4d-junit.xml');
    expect(junitReportFilename('"', RUN_ID)).toBe('project-run-1a2b3c4d-junit.xml');
  });
});

describe('junitImportWarning: a file the upload would refuse', () => {
  it('stays silent at the caps themselves', () => {
    expect(junitImportWarning(JUNIT_MAX_ENTRIES, JUNIT_MAX_BYTES)).toBeNull();
    expect(junitImportWarning(1, 1)).toBeNull();
  });

  it('names the testcase cap when the file has more testcases than an upload accepts', () => {
    expect(junitImportWarning(1100, 132_563)).toBe('This report cannot be uploaded back to Bunkai: it has 1100 testcases and an upload accepts at most 1000.');
  });

  it('names the size cap when the file is larger than an upload accepts', () => {
    expect(junitImportWarning(10, JUNIT_MAX_BYTES + 1)).toBe('This report cannot be uploaded back to Bunkai: it is larger than the 10 MB an upload accepts.');
  });

  it('names both caps when both are exceeded', () => {
    expect(junitImportWarning(1001, JUNIT_MAX_BYTES + 1)).toContain('1001 testcases and an upload accepts at most 1000 and it is larger than the 10 MB');
  });
});
