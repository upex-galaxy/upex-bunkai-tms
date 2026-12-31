import type { RpcError } from '@lib/modules/restore-errors';
import { ApiError } from '@lib/api/error-envelope';
import { PROJECT_READ_ONLY_SQLSTATE, projectReadOnlyError } from '@lib/api/project-read-only';
import { forbiddenRole } from '@lib/api/role-refusal';
import { detailOf, text } from '@lib/modules/restore-errors';

export const STORY_MOVE_REFUSALS = {
  DESTINATION_ARCHIVED: 'destination_archived',
  DESTINATION_INVALID: 'destination_invalid',
  ATC_IDENTIFIER_TAKEN: 'atc_identifier_taken',
  CONCURRENT_CHANGE: 'concurrent_change',
} as const;

export function storyMoveErrorFrom(error: RpcError): ApiError {
  switch (error.code) {
    case '42501':
      return forbiddenRole('Moving a user story requires the member role or higher.');
    case 'P0002':
      return new ApiError('not_found', 'Story not found.');
    case PROJECT_READ_ONLY_SQLSTATE:
      return projectReadOnlyError();
    case '45820':
      return new ApiError('validation_failed', 'That module is archived. Pick an active module.', {
        details: { reason: STORY_MOVE_REFUSALS.DESTINATION_ARCHIVED },
      });
    case '45821':
      return new ApiError('validation_failed', 'That module is not in this project. Pick another module.', {
        details: { reason: STORY_MOVE_REFUSALS.DESTINATION_INVALID },
      });
    case '45822':
      return identifierTaken(detailOf(error));
    case '40P01':
    case '40001':
      return new ApiError('conflict', 'Another change to this project got in the way. Nothing changed. Try again.', {
        details: { reason: STORY_MOVE_REFUSALS.CONCURRENT_CHANGE },
      });
    case '23505':
      return error.message.includes('atcs_project_id_slug_key')
        ? identifierTaken({})
        : new ApiError('internal_error', error.message);
    default:
      return new ApiError('internal_error', error.message);
  }
}

function identifierTaken(detail: Record<string, unknown>): ApiError {
  const title = text(detail.atc_title);
  const identifier = text(detail.identifier);
  const holder = text(detail.holder_atc_title);
  const atc = title === null ? 'An ATC of this story' : `"${title}"`;
  const taken = identifier === null ? 'an identifier' : `the identifier ${identifier}`;
  const owner = holder === null ? 'another ATC already uses' : `"${holder}" already uses`;
  return new ApiError('conflict', `${atc} would take ${taken}, which ${owner}. Nothing was moved.`, {
    details: {
      reason: STORY_MOVE_REFUSALS.ATC_IDENTIFIER_TAKEN,
      atc_id: text(detail.atc_id),
      atc_slug: text(detail.atc_slug),
      atc_title: title,
      identifier,
      holder_atc_id: text(detail.holder_atc_id),
      holder_atc_title: holder,
    },
  });
}
