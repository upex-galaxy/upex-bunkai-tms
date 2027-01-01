import { leftOutMessage, suggestedCopyName } from '@lib/test-plans/duplicate';
import { TestPlanNameSchema } from '@lib/test-plans/validation';
import { describe, expect, it } from 'bun:test';

describe('the suggested name of a Test Plan copy (BK-3350)', () => {
  it('puts "Copy of" before the source name', () => {
    expect(suggestedCopyName('Release 1')).toBe('Copy of Release 1');
  });

  it('cuts a long name to 100 characters that can be saved as they are', () => {
    const name = suggestedCopyName('x'.repeat(100));
    expect(name).toBe(`Copy of ${'x'.repeat(92)}`);
    expect(TestPlanNameSchema.parse(name)).toBe(name);
  });

  it('leaves no trailing space at the cut', () => {
    expect(suggestedCopyName(`${'x'.repeat(91)} ${'y'.repeat(8)}`)).toBe(`Copy of ${'x'.repeat(91)}`);
  });

  it('never keeps half an emoji, nor the space before it', () => {
    expect(suggestedCopyName(`${'x'.repeat(91)}🚀 tail`)).toBe(`Copy of ${'x'.repeat(91)}`);
    expect(suggestedCopyName(`${'x'.repeat(90)} 🚀 tail`)).toBe(`Copy of ${'x'.repeat(90)}`);
    expect(suggestedCopyName(`${'x'.repeat(90)}🚀 tail`)).toBe(`Copy of ${'x'.repeat(90)}🚀`);
  });
});

describe('the left-out message (BK-3350)', () => {
  it('counts the archived Tests and says nothing when there are none', () => {
    expect(leftOutMessage(0)).toBeUndefined();
    expect(leftOutMessage(1)).toBe('1 archived Test was left out');
    expect(leftOutMessage(2)).toBe('2 archived Tests were left out');
  });
});
