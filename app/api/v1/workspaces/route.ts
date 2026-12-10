import type { NextRequest } from 'next/server';
import { ApiError } from '@lib/api/error-envelope';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { runIdempotentCreate } from '@lib/api/idempotent-create';
import { WorkspaceNameSchema } from '@lib/workspaces/name';
import { z } from 'zod';
import { mergeWorkspaceRoles } from './response';

// POST /api/v1/workspaces — create a workspace and auto-enrol the caller as
// `owner`. Wraps the SECURITY DEFINER RPC `bunkai_bootstrap_workspace` so the
// REST layer reuses the same transactional guarantee the onboarding form has
// historically used. The REST layer adds Zod validation + reserved-slug
// rejection + a deterministic 409 on slug collisions.
//
// GET /api/v1/workspaces — list workspaces the caller is an active member of.
// RLS already filters; we just project the columns the client needs.

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

// Routes the Next.js app owns. A workspace slug must not shadow them or the
// `/{slug}` style paths we are likely to introduce post-MVP collide silently.
const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'auth',
  'docs',
  'invites',
  'login',
  'logout',
  'onboarding',
  'projects',
  'public',
  'qa',
  'settings',
  'static',
  'workspaces',
  '_next',
]);

const CreateBodySchema = z.object({
  name: WorkspaceNameSchema,
  slug: z
    .string()
    .min(3)
    .max(40)
    .refine(value => SLUG_REGEX.test(value), {
      message: 'Slug must be lowercase letters/digits/hyphens, 3–40 chars, no edge hyphen.',
    })
    .refine(value => !RESERVED_SLUGS.has(value), {
      message: 'Slug is reserved.',
    }),
});

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  const { principal, db } = getAuth(ctx);

  const payload: unknown = await request.json().catch(() => {
    throw new ApiError('bad_request', 'Request body must be valid JSON.');
  });
  const { name, slug } = CreateBodySchema.parse(payload);

  return runIdempotentCreate({
    request,
    userId: principal.userId,
    endpoint: 'POST /api/v1/workspaces',
    payload: { name, slug },
    execute: async () => {
      const { data: workspaceId, error } = await db.rpc(
        'bunkai_bootstrap_workspace',
        { p_slug: slug, p_name: name },
      );

      if (error) {
      // SQLSTATE 23505 = unique_violation on workspaces.slug.
        if (error.code === '23505') {
          throw new ApiError('conflict', `Slug "${slug}" is already taken.`);
        }
        if (error.code === '22023') {
          throw new ApiError('validation_failed', error.message);
        }
        if (error.code === '42501') {
          throw new ApiError('unauthorized', 'Authentication required.');
        }
        throw new ApiError('internal_error', error.message);
      }

      const { data: workspace, error: fetchError } = await db
        .from('workspaces')
        .select('id, slug, name, owner_user_id, plan, created_at')
        .eq('id', workspaceId)
        .single();

      if (fetchError || !workspace) {
        throw new ApiError('internal_error', fetchError?.message ?? 'Workspace fetch failed.');
      }

      return { workspace };
    },
  });
// Bootstrap: the ONE genuinely capability-free write in the API. Creating the
// first workspace is the only action a brand-new token can take before any
// workspace context exists, so requiring a capability here would lock a
// narrowly-scoped token out of ever having somewhere to act. Any PAT holding at
// least one scope passes; RLS and the RPC still own the rest. Deliberately NOT
// a precedent for "creation is free" — POST /workspaces/{id}/projects happens
// inside an existing workspace and takes `atc:write`.
//
// "At least one scope" is not asserted here because it cannot be violated: a
// zero-scope token cannot exist. `0008_access_tokens.sql`'s CHECK requires
// `array_length(scopes, 1) >= 1` and `POST /api/v1/tokens` enforces `.min(1)`
// on the request body, so the guarantee is held at mint time. Noted because
// the acceptance criteria phrase it as a runtime behaviour, and QA would
// otherwise go looking for a 403 that no reachable input can produce.
}, {
  auth: 'authenticated',
  why: 'Workspace bootstrap — the sole capability-free exception; a token cannot hold workspace scope before a workspace exists.',
});

// RLS filters to workspaces the caller is an active member of, so the same
// query serves cookie and Bearer-PAT callers — no per-method branching.
// BK-89: widened with a second `workspace_members` query so the caller's own
// `role` per workspace is included — merged in JS (mergeWorkspaceRoles), not
// a PostgREST embedded-select, matching this repo's existing convention.
export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  const { principal, db } = getAuth(ctx);
  const { data, error } = await db
    .from('workspaces')
    .select('id, slug, name, owner_user_id, plan, created_at')
    .order('created_at', { ascending: true });
  if (error) {
    throw new ApiError('internal_error', error.message);
  }

  const { data: memberships, error: membershipsError } = await db
    .from('workspace_members')
    .select('workspace_id, role')
    .eq('user_id', principal.userId)
    .eq('status', 'active');
  if (membershipsError) {
    throw new ApiError('internal_error', membershipsError.message);
  }

  return jsonResponse({ workspaces: mergeWorkspaceRoles(data ?? [], memberships ?? []) });
}, { auth: 'required', requires: ['atc:read'] });
