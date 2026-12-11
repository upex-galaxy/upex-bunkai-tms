import { existsSync, readFileSync } from 'node:fs';
import { Glob } from 'bun';
import { describe, expect, it } from 'bun:test';

// BK-2706 AC-14 / TL-4 — one way to end a session. A static check over the
// application sources, not a behaviour test.
const ROOT = new URL('../../', import.meta.url).pathname;
const SOURCES = ['app/**/*.{ts,tsx}', 'components/**/*.{ts,tsx}', 'lib/**/*.{ts,tsx}', 'hooks/**/*.{ts,tsx}']
  .flatMap(pattern => Array.from(new Glob(pattern).scanSync({ cwd: ROOT })))
  .filter(file => !/\.test\.tsx?$/.test(file));

describe('web sign-out paths (BK-2706 AC-14)', () => {
  it('removes the unused account menu component and nothing imports it', () => {
    expect(existsSync(`${ROOT}components/layout/UserMenu.tsx`)).toBe(false);
    const importers = SOURCES.filter(file => /layout\/UserMenu['"]/.test(readFileSync(`${ROOT}${file}`, 'utf8')));
    expect(importers).toEqual([]);
  });

  it('never calls the Supabase sign-out with the default global scope', () => {
    const offenders = SOURCES.filter((file) => {
      const text = readFileSync(`${ROOT}${file}`, 'utf8').split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
      const calls = text.match(/\bauth\.signOut\([^)]*\)/g) ?? [];
      return calls.some(call => !/scope:\s*'local'/.test(call));
    });
    expect(offenders).toEqual([]);
  });

  it('keeps the two sign-out entry points on the app-owned route', () => {
    const callers = SOURCES.filter(file => readFileSync(`${ROOT}${file}`, 'utf8').includes('/api/v1/auth/sign-out'));
    expect(callers).toContain('lib/account/sign-out.ts');
  });
});
