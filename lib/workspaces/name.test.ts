import { describe, expect, it } from 'bun:test';
import { countCodePoints, parseWorkspaceName, WORKSPACE_NAME_COPY, WorkspaceNameSchema } from './name';

describe('parseWorkspaceName (BK-1993)', () => {
  it('trims outer spaces and keeps inner spacing', () => {
    expect(parseWorkspaceName('  Acme  Quality  ')).toEqual({ ok: true, value: 'Acme  Quality' });
  });

  it('refuses an empty name and a whitespace-only name as empty', () => {
    expect(parseWorkspaceName('')).toEqual({ ok: false, issue: 'empty' });
    expect(parseWorkspaceName('   ')).toEqual({ ok: false, issue: 'empty' });
  });

  it('refuses a zero-width-only name as empty', () => {
    expect(parseWorkspaceName('​‌‍⁠')).toEqual({ ok: false, issue: 'empty' });
  });

  it('accepts exactly 80 characters and refuses 81', () => {
    expect(parseWorkspaceName('a'.repeat(80)).ok).toBe(true);
    expect(parseWorkspaceName('a'.repeat(81))).toEqual({ ok: false, issue: 'too_long' });
  });

  it('counts an emoji as one character', () => {
    expect(countCodePoints('😀')).toBe(1);
    expect(parseWorkspaceName('😀'.repeat(80)).ok).toBe(true);
    expect(parseWorkspaceName('😀'.repeat(81))).toEqual({ ok: false, issue: 'too_long' });
  });

  it('trims first, then counts: 80 characters plus an outer space on each side is accepted', () => {
    const result = parseWorkspaceName(` ${'a'.repeat(80)} `);
    expect(result).toEqual({ ok: true, value: 'a'.repeat(80) });
  });

  it('refuses a newline, a tab and other control characters inside the name', () => {
    expect(parseWorkspaceName('Acme\nQA')).toEqual({ ok: false, issue: 'invalid_characters' });
    expect(parseWorkspaceName('Acme\tQA')).toEqual({ ok: false, issue: 'invalid_characters' });
    expect(parseWorkspaceName('Acme‮QA')).toEqual({ ok: false, issue: 'invalid_characters' });
  });

  it('refuses a lone surrogate', () => {
    expect(parseWorkspaceName('Acme\uD800')).toEqual({ ok: false, issue: 'invalid_characters' });
  });

  it('keeps a script-like name as typed', () => {
    expect(parseWorkspaceName('<img src=x onerror=alert(1)>')).toEqual({ ok: true, value: '<img src=x onerror=alert(1)>' });
  });

  it('refuses a huge raw input without scanning it', () => {
    expect(parseWorkspaceName(' '.repeat(5000))).toEqual({ ok: false, issue: 'too_long' });
  });
});

describe('WorkspaceNameSchema (BK-1993)', () => {
  it('returns the trimmed value', () => {
    expect(WorkspaceNameSchema.parse('  Acme  ')).toBe('Acme');
  });

  it('fails with the agreed message', () => {
    const result = WorkspaceNameSchema.safeParse('   ');
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(WORKSPACE_NAME_COPY.empty);
    }
  });
});
