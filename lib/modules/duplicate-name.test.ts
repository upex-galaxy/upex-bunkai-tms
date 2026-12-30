import { describe, expect, it } from 'bun:test';
import { duplicateCandidate, firstFreeCopy } from './duplicate-name';
import { moduleNameError } from './path';

const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

describe('duplicateCandidate', () => {
  it('adds (copy), then (copy n)', () => {
    expect(duplicateCandidate('Billing', 1)).toEqual({ name: 'Billing (copy)', segment: 'billing-copy' });
    expect(duplicateCandidate('Billing', 2)).toEqual({ name: 'Billing (copy 2)', segment: 'billing-copy-2' });
  });

  it('shortens the source part at 80 characters and keeps the suffix', () => {
    expect(duplicateCandidate('a'.repeat(73), 1).name).toBe(`${'a'.repeat(73)} (copy)`);
    expect(duplicateCandidate('a'.repeat(74), 1).name).toBe(`${'a'.repeat(73)} (copy)`);
    const cut = duplicateCandidate('a'.repeat(80), 12).name;
    expect(cut).toHaveLength(80);
    expect(cut.endsWith(' (copy 12)')).toBe(true);
    expect(moduleNameError(cut)).toBeNull();
  });

  it('never cuts a character in half or leaves a double space', () => {
    expect(duplicateCandidate(`${'a'.repeat(72)}😀bbbb`, 1).name).toBe(`${'a'.repeat(72)} (copy)`);
    expect(duplicateCandidate(`${'a'.repeat(72)} bbbbbbb`, 1).name).toBe(`${'a'.repeat(72)} (copy)`);
  });

  it('keeps the segment within 40 characters, suffix included', () => {
    for (const source of ['x'.repeat(60), `${'word '.repeat(16)}`, '日本語モジュール', 'Оплата', 'Ünïcode Näme']) {
      const segments = [1, 2, 137].map(copy => duplicateCandidate(source, copy).segment);
      for (const segment of segments) {
        expect(segment).toMatch(SEGMENT);
        expect(segment.length).toBeLessThanOrEqual(40);
      }
      expect(new Set(segments).size).toBe(3);
      expect(segments[0].endsWith('-copy')).toBe(true);
      expect(segments[2].endsWith('-copy-137')).toBe(true);
    }
  });
});

describe('firstFreeCopy', () => {
  it('skips a suffix taken by name or by path, in any letter case', () => {
    expect(firstFreeCopy('Billing', [])).toBe(1);
    expect(firstFreeCopy('Billing', [{ name: 'billing (COPY)', path: 'store/other' }])).toBe(2);
    expect(firstFreeCopy('Billing', [
      { name: 'Renamed', path: 'store/billing-copy' },
      { name: 'Billing (copy 2)', path: 'store/billing-copy-2' },
    ])).toBe(3);
    expect(firstFreeCopy('Billing', [{ name: 'Billing (copy 2)', path: 'billing-copy-2' }])).toBe(1);
  });

  it('starts where the caller says', () => {
    expect(firstFreeCopy('Billing', [{ name: 'Billing (copy 3)', path: 'billing-copy-3' }], 3)).toBe(4);
  });
});
