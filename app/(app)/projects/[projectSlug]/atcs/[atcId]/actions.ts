'use server';

import type { AtcPriority, AtcTechnique } from '@lib/types';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { throwIfMemberBelowWriteRole } from '@lib/api/role-refusal';
import { parseAssertionsYaml, parseStepsMarkdown } from '@lib/atc-parse';
import { TAG_CAP_MESSAGE, TITLE_MESSAGE, titleValid } from '@lib/atcs/builder-guards';
import { ATC_WRITE_ROLE_MESSAGE, mapAtcRpcError } from '@lib/atcs/errors';
import { sanitizeAtcAssertions, sanitizeAtcSteps } from '@lib/atcs/sanitize';
import { MAX_ATC_TAGS } from '@lib/atcs/validation';
import { atcUsage, updateAtc } from '@lib/supabase/rpc';
import { createClient } from '@lib/supabase/server';
import { revalidatePath } from 'next/cache';

export interface SaveAtcActionInput {
  atcId: string
  projectSlug: string
  title: string
  layer: string
  tags: string[]
  // BK-399 — REQUIRED keys carrying a nullable value, deliberately not
  // `technique?:`. `bunkai_update_atc` writes `technique = p_technique`
  // UNCONDITIONALLY and the parameter defaults to null, so a caller that simply
  // omits the field silently NULLs a classification the user set through the
  // API — a version bump and an `atc.updated` event for a value nobody asked to
  // clear. Making the keys required turns that omission into a compile error at
  // every call site instead of a data-loss bug at runtime.
  technique: AtcTechnique | null
  priority: AtcPriority | null
  userStoryId: string
  stepsMarkdown: string
  assertionsYaml: string
  acIds: string[]
}

export type SaveAtcActionResult
  = | { ok: true, affectedTestCount: number, archivedTestCount: number }
    | { ok: false, error: string };

// Edit an ATC from the web editor. Unified onto the canonical bunkai_update_atc
// RPC (the same path the headless PATCH /api/v1/atcs/{id} uses) so a UI edit
// behaves identically to an API edit: it bumps the version, full-replaces the
// children, and — crucially — emits the `atc.updated` event carrying the real
// affected_test_ids (the legacy bunkai_save_atc never emitted, so UI edits were
// invisible to search reindex / future notifications). user_story_id is immutable
// on edit (the RPC ignores it; the editor locks the story selector), so only the
// title/layer/technique/priority/tags/steps/assertions and the AC bindings
// within the fixed story change. Optimistic locking is left off here (ifMatch null = last-write-wins),
// matching the editor's current single-user save UX.
export async function saveAtcAction(input: SaveAtcActionInput): Promise<SaveAtcActionResult> {
  if (!input.userStoryId) {
    return { ok: false, error: 'Bind to a user story before saving.' };
  }
  if (input.acIds.length === 0) {
    return { ok: false, error: 'Bind at least one acceptance criterion.' };
  }
  // BK-145 — the web editor's save path bypasses AtcUpdateBodySchema entirely
  // (it calls bunkai_update_atc directly, never the PATCH route), so it never
  // enforced the BK-18 title bounds (3-200 chars) the create flow and the
  // headless API already apply. Reuse the same guard + message so a short (or
  // overlong) title is rejected identically everywhere, instead of silently
  // saving a 1-2 char title.
  if (!titleValid(input.title)) {
    return { ok: false, error: TITLE_MESSAGE };
  }
  if (input.tags.length > MAX_ATC_TAGS) {
    return { ok: false, error: TAG_CAP_MESSAGE };
  }

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return { ok: false, error: 'Your session has expired. Sign in again.' };
  }

  const { error } = await updateAtc(supabase, {
    actorUserId: auth.user.id,
    atcId: input.atcId,
    ifMatch: null,
    title: input.title.trim(),
    layer: input.layer,
    tags: input.tags,
    // BK-399 — full-replace, exactly like `layer` and `tags` above. These two
    // MUST travel on every save: see the note on SaveAtcActionInput.
    technique: input.technique,
    priority: input.priority,
    steps: sanitizeAtcSteps(parseStepsMarkdown(input.stepsMarkdown)),
    assertions: sanitizeAtcAssertions(parseAssertionsYaml(input.assertionsYaml)),
    acIds: input.acIds,
  });

  if (error) {
    return { ok: false, error: await saveErrorMessage(error, { db: supabase, atcId: input.atcId }) };
  }

  revalidatePath(`/projects/${input.projectSlug}/atcs/${input.atcId}`);
  revalidatePath(`/projects/${input.projectSlug}`);

  // Report how many Tests the edit propagated to. The edit just touched the ATC,
  // not test_steps, so this read reflects the chaining Tests at save time; count
  // is DISTINCT Tests (a Test chaining the ATC multiple times counts once). A
  // failure here must not fail the save — fall back to 0.
  // BK-596: an archived Test still chains the ATC and runs the edit once it is
  // restored, so it is counted and named (AI Product Owner ruling, Q6).
  let affectedTestCount = 0;
  let archivedTestCount = 0;
  const { data: usage } = await atcUsage(supabase, {
    actorUserId: auth.user.id,
    atcId: input.atcId,
  });
  if (usage) {
    const report = usage as { count: number, archived_count?: number };
    archivedTestCount = report.archived_count ?? 0;
    affectedTestCount = report.count + archivedTestCount;
  }

  return { ok: true, affectedTestCount, archivedTestCount };
}

// Not exported: a 'use server' module may only export async functions.
const SAVE_ATC_GENERIC_ERROR = 'Could not save the ATC. Try again in a moment.';

// BK-886 — translate a bunkai_update_atc error into a message safe to show in
// the editor toast. The headless PATCH route already runs every RPC error
// through mapAtcRpcError; this action used to return `error.message` verbatim,
// so a CHECK violation surfaced raw Postgres text ("new row for relation
// "atcs" violates check constraint ...") to the user. Mapped domain errors
// carry a curated message and pass through; `internal_error` is the mapper's
// fallthrough and embeds the raw DB message, so it is replaced with a generic
// one and the original is logged server-side only.
async function saveErrorMessage(
  error: { code?: string, message: string },
  scope: { db: SupabaseClient<Database>, atcId: string },
): Promise<string> {
  try {
    await throwIfMemberBelowWriteRole(scope.db, { table: 'atcs', id: scope.atcId }, error, ATC_WRITE_ROLE_MESSAGE);
    mapAtcRpcError(error);
  }
  catch (err) {
    if (err instanceof ApiError && err.code !== 'internal_error') {
      return err.message;
    }
  }
  console.error('[saveAtcAction] unmapped bunkai_update_atc error', { code: error.code, message: error.message });
  return SAVE_ATC_GENERIC_ERROR;
}
