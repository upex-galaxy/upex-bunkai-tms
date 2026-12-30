import type { RpcError } from './restore-errors';
import { ApiError } from '@lib/api/error-envelope';
import { forbiddenRole } from '@lib/api/role-refusal';
import { archivedNameMessage, MODULE_NAME_ARCHIVED } from './archived-name-conflict';
import { detailOf, text } from './restore-errors';

export function isNameTaken(error: RpcError): boolean {
  return error.code === '23505'
    && (error.message.includes('module_name_taken') || error.message.includes('modules_project_id_path_key'));
}

export function archivedClash(error: RpcError): ApiError | null {
  const detail = detailOf(error);
  const name = text(detail.module_name);
  if (detail.archived !== true || name === null) {
    return null;
  }
  return new ApiError('conflict', archivedNameMessage(name), {
    details: { reason: MODULE_NAME_ARCHIVED, archived_module_id: text(detail.module_id), archived_module_name: name },
  });
}

export function duplicateErrorFrom(error: RpcError): ApiError {
  const detail = detailOf(error);
  switch (error.code) {
    case '42501':
      return forbiddenRole('Duplicating a module requires the member role or higher.');
    case 'P0002':
      return new ApiError('not_found', 'Module not found.');
    case '45810': {
      const items = typeof detail.items === 'number' ? detail.items : null;
      return new ApiError(
        'validation_failed',
        `This module has ${items === null ? 'too many' : items} items to copy and the limit is 200. Duplicate a smaller module.`,
        { details: { reason: 'duplicate_limit_exceeded', limit: 200, items } },
      );
    }
    case '45811': {
      const title = text(detail.atc_title);
      const slug = text(detail.atc_slug);
      return new ApiError(
        'validation_failed',
        `The ATC ${slug ?? 'in this module'}${title === null ? '' : ` ("${title}")`} has a title under 3 characters. Give it a longer title, then retry.`,
        { details: { reason: 'source_atc_title_too_short', atc_id: text(detail.atc_id), atc_slug: slug, atc_title: title } },
      );
    }
    case '40001':
    case '40P01':
    case '23505':
      return concurrentChange();
    default:
      return new ApiError('internal_error', error.message);
  }
}

export function concurrentChange(): ApiError {
  return new ApiError('conflict', 'Another change to this tree got in the way. Nothing was copied. Try again.', {
    details: { reason: 'concurrent_change' },
  });
}
