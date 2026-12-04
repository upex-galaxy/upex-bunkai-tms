const REDACTED = '[REDACTED]';
const CIRCULAR = '[Circular]';
const TRUNCATED = '[Truncated]';
const REDACTION_FAILED = '[REDACTION_FAILED]';
const MAX_DEPTH = 20;

const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'refreshtoken',
  'accesstoken',
  'token',
  'password',
  'secret',
  'clientsecret',
  'apitoken',
  'authorization',
  'cookie',
  'setcookie',
  'accepturl',
]);

const PAT_SHAPE = /(bk_pat_[\w-]{12}\.)[\w-]+/g;
const INVITE_SHAPE = /bk_inv_[\w-]+/g;
const JWT_SHAPE = /(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const QUERY_SECRET_SHAPE = /([?&#](?:token|access_token|refresh_token)=)[^&\s#"']+/gi;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

function redactString(text: string): string {
  return text
    .replace(PAT_SHAPE, `$1${REDACTED}`)
    .replace(INVITE_SHAPE, `bk_inv_${REDACTED}`)
    .replace(JWT_SHAPE, REDACTED)
    .replace(QUERY_SECRET_SHAPE, `$1${REDACTED}`);
}

function walkRecord(record: object, ancestors: Set<object>, depth: number): Record<string, unknown> {
  const entries = Object.entries(record).filter(([key, entry]) => !(key === 'toJSON' && typeof entry === 'function'));
  return Object.fromEntries(entries.map(([key, entry]): [string, unknown] => {
    const normalized = normalizeKey(key);
    if (SENSITIVE_KEYS.has(normalized)) {
      return [key, entry === null || entry === undefined ? entry : REDACTED];
    }
    if (normalized === 'pat' && typeof entry === 'string') {
      return [key, REDACTED];
    }
    return [key, walk(entry, ancestors, depth + 1)];
  }));
}

function walkError(error: Error, ancestors: Set<object>, depth: number): Record<string, unknown> {
  const result: Record<string, unknown> = {
    ...walkRecord(error, ancestors, depth),
    name: error.name,
    message: redactString(error.message),
  };
  if (error.stack) {
    result.stack = redactString(error.stack);
  }
  if ('cause' in error) {
    result.cause = walk(error.cause, ancestors, depth + 1);
  }
  return result;
}

function walk(value: unknown, ancestors: Set<object>, depth: number): unknown {
  if (typeof value === 'string') {
    return redactString(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (ancestors.has(value)) {
    return CIRCULAR;
  }
  if (depth >= MAX_DEPTH) {
    return TRUNCATED;
  }
  ancestors.add(value);
  try {
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') {
      const replaced: unknown = toJSON.call(value, '');
      if (replaced !== value) {
        return walk(replaced, ancestors, depth + 1);
      }
    }
    if (Array.isArray(value)) {
      return value.map(item => walk(item, ancestors, depth + 1));
    }
    if (value instanceof Error) {
      return walkError(value, ancestors, depth);
    }
    return walkRecord(value, ancestors, depth);
  }
  finally {
    ancestors.delete(value);
  }
}

export function redactSecrets(value: unknown): unknown {
  try {
    return walk(value, new Set(), 0);
  }
  catch {
    return REDACTION_FAILED;
  }
}
