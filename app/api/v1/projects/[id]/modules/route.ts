import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { wantsArchivedRows } from '@lib/api/include-archived';
import { throwIfMemberBelowWriteRole } from '@lib/api/role-refusal';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';
import { sanitizeMarkdown } from '@lib/markdown/sanitize';
import { archivedNameConflict } from '@lib/modules/archived-name-conflict';
import { loadModuleTreeListing } from '@lib/modules/archived-tree';
import { buildModulePath, computeDepth, MAX_MODULE_DEPTH, nextPosition } from '@lib/modules/path';
import { stripHtmlTags } from '@lib/modules/validation';
import { hasAlphanumeric, slugifyWithFallback } from '@lib/utils/slug';
import { z } from 'zod';

// GET  /api/v1/projects/{id}/modules — the Module tree, see the handler below.
// POST /api/v1/projects/{id}/modules — a workspace member (role >= member)
// creates a module inside a project. Modules form a self-referential tree (max
// depth 6) keyed by a materialized slash-separated `path` (NO leading slash).
// The path segment is auto-derived from the name and is unique per parent; a
// collision returns 409. RLS gates the insert to members, so a non-member's
// insert is rejected by Postgrest (42501) and mapped to 403. The DB also has a
// depth CHECK and a sibling-path unique constraint as safety nets.
//
// HYBRID error model: every body-rule failure keeps the house `code`
// (`validation_failed`) but carries a granular `details.reason` so QA can tell
// the individual rules apart.

const MAX_NAME_LENGTH = 80;
const MIN_NAME_LENGTH = 2;
const MAX_DESCRIPTION_LENGTH = 500;
const DEEP_NESTING_WARNING_THRESHOLD = 5;
const DEEP_NESTING_WARNING = 'This module is nested deeply — consider keeping the tree shallow.';

const CreateBodySchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  parent_module_id: z.string().uuid().optional(),
});

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const projectId = extractProjectId(request);
  if (!isUuid(projectId)) {
    throw new ApiError('bad_request', 'Project id must be a UUID.');
  }

  const { principal, db } = getAuth(ctx);
  await assertResourceTokenWorkspace(principal, 'project', projectId);

  const payload: unknown = await request.json().catch(() => {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  });
  const { name, description, parent_module_id } = CreateBodySchema.parse(payload);

  // Names are plain text: strip HTML tags before validating/persisting (BK-69)
  // so '<script>alert(1)</script>' stores as 'alert(1)'; tag-only input then
  // fails the normal name rules below.
  const trimmedName = stripHtmlTags(name).trim();
  if (trimmedName.length < MIN_NAME_LENGTH) {
    throw new ApiError('validation_failed', 'Name must be at least 2 characters.', {
      details: { reason: 'name_too_short' },
    });
  }
  if (trimmedName.length > MAX_NAME_LENGTH) {
    throw new ApiError('validation_failed', 'Name must be at most 80 characters.', {
      details: { reason: 'name_too_long' },
    });
  }
  if (!hasAlphanumeric(trimmedName)) {
    throw new ApiError('validation_failed', 'Name must contain at least one alphanumeric character.', {
      details: { reason: 'name_no_alphanumeric' },
    });
  }
  if (description !== undefined && description.length > MAX_DESCRIPTION_LENGTH) {
    throw new ApiError('validation_failed', 'Description must be at most 500 characters.', {
      details: { reason: 'description_too_long' },
    });
  }

  // Resolve the parent (if any) to derive its path and the resulting depth.
  // RLS scopes the lookup to modules the caller can read; same-project parent
  // is NOT enforced by RLS, so we check `parent.project_id` in the app layer.
  let parentPath = '';
  if (parent_module_id !== undefined) {
    const { data: parent, error: parentError } = await db
      .from('modules')
      .select('id, path, project_id')
      .eq('id', parent_module_id)
      .maybeSingle();

    if (parentError) {
      throw new ApiError('internal_error', parentError.message);
    }
    if (!parent || parent.project_id !== projectId) {
      throw new ApiError('validation_failed', 'Parent module not found in this project.', {
        details: { reason: 'parent_invalid' },
      });
    }
    parentPath = parent.path;
  }

  const resultingDepth = computeDepth(parentPath) + 1;
  if (resultingDepth > MAX_MODULE_DEPTH) {
    throw new ApiError('validation_failed', 'Module nesting cannot exceed 6 levels.', {
      details: { reason: 'depth_exceeded' },
    });
  }
  const warning = resultingDepth >= DEEP_NESTING_WARNING_THRESHOLD;

  // Derive the path segment with a deterministic hash fallback (BK-53): names
  // with no Latin-transliterable chars (CJK, Cyrillic) get `module-<hash>`
  // instead of failing on an empty derived slug.
  const segment = slugifyWithFallback(trimmedName, 'module', 1);
  const path = buildModulePath(parentPath, segment);

  // Position = max sibling position + 1 within the (project_id, parent) set.
  // Best-effort; RLS scopes the read to siblings the caller can see.
  let siblingQuery = db
    .from('modules')
    .select('position')
    .eq('project_id', projectId);
  siblingQuery = parent_module_id !== undefined
    ? siblingQuery.eq('parent_module_id', parent_module_id)
    : siblingQuery.is('parent_module_id', null);

  const { data: siblings, error: siblingError } = await siblingQuery;
  if (siblingError) {
    throw new ApiError('internal_error', siblingError.message);
  }
  const position = nextPosition((siblings ?? []).map(s => s.position));

  // RLS gates the insert to members with role >= member. A Viewer and a
  // non-member get the same Postgrest denial; the project read splits them.
  const { data, error } = await db
    .from('modules')
    .insert({
      project_id: projectId,
      parent_module_id: parent_module_id ?? null,
      path,
      name: trimmedName,
      position,
      // Sanitize on save (BK-16 defense-in-depth): strip dangerous raw HTML and
      // unsafe link schemes from the stored Markdown. The renderer re-sanitizes.
      description: description !== undefined ? sanitizeMarkdown(description) : null,
    })
    .select('id, project_id, parent_module_id, path, name, position, description, created_at')
    .single();

  if (error) {
    // SQLSTATE 23505 = unique_violation on modules(project_id, path).
    if (error.code === '23505') {
      throw (await archivedNameConflict(db, { projectId, path })) ?? new ApiError('conflict', 'A module with this name already exists under the same parent.', {
        details: { reason: 'module_slug_duplicate' },
      });
    }
    // SQLSTATE 23514 = check_violation — the depth CHECK is the DB safety net.
    if (error.code === '23514') {
      throw new ApiError('validation_failed', 'Module nesting cannot exceed 6 levels.', {
        details: { reason: 'depth_exceeded' },
      });
    }
    await throwIfMemberBelowWriteRole(db, { table: 'projects', id: projectId }, error, 'Creating modules requires the member role or higher.');
    if (error.code === '42501' || error.message.toLowerCase().includes('row-level security')) {
      throw new ApiError('forbidden', 'You must be a member of this project to create a module.', {
        details: { reason: 'not_a_member' },
      });
    }
    throw new ApiError('internal_error', error.message);
  }

  return jsonResponse(
    { module: data, ...(warning ? { warning: DEEP_NESTING_WARNING } : {}) },
    { status: 201 },
  );
}, { auth: 'required', requires: ['atc:write'] });

// GET /api/v1/projects/{id}/modules — the Project's Module tree as flat lists: its
// Modules, their User Stories and those Stories' Acceptance Criteria (BK-601). Live
// rows only, unless `?include_archived=true`: then archived rows come too, each
// saying when it was archived, and by whom when that was recorded. RLS scopes every
// read, so the opt-in changes visibility, never permission: a viewer can read the
// archive and an outsider gets 404.
export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  const projectId = extractProjectId(request);
  if (!isUuid(projectId)) {
    throw new ApiError('bad_request', 'Project id must be a UUID.');
  }

  const { db } = getAuth(ctx);

  const { data: project, error: projectError } = await db
    .from('projects')
    .select('id, workspace_id')
    .eq('id', projectId)
    .maybeSingle();
  if (projectError) {
    throw new ApiError('internal_error', projectError.message);
  }
  if (!project) {
    throw new ApiError('not_found', 'Project not found.');
  }

  const listing = await loadModuleTreeListing(db, {
    projectId,
    workspaceId: project.workspace_id,
    includeArchived: wantsArchivedRows(request),
  });

  return jsonResponse(listing, { status: 200 });
}, { auth: 'required', requires: ['atc:read'] });

function extractProjectId(request: NextRequest): string {
  const segments = new URL(request.url).pathname.split('/');
  const idx = segments.lastIndexOf('projects');
  return idx >= 0 ? (segments[idx + 1] ?? '') : '';
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}
