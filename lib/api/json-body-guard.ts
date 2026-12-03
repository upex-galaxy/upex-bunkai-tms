import { ApiError } from '@lib/api/error-envelope';
import { hasUnstorableCharacter } from '@lib/utils/storable-text';

type PathSegment = string | number;

export interface UnstorableFinding {
  path: PathSegment[]
  reason: 'value' | 'key'
}

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_SCANNED_BYTES = 8 * 1024 * 1024;

interface Frame {
  value: unknown
  parent: Frame | null
  segment: PathSegment | null
}

function pathOf(frame: Frame): PathSegment[] {
  const path: PathSegment[] = [];
  for (let node: Frame | null = frame; node && node.segment !== null; node = node.parent) {
    path.push(node.segment);
  }
  return path.reverse();
}

export function findUnstorableString(root: unknown): UnstorableFinding | null {
  const stack: Frame[] = [{ value: root, parent: null, segment: null }];
  while (stack.length > 0) {
    const frame = stack.pop() as Frame;
    const { value } = frame;
    if (typeof value === 'string') {
      if (hasUnstorableCharacter(value)) {
        return { path: pathOf(frame), reason: 'value' };
      }
      continue;
    }
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index--) {
        stack.push({ value: value[index], parent: frame, segment: index });
      }
      continue;
    }
    if (value !== null && typeof value === 'object') {
      const entries = Object.entries(value);
      for (const [key] of entries) {
        if (hasUnstorableCharacter(key)) {
          return { path: pathOf(frame), reason: 'key' };
        }
      }
      for (let index = entries.length - 1; index >= 0; index--) {
        const [key, child] = entries[index];
        stack.push({ value: child, parent: frame, segment: key });
      }
    }
  }
  return null;
}

export async function assertStorableJsonBody(request: Request): Promise<void> {
  if (!BODY_METHODS.has(request.method)) {
    return;
  }
  const contentType = request.headers.get('content-type') ?? '';
  if (!/\bjson\b/i.test(contentType)) {
    return;
  }
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_SCANNED_BYTES) {
    return;
  }
  const text = await request.clone().text();
  if (text.length === 0 || text.length > MAX_SCANNED_BYTES) {
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  }
  catch {
    return;
  }
  const finding = findUnstorableString(parsed);
  if (!finding) {
    return;
  }
  const message = finding.reason === 'key'
    ? 'An object key contains a NUL character or an unpaired surrogate, which cannot be stored.'
    : 'Text contains a NUL character or an unpaired surrogate, which cannot be stored.';
  throw new ApiError('validation_failed', 'Request body failed validation.', {
    details: { issues: [{ code: 'custom', path: finding.path, message }] },
  });
}
