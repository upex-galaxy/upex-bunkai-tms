import { ApiError } from '@lib/api/error-envelope';

// PostgREST answers PGRST102 for a body it cannot decode, and Postgres 22P05 (or this text) for a NUL or unpaired surrogate it cannot store.
const UNSTORABLE_SQLSTATES = new Set(['PGRST102', '22P05']);
const UNSTORABLE_MESSAGE = /unsupported unicode escape sequence|\\u0000 cannot be converted to text|invalid byte sequence for encoding "UTF8": 0x00/i;

export function unstorableTextError(): ApiError {
  return new ApiError('validation_failed', 'Request failed validation.', {
    details: { issues: [{ code: 'custom', path: [], message: 'Text contains a NUL character or an unpaired surrogate, which cannot be stored.' }] },
  });
}

// Domain mappers wrap Postgres errors as internal_error with the raw message, so the failure is recognised by code or by message, like the project read-only lock.
export function isUnstorableTextFailure(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  if (raw instanceof ApiError && raw.code !== 'internal_error') {
    return false;
  }
  const value = raw as { code?: unknown, message?: unknown };
  if (typeof value.code === 'string' && UNSTORABLE_SQLSTATES.has(value.code)) {
    return true;
  }
  return typeof value.message === 'string' && UNSTORABLE_MESSAGE.test(value.message);
}
