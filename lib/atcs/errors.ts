import { ApiError } from '@lib/api/error-envelope';
import { throwIfProjectReadOnly } from '@lib/api/project-read-only';
import { ATC_LAYERS, ATC_PRIORITIES, ATC_TECHNIQUES, ATC_TITLE_MIN } from '@lib/atcs/validation';

// BK-18 — map a bunkai_create_atc / bunkai_update_atc / bunkai_get_atc RPC error
// (Postgres SQLSTATE) to the canonical API envelope. The RPCs raise custom
// 45xxx codes for the domain rules; 42501/P0002/23505 are standard SQLSTATEs.
export const ATC_WRITE_ROLE_MESSAGE = 'Changing ATCs requires the member role or higher.';

export function mapAtcRpcError(error: { code?: string, message: string }): never {
  throwIfProjectReadOnly(error);
  switch (error.code) {
    // BK-622 — 23514 is Postgres' generic check_violation. It reached here
    // (and fell through to the 500 default below) for `atcs_title_min_length`
    // (0058) when a title trimmed below the 3-char floor at write time even
    // though the pre-trim string passed Zod's `.min()` — see validation.ts.
    // The Zod `.trim()` fix closes that specific gap at the door; this case
    // is defence in depth for any write path that reaches the RPC without
    // going through the route's schema, and for any future CHECK on this
    // table. Never surfaces the raw Postgres constraint text to the caller.
    case '23514': {
      const constraint = parseCheckConstraintName(error.message);
      if (constraint === 'atcs_title_min_length') {
        throw new ApiError('validation_failed', `Title must be at least ${ATC_TITLE_MIN} characters after trimming leading/trailing whitespace.`, {
          details: { reason: 'title_too_short' },
        });
      }
      // BK-399 — the two classification CHECKs (migration 0087). Same shape as
      // the title branch above: a caller that reaches the RPC without passing
      // through AtcWriteBodySchema (direct PostgREST, or the web editor's
      // saveAtcAction) still gets the canonical 422 with a specific reason
      // instead of the generic check-constraint fallthrough.
      if (constraint === 'atcs_technique_allowed') {
        throw new ApiError('validation_failed', `Technique must be one of: ${ATC_TECHNIQUES.join(', ')}.`, {
          details: { reason: 'technique_invalid' },
        });
      }
      if (constraint === 'atcs_priority_allowed') {
        throw new ApiError('validation_failed', `Priority must be one of: ${ATC_PRIORITIES.join(', ')}.`, {
          details: { reason: 'priority_invalid' },
        });
      }
      // BK-886 — the `layer` CHECK is declared inline in 0004_atcs.sql, so
      // Postgres auto-names it `atcs_layer_check`. Without this branch a bad
      // layer from the web editor fell to the generic fallthrough below.
      if (constraint === 'atcs_layer_check') {
        throw new ApiError('validation_failed', `Layer must be one of: ${ATC_LAYERS.join(', ')}.`, {
          details: { reason: 'layer_invalid' },
        });
      }
      throw new ApiError('validation_failed', 'The request failed a database validation rule.', {
        details: { reason: 'check_constraint_violation' },
      });
    }
    case '42501':
      throw new ApiError('forbidden', 'You must be a member of this workspace with write access.', {
        details: { reason: 'not_a_member' },
      });
    case 'P0002':
      throw new ApiError('not_found', 'ATC, user story, or module not found.', {
        details: { reason: 'not_found' },
      });
    case '45020':
      throw new ApiError('ac_outside_user_story', 'Every acceptance criterion must belong to the given user story.', {
        details: { reason: 'ac_outside_user_story' },
      });
    case '45021':
      throw new ApiError('module_outside_project_subtree', 'The module must be the user story\'s module or a descendant in the same project.', {
        details: { reason: 'module_outside_project_subtree' },
      });
    case '45022': {
      const currentVersion = parseConflictVersion(error.message);
      throw new ApiError('conflict', 'The ATC was modified by another request.', {
        details: {
          reason: 'version_conflict',
          ...(currentVersion !== null ? { current_version: currentVersion } : {}),
        },
      });
    }
    case '45023':
      // BK-23 — duplicate's computed `<source> (copy)` title would exceed 200
      // chars. PO-PENDING: reject vs truncate (see implementation-plan §6).
      throw new ApiError('validation_failed', 'The duplicate\'s title would exceed 200 characters. Provide a shorter title.', {
        details: { reason: 'title_too_long' },
      });
    case '23505':
      throw new ApiError('slug_collision', 'An ATC with this slug already exists in the project. Retry to generate a new one.', {
        details: { reason: 'slug_collision' },
      });
    case '45025':
      // BK-571 — AC-08. An archived ATC is frozen until it is restored; raised by
      // bunkai_update_atc and bunkai_duplicate_atc after their write gate, so only
      // someone who could edit the ATC ever sees it.
      throw new ApiError('conflict', 'This ATC is archived. Restore it, or its archived Module or User Story, before changing it.', {
        details: { reason: 'atc_archived' },
      });
    case '45026':
      // BK-507 — the bulk edit's selection was empty, malformed or over the 200
      // ceiling. The route's schema catches most of it first; this is the backstop
      // for a caller that skips the route.
      throw new ApiError('validation_failed', 'The selection must hold between 1 and 200 ATCs.', {
        details: { reason: 'bulk_selection_invalid' },
      });
    case '45027':
      throw new ApiError('validation_failed', 'The requested bulk change is not valid.', {
        details: { reason: 'bulk_change_invalid' },
      });
    case '45024':
      // BK-144 — RPC-layer backstop (migration 0053). The route's zod schema
      // (AtcWriteBodySchema.tags.max(MAX_ATC_TAGS)) already rejects this before
      // the RPC is reached, so this only fires for a caller that skips the
      // route entirely (e.g. a direct PostgREST call).
      throw new ApiError('validation_failed', 'An ATC can have at most 10 tags.', {
        details: { reason: 'tags_limit_exceeded' },
      });
    case '40P01':
      throw new ApiError('conflict', 'Another change to this ATC or its module got in the way. Nothing changed. Try again.', {
        details: { reason: 'concurrent_change' },
      });
    default:
      throw new ApiError('internal_error', error.message);
  }
}

// BK-22 — map a bunkai_atc_usage RPC error to the canonical API envelope. The
// usage RPC is read-only and raises exactly ONE domain error: P0002 for a
// nonexistent, archived, or cross-workspace ATC (the membership gate and the
// existence check collapse into the same uniform not_found, INV-3 — no
// existence leak). Zero chaining Tests is NOT an error (the RPC returns an
// empty list, the route surfaces 200), so it never reaches here.
export function mapAtcUsageRpcError(error: { code?: string, message: string }): never {
  throwIfProjectReadOnly(error);
  switch (error.code) {
    case 'P0002':
      throw new ApiError('not_found', 'ATC not found.', {
        details: { reason: 'not_found' },
      });
    default:
      throw new ApiError('internal_error', error.message);
  }
}

// The version-conflict RPC raises `version_conflict:<current>` so the route can
// surface the live version in the 409 body without a second round-trip.
function parseConflictVersion(message: string): number | null {
  const match = /version_conflict:(\d+)/.exec(message);
  return match ? Number(match[1]) : null;
}

// Postgres' check_violation message is
// `new row for relation "…" violates check constraint "<name>"` — pull the
// constraint name out so 23514 can be mapped per-constraint without ever
// forwarding the raw message text to the caller.
function parseCheckConstraintName(message: string): string | null {
  const match = /violates check constraint "([^"]+)"/.exec(message);
  return match ? match[1] : null;
}
