import { ApiError } from '@lib/api/error-envelope';

// PostgREST answers PGRST102 for a body it cannot decode, and Postgres 22P05 (or this text) for a NUL or unpaired surrogate it cannot store.
const UNSTORABLE_SQLSTATE = '22P05';
// PGRST102 is also PostgREST's generic invalid-json error, so it counts only when the text names the character problem.
const GENERIC_PGRST_CODE = 'PGRST102';
const UNICODE_HINT = /unicode|surrogate|\\u0000/i;
const UNSTORABLE_MESSAGE = /unsupported unicode escape sequence|\\u0000 cannot be converted to text|invalid byte sequence for encoding "UTF8": 0x00/i;

export function unstorableTextError(): ApiError {
  return new ApiError('validation_failed', 'Request failed validation.', {
    details: { issues: [{ code: 'custom', path: [], message: 'Text contains a NUL character or an unpaired surrogate, which cannot be stored.' }] },
  });
}

function failureText(value: { message?: unknown, details?: unknown, hint?: unknown }): string {
  return [value.message, value.details, value.hint].filter((part): part is string => typeof part === 'string').join(' ');
}

export function unstorableFailureText(raw: unknown): string {
  return typeof raw === 'object' && raw !== null ? failureText(raw) : '';
}

// Domain mappers wrap Postgres errors as internal_error with the raw message, so the failure is recognised by code or by message, like the project read-only lock.
export function isUnstorableTextFailure(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  if (raw instanceof ApiError && raw.code !== 'internal_error') {
    return false;
  }
  const value = raw as { code?: unknown };
  const text = failureText(raw);
  if (value.code === UNSTORABLE_SQLSTATE) {
    return true;
  }
  if (value.code === GENERIC_PGRST_CODE) {
    return UNICODE_HINT.test(text);
  }
  return UNSTORABLE_MESSAGE.test(text);
}
