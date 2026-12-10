import { ApiError } from '@lib/api/error-envelope';
import { hasUnstorableCharacter } from '@lib/utils/storable-text';

const MESSAGE = 'Query parameter contains a NUL character or an unpaired surrogate, which cannot be stored.';

export function queryStringRefusal(params: URLSearchParams): ApiError | null {
  for (const [key, value] of params) {
    const reason = hasUnstorableCharacter(key) ? 'key' : hasUnstorableCharacter(value) ? 'value' : null;
    if (reason) {
      return new ApiError('validation_failed', 'Request query failed validation.', {
        details: { issues: [{ code: 'custom', path: [key], message: MESSAGE }] },
      });
    }
  }
  return null;
}
