import { hasUnstorableCharacter } from '@lib/utils/storable-text';
import { describe, expect, it } from 'bun:test';

describe('hasUnstorableCharacter', () => {
  it('flags a lone high or low surrogate and a NUL', () => {
    expect(hasUnstorableCharacter('a \uD800 b')).toBe(true);
    expect(hasUnstorableCharacter('\uDC00')).toBe(true);
    expect(hasUnstorableCharacter('nul \u0000')).toBe(true);
  });

  it('passes plain text, an emoji pair and other control characters', () => {
    expect(hasUnstorableCharacter('')).toBe(false);
    expect(hasUnstorableCharacter('valid note')).toBe(false);
    expect(hasUnstorableCharacter('ok \u{1F600} done')).toBe(false);
    expect(hasUnstorableCharacter('tab\tand\nnewline')).toBe(false);
  });
});
