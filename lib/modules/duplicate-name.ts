import { slugifyWithFallback } from '@lib/utils/slug';
import { MAX_MODULE_NAME } from './path';

const MAX_SEGMENT = 40;

export interface DuplicateCandidate {
  name: string
  segment: string
}

export interface TakenSibling {
  name: string
  path: string
}

function sameName(name: string): string {
  return name.trim().toLowerCase();
}

function cutName(name: string, max: number): string {
  let cut = '';
  for (const char of name) {
    if (cut.length + char.length > max) { break; }
    cut += char;
  }
  return cut.trimEnd();
}

export function duplicateCandidate(sourceName: string, copy: number): DuplicateCandidate {
  const nameSuffix = copy === 1 ? ' (copy)' : ` (copy ${copy})`;
  const segmentSuffix = copy === 1 ? '-copy' : `-copy-${copy}`;
  const base = slugifyWithFallback(sourceName, 'module', 1)
    .slice(0, MAX_SEGMENT - segmentSuffix.length)
    .replace(/-+$/, '');
  return {
    name: `${cutName(sourceName.trim(), MAX_MODULE_NAME - nameSuffix.length)}${nameSuffix}`,
    segment: `${base}${segmentSuffix}`,
  };
}

export function firstFreeCopy(sourceName: string, siblings: TakenSibling[], from = 1): number {
  const names = new Set(siblings.map(sibling => sameName(sibling.name)));
  const segments = new Set(siblings.map(sibling => sibling.path.split('/').at(-1) ?? ''));
  for (let copy = from; ; copy += 1) {
    const candidate = duplicateCandidate(sourceName, copy);
    if (!names.has(sameName(candidate.name)) && !segments.has(candidate.segment)) {
      return copy;
    }
  }
}
