import type { RpcError } from '@lib/modules/restore-errors';
import { ApiError } from '@lib/api/error-envelope';
import { forbiddenRole } from '@lib/api/role-refusal';
import { detailOf, refusal, RESTORE_REFUSALS, text } from '@lib/modules/restore-errors';

export function storyRestoreErrorFrom(error: RpcError): ApiError {
  const detail = detailOf(error);
  switch (error.code) {
    case '42501':
      return forbiddenRole('Restoring a user story requires the member role or higher.');
    case 'P0002':
      return new ApiError('not_found', 'Story not found.');
    case '45004': {
      const name = text(detail.ancestor_name);
      return refusal(
        RESTORE_REFUSALS.ANCESTOR_ARCHIVED,
        `Restore ${name === null ? 'its archived module' : `"${name}"`} first. It is still archived.`,
        { ancestor_id: text(detail.ancestor_id), ancestor_name: name },
      );
    }
    case '45006':
      return storyKeyRefusal(text(detail.external_id));
    case '40P01':
      return refusal(RESTORE_REFUSALS.CONCURRENT_CHANGE, 'Another change to this story got in the way. Nothing changed. Try again.');
    case '23505':
      return error.message.includes('user_stories_project_external_id_uniq')
        ? storyKeyRefusal(null)
        : new ApiError('internal_error', error.message);
    default:
      return new ApiError('internal_error', error.message);
  }
}

function storyKeyRefusal(key: string | null): ApiError {
  return refusal(
    RESTORE_REFUSALS.STORY_KEY_COLLISION,
    `An active user story already uses ${key === null ? 'this story\'s key' : `the key ${key}`}. Remove that story first, then retry.`,
    { external_id: key },
  );
}
