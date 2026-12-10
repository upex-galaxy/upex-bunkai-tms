import type { SaveShortcutKeyEvent } from './save-shortcut';
import { describe, expect, it } from 'bun:test';
import { isSaveShortcut, saveShortcutHint, saveShortcutKeys } from './save-shortcut';

function press(key: string, overrides: Partial<SaveShortcutKeyEvent> = {}): SaveShortcutKeyEvent {
  return { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...overrides };
}

describe('isSaveShortcut', () => {
  it('accepts Command+S on a Mac and Ctrl+S elsewhere', () => {
    expect(isSaveShortcut(press('s', { metaKey: true }), true)).toBe(true);
    expect(isSaveShortcut(press('S', { metaKey: true }), true)).toBe(true);
    expect(isSaveShortcut(press('s', { ctrlKey: true }), false)).toBe(true);
  });

  it('ignores the other platform modifier', () => {
    expect(isSaveShortcut(press('s', { ctrlKey: true }), true)).toBe(false);
    expect(isSaveShortcut(press('s', { metaKey: true }), false)).toBe(false);
  });

  it('ignores a bare S and the chord with Shift or Alt', () => {
    expect(isSaveShortcut(press('s'), true)).toBe(false);
    expect(isSaveShortcut(press('s'), false)).toBe(false);
    expect(isSaveShortcut(press('s', { metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isSaveShortcut(press('s', { ctrlKey: true, altKey: true }), false)).toBe(false);
  });

  it('accepts the physical S key on a layout whose letter is not Latin', () => {
    expect(isSaveShortcut(press('ы', { ctrlKey: true, code: 'KeyS' }), false)).toBe(true);
    expect(isSaveShortcut(press('σ', { metaKey: true, code: 'KeyS' }), true)).toBe(true);
    expect(isSaveShortcut(press('ש', { ctrlKey: true, code: 'KeyS' }), false)).toBe(true);
  });

  it('does not treat the physical S key as save when the layout prints another Latin letter', () => {
    expect(isSaveShortcut(press('o', { ctrlKey: true, code: 'KeyS' }), false)).toBe(false);
  });

  it('ignores other letters and IME composition', () => {
    expect(isSaveShortcut(press('a', { ctrlKey: true }), false)).toBe(false);
    expect(isSaveShortcut(press('s', { ctrlKey: true, isComposing: true }), false)).toBe(false);
    expect(isSaveShortcut(press('s', { ctrlKey: true, keyCode: 229 }), false)).toBe(false);
  });
});

describe('shortcut labels', () => {
  it('matches the computer', () => {
    expect(saveShortcutKeys(true)).toEqual(['⌘', 'S']);
    expect(saveShortcutKeys(false)).toEqual(['Ctrl', 'S']);
    expect(saveShortcutHint(true)).toBe('⌘S');
    expect(saveShortcutHint(false)).toBe('Ctrl+S');
  });
});
