import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

const layout = readFileSync(join(import.meta.dir, '../../app/(app)/projects/[projectSlug]/tests/[testId]/layout.tsx'), 'utf8');
const actions = /data-testid="test-detail-actions" className="([^"]+)"/.exec(layout)![1].split(' ');

describe('Test detail header', () => {
  test('wraps its actions below xl instead of squeezing them out', () => {
    expect(actions).toContain('flex-wrap');
    expect(actions).toContain('xl:flex-nowrap');
    expect(actions).not.toContain('overflow-x-auto');
    expect(layout).toContain('flex min-h-9 flex-shrink-0');
  });
});
