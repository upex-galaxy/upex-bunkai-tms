import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'bun:test';

// BK-2486 — the stored `atcs.status` has no writer, so every server entry that
// hands an ATC's status to the workbench must replace it with the latest Run
// result. A source scan, like `route-forwarding.test.ts`: no database, no mocks.

const SURFACES = [
  { name: 'project layout (explorer tree, chips, Table, Mind map, tabs)', path: 'app/(app)/projects/[projectSlug]/layout.tsx', applies: 'withLatestResults(' },
  { name: 'ATC page (editor and archived detail)', path: 'app/(app)/projects/[projectSlug]/atcs/[atcId]/page.tsx', applies: 'withLatestResult(' },
  { name: 'ATC search endpoint (workbench box, CLI)', path: 'app/api/v1/atcs/search/route.ts', applies: 'withLatestResults(' },
];

describe('bK-2486 — every surface that shows an ATC status reads the latest Run result', () => {
  it.each(SURFACES)('$name reads it and applies it', ({ path, applies }) => {
    const source = readFileSync(resolve(process.cwd(), path), 'utf8');
    expect(source).toContain('fetchLatestResults(');
    expect(source).toContain(applies);
  });
});
