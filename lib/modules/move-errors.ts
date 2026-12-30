import type { RpcError } from './restore-errors';
import { ApiError } from '@lib/api/error-envelope';
import { detailOf } from './restore-errors';

export const ATC_OUTSIDE_USER_STORY_BRANCH = 'atc_outside_user_story_branch';

const NAMED_ATCS = 3;

interface StrandedAtc {
  id: string
  slug: string
  title: string
  archived: boolean
  user_story_id: string
  user_story_title: string
}

export function strandedAtcError(error: RpcError): ApiError | null {
  if (!error.message.includes(ATC_OUTSIDE_USER_STORY_BRANCH)) {
    return null;
  }
  const detail = detailOf(error);
  const atcs = Array.isArray(detail.atcs) ? detail.atcs as StrandedAtc[] : [];
  const count = typeof detail.atc_count === 'number' ? detail.atc_count : null;
  return new ApiError('validation_failed', strandedMessage(atcs, count), {
    details: { reason: ATC_OUTSIDE_USER_STORY_BRANCH, atc_count: count, atcs },
  });
}

function strandedMessage(atcs: StrandedAtc[], count: number | null): string {
  const single = count === 1;
  const subject = count === null ? 'ATCs' : `${count} ${single ? 'ATC' : 'ATCs'}`;
  const owner = single ? 'its' : 'their';
  return `This move would leave ${subject} outside ${owner} User Story's module branch${nameList(atcs, count)}. ${remedy(atcs, single)} ${owner} User Story's module and retry.`;
}

function nameList(atcs: StrandedAtc[], count: number | null): string {
  if (atcs.length === 0) {
    return '';
  }
  const named = atcs.slice(0, NAMED_ATCS).map(atc => `"${atc.title}"${atc.archived ? ' (archived)' : ''}`);
  const rest = (count ?? atcs.length) - named.length;
  return `: ${named.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

function remedy(atcs: StrandedAtc[], single: boolean): string {
  if (!atcs.some(atc => atc.archived)) {
    return single ? 'Move it to' : 'Move them to';
  }
  return single
    ? 'Restore it first, with its User Story or Module if that is archived too. Then move it to'
    : 'Restore the archived ones first, with their User Story or Module if that is archived too. Then move them all to';
}
