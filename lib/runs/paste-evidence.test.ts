import { describe, expect, it } from 'bun:test';
import {
  clipboardFiles,
  clipboardHasPlainText,
  isGenericClipboardName,
  namePastedFiles,
  PASTE_NOT_ALLOWED_MESSAGE,
  PASTE_RUN_CLOSED_MESSAGE,
  pasteSuccessMessage,
  resolvePasteAction,
} from './paste-evidence';

const PNG = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0x49, 0x44, 0x41, 0x54, 1, 2, 3, 0, 0, 0, 0]);
const JPEG = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46]);
const PDF = new TextEncoder().encode('%PDF-1.7 not an image');

const base = { dialogOpen: false, field: 'none' as const, fileCount: 1, hasPlainText: false, canAttach: true, running: true };

describe('resolvePasteAction', () => {
  it('attaches an image pasted outside any field on a running Run', () => {
    expect(resolvePasteAction(base)).toEqual({ kind: 'attach' });
  });

  it('ignores everything while a dialog is open', () => {
    expect(resolvePasteAction({ ...base, dialogOpen: true })).toEqual({ kind: 'ignore' });
    expect(resolvePasteAction({ ...base, dialogOpen: true, canAttach: false })).toEqual({ kind: 'ignore' });
    expect(resolvePasteAction({ ...base, dialogOpen: true, running: false })).toEqual({ kind: 'ignore' });
  });

  it('leaves the browser paste alone in an editable field outside a step', () => {
    expect(resolvePasteAction({ ...base, field: 'other-editable' })).toEqual({ kind: 'ignore' });
  });

  it('does nothing for text only, with no message, in or out of a step field', () => {
    expect(resolvePasteAction({ ...base, fileCount: 0, hasPlainText: true })).toEqual({ kind: 'ignore' });
    expect(resolvePasteAction({ ...base, fileCount: 0, hasPlainText: true, field: 'step-text-field' })).toEqual({ kind: 'ignore' });
    expect(resolvePasteAction({ ...base, fileCount: 0, canAttach: false })).toEqual({ kind: 'ignore' });
  });

  it('lets text win inside a step field, whether or not an image came with it', () => {
    expect(resolvePasteAction({ ...base, field: 'step-text-field', hasPlainText: true })).toEqual({ kind: 'ignore' });
  });

  it('attaches an image-only paste made inside a step field', () => {
    expect(resolvePasteAction({ ...base, field: 'step-text-field' })).toEqual({ kind: 'attach' });
  });

  it('attaches an image copied together with text when the focus is not in a field', () => {
    expect(resolvePasteAction({ ...base, hasPlainText: true })).toEqual({ kind: 'attach' });
  });

  it('refuses with the frozen copy for a viewer and for a closed Run, the person first', () => {
    expect(resolvePasteAction({ ...base, canAttach: false })).toEqual({ kind: 'refuse', message: 'You cannot attach evidence on this run.' });
    expect(resolvePasteAction({ ...base, running: false })).toEqual({ kind: 'refuse', message: 'This run is already closed and cannot accept new evidence.' });
    expect(resolvePasteAction({ ...base, canAttach: false, running: false })).toEqual({ kind: 'refuse', message: PASTE_NOT_ALLOWED_MESSAGE });
    expect(PASTE_RUN_CLOSED_MESSAGE).toContain('closed');
  });
});

describe('clipboard reading', () => {
  it('reads files from the file list, and falls back to file items', () => {
    const file = new File([PNG], 'a.png', { type: 'image/png' });
    const getData = () => '';
    expect(clipboardFiles({ files: [file], getData })).toEqual([file]);
    expect(clipboardFiles({ files: [], items: [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => file }], getData })).toEqual([file]);
    expect(clipboardFiles({ files: [], items: [{ kind: 'file', getAsFile: () => null }], getData })).toEqual([]);
    expect(clipboardFiles(null)).toEqual([]);
  });

  it('reports plain text only when the clipboard declares it and it is not empty', () => {
    expect(clipboardHasPlainText({ types: ['text/plain'], getData: () => 'hello' })).toBe(true);
    expect(clipboardHasPlainText({ types: ['text/plain'], getData: () => '' })).toBe(false);
    expect(clipboardHasPlainText({ types: ['text/html', 'Files'], getData: () => 'x' })).toBe(false);
    expect(clipboardHasPlainText(null)).toBe(false);
  });
});

describe('namePastedFiles', () => {
  const now = new Date('2026-11-30T14:05:09.900Z');

  it('names unnamed images by the UTC second and the detected type, with -2 within one paste', async () => {
    const named = await namePastedFiles([
      new File([PNG], '', { type: 'image/png' }),
      new File([PNG], 'image.png', { type: 'image/png' }),
    ], now);
    expect(named.map(f => f.name)).toEqual(['pasted-screenshot-20261130-140509.png', 'pasted-screenshot-20261130-140509-2.png']);
    expect(named[0]?.type).toBe('image/png');
  });

  it('takes the extension from the content, not from the browser name or type', async () => {
    const [file] = await namePastedFiles([new File([JPEG], 'image.png', { type: 'image/png' })], now);
    expect(file?.name).toBe('pasted-screenshot-20261130-140509.jpg');
    expect(file?.type).toBe('image/jpeg');
  });

  it('keeps a real file name, and does not count it toward the suffix', async () => {
    const named = await namePastedFiles([
      new File([PNG], 'checkout-error.png', { type: 'image/png' }),
      new File([PNG], 'image.png', { type: 'image/png' }),
    ], now);
    expect(named.map(f => f.name)).toEqual(['checkout-error.png', 'pasted-screenshot-20261130-140509.png']);
  });

  it('leaves a generic-named file untouched when its content is not an accepted image', async () => {
    const pdf = new File([PDF], 'image.pdf', { type: 'application/pdf' });
    const [file] = await namePastedFiles([pdf], now);
    expect(file).toBe(pdf);
  });

  it('pads the date parts and uses UTC', async () => {
    const [file] = await namePastedFiles([new File([PNG], '', { type: 'image/png' })], new Date('2027-01-02T03:04:05Z'));
    expect(file?.name).toBe('pasted-screenshot-20270102-030405.png');
  });

  it('keeps the bytes of the original file', async () => {
    const [file] = await namePastedFiles([new File([PNG], '', { type: 'image/png' })], now);
    expect(new Uint8Array(await file!.arrayBuffer())).toEqual(PNG);
  });
});

describe('isGenericClipboardName', () => {
  it('treats empty and image.<ext> as generic and nothing else', () => {
    expect(isGenericClipboardName('')).toBe(true);
    expect(isGenericClipboardName('image')).toBe(true);
    expect(isGenericClipboardName('Image.PNG')).toBe(true);
    expect(isGenericClipboardName('image.jpeg')).toBe(true);
    expect(isGenericClipboardName('image2.png')).toBe(false);
    expect(isGenericClipboardName('my-image.png')).toBe(false);
    expect(isGenericClipboardName('checkout-error.png')).toBe(false);
  });
});

describe('pasteSuccessMessage', () => {
  it('names one image with the AC wording and several with a count', () => {
    expect(pasteSuccessMessage({ added: 1, atcPosition: 1, stepPosition: 2 })).toBe('Pasted image added to ATC 1, step 2');
    expect(pasteSuccessMessage({ added: 3, atcPosition: 2, stepPosition: 4 })).toBe('3 pasted images added to ATC 2, step 4');
  });
});
