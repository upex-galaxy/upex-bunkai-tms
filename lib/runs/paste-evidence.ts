import { EVIDENCE_SNIFF_BYTES } from '@lib/storage/evidence-policy';
import { sniffImage } from '@lib/storage/image-sniff';

// BK-2784 - pasting a screenshot as step evidence: the clipboard side. Framework-agnostic and
// free of React, so every rule is testable without a browser. The upload itself is unchanged
// (`evidence-upload.ts`); this file only decides WHAT a paste means and names the files.

export const PASTE_RUN_CLOSED_MESSAGE = 'This run is already closed and cannot accept new evidence.';
export const PASTE_NOT_ALLOWED_MESSAGE = 'You cannot attach evidence on this run.';
export const ATTACH_TOOLTIP = 'Attach an image, or paste a screenshot';

export interface ClipboardSource {
  files?: ArrayLike<File> | null
  items?: ArrayLike<{ kind: string, getAsFile: () => File | null }> | null
  types?: ArrayLike<string> | null
  getData: (format: string) => string
}

export type PasteSink = (files: File[]) => Promise<number>;

export type PasteFieldContext = 'none' | 'step-text-field' | 'other-editable';

export type PasteAction
  = | { kind: 'ignore' }
    | { kind: 'refuse', message: string }
    | { kind: 'attach' };

export function clipboardFiles(clipboard: ClipboardSource | null | undefined): File[] {
  if (!clipboard) { return []; }
  const direct = Array.from(clipboard.files ?? []);
  if (direct.length > 0) { return direct; }
  const files: File[] = [];
  for (const item of Array.from(clipboard.items ?? [])) {
    if (item.kind !== 'file') { continue; }
    const file = item.getAsFile();
    if (file) { files.push(file); }
  }
  return files;
}

export function clipboardHasPlainText(clipboard: ClipboardSource | null | undefined): boolean {
  if (!clipboard) { return false; }
  const types = Array.from(clipboard.types ?? []);
  if (!types.includes('text/plain')) { return false; }
  return clipboard.getData('text/plain').length > 0;
}

export function resolvePasteAction(input: {
  dialogOpen: boolean
  field: PasteFieldContext
  fileCount: number
  hasPlainText: boolean
  canAttach: boolean
  running: boolean
}): PasteAction {
  if (input.dialogOpen || input.field === 'other-editable') { return { kind: 'ignore' }; }
  if (input.fileCount === 0) { return { kind: 'ignore' }; }
  if (input.field === 'step-text-field' && input.hasPlainText) { return { kind: 'ignore' }; }
  if (!input.canAttach) { return { kind: 'refuse', message: PASTE_NOT_ALLOWED_MESSAGE }; }
  if (!input.running) { return { kind: 'refuse', message: PASTE_RUN_CLOSED_MESSAGE }; }
  return { kind: 'attach' };
}

const GENERIC_CLIPBOARD_NAME = /^image(?:\.[a-z0-9]+)?$/i;

export function isGenericClipboardName(name: string): boolean {
  return name.trim() === '' || GENERIC_CLIPBOARD_NAME.test(name.trim());
}

const EXTENSION_BY_TYPE = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
} as const;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function pastedScreenshotStem(now: Date): string {
  const date = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `pasted-screenshot-${date}-${time}`;
}

export async function namePastedFiles(files: File[], now: Date): Promise<File[]> {
  const stem = pastedScreenshotStem(now);
  let unnamed = 0;
  const named: File[] = [];
  for (const file of files) {
    if (!isGenericClipboardName(file.name)) {
      named.push(file);
      continue;
    }
    const head = new Uint8Array(await file.slice(0, EVIDENCE_SNIFF_BYTES).arrayBuffer());
    const sniffed = sniffImage(head);
    if (!sniffed) {
      named.push(file);
      continue;
    }
    unnamed += 1;
    const suffix = unnamed === 1 ? '' : `-${unnamed}`;
    named.push(new File([file], `${stem}${suffix}.${EXTENSION_BY_TYPE[sniffed.type]}`, { type: sniffed.type }));
  }
  return named;
}

export function pasteSuccessMessage(args: { added: number, atcPosition: number, stepPosition: number }): string {
  const place = `ATC ${args.atcPosition}, step ${args.stepPosition}`;
  return args.added === 1 ? `Pasted image added to ${place}` : `${args.added} pasted images added to ${place}`;
}
