import { ApiError } from '@lib/api/error-envelope';
import { hasUnstorableCharacter } from '@lib/utils/storable-text';

type PathSegment = string | number;

export interface UnstorableFinding {
  path: PathSegment[]
  reason: 'value' | 'key'
}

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

export interface BodyGuardState {
  refusal?: ApiError
}

export function storableTextRefusal(text: string): ApiError | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  }
  catch {
    return null;
  }
  const finding = findUnstorableString(parsed);
  if (!finding) {
    return null;
  }
  const message = finding.reason === 'key'
    ? 'An object key contains a NUL character or an unpaired surrogate, which cannot be stored.'
    : 'Text contains a NUL character or an unpaired surrogate, which cannot be stored.';
  return new ApiError('validation_failed', 'Request body failed validation.', {
    details: { issues: [{ code: 'custom', path: finding.path, message }] },
  });
}

// The route decides how to parse (`json()`, or `text()` plus `JSON.parse`),
// whatever the Content-Type says, so the scan sits on the read. That keeps it
// behind every gate the route runs first (identity, capability, rate limit) and
// never buffers a stream the route reads itself (uploads). Routes often turn a
// failed `json()` into their own 400, so the refusal is also kept in `state`
// for the handler wrapper to restore as the 422.
export function withStorableBodyGuard<T extends Request>(request: T, state: BodyGuardState): T {
  const read = async (target: Request): Promise<string> => {
    const text = await target.text();
    const refusal = storableTextRefusal(text);
    if (refusal) {
      state.refusal = refusal;
      throw refusal;
    }
    return text;
  };
  return new Proxy(request, {
    get(target, property) {
      if (property === 'json') {
        return async () => JSON.parse(await read(target)) as unknown;
      }
      if (property === 'text') {
        return async () => read(target);
      }
      if (property === 'clone') {
        return () => withStorableBodyGuard(target.clone(), state);
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
