import type { DuplicateCandidate, TakenSibling } from '@lib/modules/duplicate-name';
import type { ModuleNameError } from '@lib/modules/path';
import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { runIdempotentCreate } from '@lib/api/idempotent-create';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { archivedNameConflict } from '@lib/modules/archived-name-conflict';
import { archivedClash, concurrentChange, duplicateErrorFrom, isNameTaken } from '@lib/modules/duplicate-errors';
import { duplicateCandidate, firstFreeCopy } from '@lib/modules/duplicate-name';
import { buildModulePath, moduleNameError } from '@lib/modules/path';
import { stripHtmlTags } from '@lib/modules/validation';
import { slugifyWithFallback } from '@lib/utils/slug';
import { z } from 'zod';

const MAX_ATTEMPTS = 10;

const BodySchema = z.object({ new_name: z.string().optional() });

type Db = ReturnType<typeof getAuth>['db'];

interface SourceModule {
  id: string
  project_id: string
  parent_module_id: string | null
  path: string
  name: string
}

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const moduleId = extractModuleId(request);
  if (!isUuid(moduleId)) {
    throw new ApiError('bad_request', 'Module id must be a UUID.');
  }

  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'module', moduleId);

  const newName = await readNewName(request);
  const chosen = newName === undefined ? null : chosenName(newName);
  const execute = async () => duplicate(db, moduleId, chosen);

  if (request.headers.get('idempotency-key') === null) {
    return jsonResponse(await execute(), { status: 201 });
  }
  return runIdempotentCreate({
    request,
    userId: principal.userId,
    endpoint: 'POST /api/v1/modules/{id}/duplicate',
    payload: { module_id: moduleId, new_name: newName ?? null },
    execute,
  });
}, { auth: 'required', requires: ['atc:write'] });

async function readNewName(request: NextRequest): Promise<string | undefined> {
  const raw = (await request.text()).trim();
  if (raw === '') {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  }
  catch {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  }
  return BodySchema.parse(parsed).new_name;
}

const NAME_REFUSALS: Record<ModuleNameError, { reason: string, message: string }> = {
  name_required: { reason: 'name_too_short', message: 'Name must be at least 2 characters.' },
  name_too_short: { reason: 'name_too_short', message: 'Name must be at least 2 characters.' },
  name_too_long: { reason: 'name_too_long', message: 'Name must be at most 80 characters.' },
  name_no_alphanumeric: { reason: 'name_no_alphanumeric', message: 'Name must contain at least one alphanumeric character.' },
};

function chosenName(raw: string): string {
  const name = stripHtmlTags(raw).trim();
  const failure = moduleNameError(name);
  if (failure) {
    const { reason, message } = NAME_REFUSALS[failure];
    throw new ApiError('validation_failed', message, { details: { reason } });
  }
  return name;
}

async function duplicate(db: Db, moduleId: string, chosen: string | null) {
  const { data: source, error } = await db
    .from('modules')
    .select('id, project_id, parent_module_id, path, name')
    .eq('id', moduleId)
    .is('archived_at', null)
    .maybeSingle();
  if (error) {
    throw new ApiError('internal_error', error.message);
  }
  if (!source) {
    throw new ApiError('not_found', 'Module not found.');
  }
  return chosen === null ? duplicateWithDefaultName(db, source) : duplicateAs(db, source, chosen);
}

async function duplicateAs(db: Db, source: SourceModule, name: string) {
  const segment = slugifyWithFallback(name, 'module', 1);
  const { data, error } = await callDuplicate(db, source.id, { name, segment });
  if (!error) {
    return data;
  }
  if (!isNameTaken(error)) {
    throw duplicateErrorFrom(error);
  }
  const parentPath = source.path.split('/').slice(0, -1).join('/');
  throw archivedClash(error)
    ?? (await archivedNameConflict(db, { projectId: source.project_id, path: buildModulePath(parentPath, segment) }))
    ?? new ApiError('conflict', 'A module with this name already exists under the same parent.', {
      details: { reason: 'module_slug_duplicate' },
    });
}

async function duplicateWithDefaultName(db: Db, source: SourceModule) {
  const siblings = await readSiblings(db, source);
  let copy = firstFreeCopy(source.name, siblings);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const { data, error } = await callDuplicate(db, source.id, duplicateCandidate(source.name, copy));
    if (!error) {
      return data;
    }
    if (!isNameTaken(error)) {
      throw duplicateErrorFrom(error);
    }
    copy = firstFreeCopy(source.name, siblings, copy + 1);
  }
  throw concurrentChange();
}

async function readSiblings(db: Db, source: SourceModule): Promise<TakenSibling[]> {
  const scoped = db.from('modules').select('name, path').eq('project_id', source.project_id);
  const { data, error } = await (source.parent_module_id === null
    ? scoped.is('parent_module_id', null)
    : scoped.eq('parent_module_id', source.parent_module_id));
  if (error) {
    throw new ApiError('internal_error', error.message);
  }
  return data ?? [];
}

async function callDuplicate(db: Db, moduleId: string, target: DuplicateCandidate) {
  return db.rpc('bunkai_duplicate_module', {
    p_module_id: moduleId,
    p_name: target.name,
    p_segment: target.segment,
  });
}

function extractModuleId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/').filter(Boolean);
  return segments.at(-2) ?? '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
