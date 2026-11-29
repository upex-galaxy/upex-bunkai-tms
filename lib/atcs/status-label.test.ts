import { describe, expect, it } from 'bun:test';
import { atcStatusLabel, latestResultName, rollupResultName } from './status-label';

describe('atc status names', () => {
  it('names every status with its word', () => {
    expect(['pass', 'fail', 'blocked', 'skipped', 'running', 'unrun'].map(atcStatusLabel))
      .toEqual(['Pass', 'Fail', 'Blocked', 'Skipped', 'Running', 'Unrun']);
  });

  it('tells Unrun and Skipped apart without colour', () => {
    expect(latestResultName('unrun')).not.toBe(latestResultName('skipped'));
  });

  it('words the roll-up as the most severe result', () => {
    expect(rollupResultName('fail')).toBe('Most severe result: Fail');
  });

  it('passes an unknown value through instead of hiding it', () => {
    expect(atcStatusLabel('weird')).toBe('weird');
  });
});
