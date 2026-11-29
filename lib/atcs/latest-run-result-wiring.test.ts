import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'bun:test';

const SURFACES = [
  { name: 'project layout (explorer tree, chips, Table, Mind map, tabs)', path: 'app/(app)/projects/[projectSlug]/layout.tsx', applies: 'withLatestResults(' },
  { name: 'ATC page (editor and archived detail)', path: 'app/(app)/projects/[projectSlug]/atcs/[atcId]/page.tsx', applies: 'withLatestResult(' },
  { name: 'ATC search endpoint (workbench box, CLI)', path: 'app/api/v1/atcs/search/route.ts', applies: 'withLatestResults(' },
  { name: 'ATC read endpoint', path: 'app/api/v1/atcs/[id]/route.ts', applies: 'latestResultOf(' },
  { name: 'ATC CSV export', path: 'app/api/v1/projects/[id]/atcs/export/route.ts', applies: 'latestResultOf(' },
];

const CHAIN_SURFACES = [
  { name: 'Test detail page (chained ATC cards)', path: 'lib/tests/load-test-detail.ts' },
  { name: 'Test read endpoint', path: 'app/api/v1/tests/[id]/route.ts' },
  { name: 'Test reorder endpoint (the reordered cards)', path: 'app/api/v1/tests/[id]/reorder/route.ts' },
];

describe('bK-2486 — every surface that shows an ATC status reads the latest Run result', () => {
  it.each(SURFACES)('$name reads it and applies it', ({ path, applies }) => {
    const source = readFileSync(resolve(process.cwd(), path), 'utf8');
    expect(source).toContain('fetchLatestResults(');
    expect(source).toContain(applies);
  });
});

describe('bK-2719 — every Test chain read overlays the latest Run result on its ATCs', () => {
  it.each(CHAIN_SURFACES)('$name reads it and applies it', ({ path }) => {
    const source = readFileSync(resolve(process.cwd(), path), 'utf8');
    expect(source).toContain('fetchChainLatestResults(');
    expect(source).toContain('withLatestResults(');
  });
});

describe('bK-2486 — a missing signed-in user is a read failure, not an empty result', () => {
  it('the layout throws instead of returning an empty map', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/(app)/projects/[projectSlug]/layout.tsx'), 'utf8');
    expect(source).toContain('if (!user) { throw new Error(');
    expect(source).not.toContain('new Map<string, AtcStatus>()');
  });
});

describe('bK-2486 — the tab and preview dots carry the status word', () => {
  it.each(['app/(app)/projects/[projectSlug]/project-shell.tsx', 'components/atcs/AtcPreview.tsx', 'components/tests/ChainedAtcCard.tsx'])('%s names its dot', (path) => {
    expect(readFileSync(resolve(process.cwd(), path), 'utf8')).toContain('aria-label={latestResultName(');
  });
});

describe('bK-2771 — every write answer that carries an ATC status carries the latest Run result', () => {
  it('the ATC edit answers (write and both no-op paths) go through one helper', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/api/v1/atcs/[id]/route.ts'), 'utf8');
    const patch = source.slice(source.indexOf('export const PATCH'), source.indexOf('export const DELETE'));
    expect(patch.match(/atc: data/g)).toBeNull();
    expect(patch.match(/answerWithLatestResult\(/g)).toHaveLength(3);
  });

  it('the ATC edit reads the result before the write, so a failed read never reports a committed edit as failed', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/api/v1/atcs/[id]/route.ts'), 'utf8');
    const patch = source.slice(source.indexOf('export const PATCH'), source.indexOf('export const DELETE'));
    expect(patch.indexOf('readAtcLatestResults(')).toBeLessThan(patch.indexOf('await updateAtc('));
  });

  it.each([
    { path: 'app/api/v1/tests/[id]/route.ts', write: 'await renameTest(' },
    { path: 'app/api/v1/tests/[id]/tags/route.ts', write: 'await setTestTags(' },
  ])('$path reads the chain results before the write and overlays them on its answer', ({ path, write }) => {
    const source = readFileSync(resolve(process.cwd(), path), 'utf8');
    const handler = source.slice(source.lastIndexOf('export const P'));
    expect(handler.indexOf('readChainLatestResults(')).toBeLessThan(handler.indexOf(write));
    expect(handler).toContain('atcs: withLatestResults(test.atcs, results)');
    expect(handler).not.toMatch(/\{ test: data \}|\{ test, changed \}/);
  });

  it('the CSV export no longer writes the stored column', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/api/v1/projects/[id]/atcs/export/route.ts'), 'utf8');
    expect(source).not.toContain('status: a.status');
    expect(source).toContain('status: latestResultOf(results, a.id)');
  });
});
