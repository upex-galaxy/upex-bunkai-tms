import { hasUnstorableCharacter } from '@lib/utils/storable-text';
import { z } from 'zod';

export const WORKSPACE_NAME_MAX = 80;

export const WORKSPACE_NAME_MAX_RAW_LENGTH = 1000;

export const WORKSPACE_NAME_COPY = {
  empty: 'Workspace name cannot be empty',
  tooLong: 'Workspace name must be 80 characters or fewer',
  invalidCharacters: 'Workspace name cannot contain line breaks, tabs or hidden formatting characters',
  renamed: 'Workspace renamed',
  saveFailed: 'Could not save. Check your connection and try again.',
  notAllowed: 'You can no longer rename this workspace.',
} as const;

export type WorkspaceNameIssue = 'empty' | 'too_long' | 'invalid_characters';

export type WorkspaceNameParse
  = | { ok: true, value: string }
    | { ok: false, issue: WorkspaceNameIssue };

const EDGE_CHAR = /[\s\p{Cf}]/u;
const FORBIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_C}]/u;
const INVISIBLE = /[\s\p{Cf}]/gu;

export function countCodePoints(value: string): number {
  return Array.from(value).length;
}

function trimEdges(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && EDGE_CHAR.test(raw[start] ?? '')) {
    start += 1;
  }
  while (end > start && EDGE_CHAR.test(raw[end - 1] ?? '')) {
    end -= 1;
  }
  return raw.slice(start, end);
}

export function parseWorkspaceName(raw: string): WorkspaceNameParse {
  if (raw.length > WORKSPACE_NAME_MAX_RAW_LENGTH) {
    return { ok: false, issue: 'too_long' };
  }
  const value = trimEdges(raw);
  if (value.replace(INVISIBLE, '').length === 0) {
    return { ok: false, issue: 'empty' };
  }
  if (FORBIDDEN.test(value) || hasUnstorableCharacter(value)) {
    return { ok: false, issue: 'invalid_characters' };
  }
  if (countCodePoints(value) > WORKSPACE_NAME_MAX) {
    return { ok: false, issue: 'too_long' };
  }
  return { ok: true, value };
}

export function workspaceNameMessage(issue: WorkspaceNameIssue): string {
  switch (issue) {
    case 'empty': return WORKSPACE_NAME_COPY.empty;
    case 'too_long': return WORKSPACE_NAME_COPY.tooLong;
    case 'invalid_characters': return WORKSPACE_NAME_COPY.invalidCharacters;
  }
}

export const WorkspaceNameSchema = z.string().transform((raw, ctx) => {
  const parsed = parseWorkspaceName(raw);
  if (!parsed.ok) {
    ctx.addIssue({ code: 'custom', message: workspaceNameMessage(parsed.issue) });
    return z.NEVER;
  }
  return parsed.value;
});
