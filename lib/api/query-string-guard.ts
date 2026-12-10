import { ApiError } from '@lib/api/error-envelope';
import { hasUnstorableCharacter } from '@lib/utils/storable-text';

const MESSAGE = 'Query parameter name or value contains a NUL character or an unpaired surrogate, which cannot be stored.';

export function queryStringRefusal(params: URLSearchParams): ApiError | null {
  for (const [key, value] of params) {
    if (hasUnstorableCharacter(key) || hasUnstorableCharacter(value)) {
      return new ApiError('validation_failed', 'Request query failed validation.', {
        details: { issues: [{ code: 'custom', path: [key], message: MESSAGE }] },
      });
    }
  }
  return null;
}
