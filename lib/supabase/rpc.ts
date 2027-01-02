import type { CiContext } from '@lib/runs/ci-context';
import type { Database, Json } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';

// Typed wrappers around our `bunkai_*` RPCs. Keeps call-sites short and
// guarantees argument names stay in sync with the migration files. Each
// wrapper returns the `{ data, error }` shape Postgrest already produces so
// callers can branch on `error` uniformly.

type Client = SupabaseClient<Database>;

export interface BootstrapWorkspaceArgs {
  slug: string
  name: string
}

export async function bootstrapWorkspace(supabase: Client, args: BootstrapWorkspaceArgs) {
  return supabase.rpc('bunkai_bootstrap_workspace', {
    p_slug: args.slug,
    p_name: args.name,
  });
}

// BK-90 (Slice A) — self-service "leave workspace". The SECURITY DEFINER RPC
// (migration 0044) atomically validates active membership, applies the
// last-membership + count-based sole-owner guards, deletes the caller's
// workspace_members row, and soft-revokes their workspace-scoped PATs.
export interface LeaveWorkspaceArgs {
  workspaceId: string
}

export async function leaveWorkspace(supabase: Client, args: LeaveWorkspaceArgs) {
  return supabase.rpc('bunkai_leave_workspace', {
    p_workspace_id: args.workspaceId,
  });
}

// BK-572 — remove a teammate from a workspace (ADR-0022). The SECURITY
// DEFINER RPC (migration 0114) binds the actor to auth.uid(), applies the
// role ladder, and in one transaction unassigns the target's Bugs, revokes
// their workspace-scoped PATs and pending invites, deletes the membership row
// and writes `member.removed`. Call it with the caller's OWN client.
export interface RemoveWorkspaceMemberArgs {
  workspaceId: string
  userId: string
}

export async function removeWorkspaceMember(supabase: Client, args: RemoveWorkspaceMemberArgs) {
  return supabase.rpc('bunkai_remove_workspace_member', {
    p_workspace_id: args.workspaceId,
    p_user_id: args.userId,
  });
}

// BK-2542 — change a teammate's role (migration 0144, ADR-0022). The SECURITY
// DEFINER RPC binds the actor to auth.uid(), takes 0114's lock and ladder, and
// in one transaction sets the role, unassigns the target's Bugs when the new
// role is viewer and writes `member.role_changed`. Call it with the caller's
// OWN client.
export interface ChangeWorkspaceMemberRoleArgs {
  workspaceId: string
  userId: string
  role: string
}

export async function changeWorkspaceMemberRole(supabase: Client, args: ChangeWorkspaceMemberRoleArgs) {
  return supabase.rpc('bunkai_change_workspace_member_role', {
    p_workspace_id: args.workspaceId,
    p_user_id: args.userId,
    p_role: args.role,
  });
}

// BK-1589 — redeem a workspace invite in one transaction (migration 0118). The
// SECURITY DEFINER RPC locks the inviter's and invitee's member rows, re-checks
// the invite, never demotes, and refuses an inviter who lost the authority. Its
// EXECUTE is granted to service_role only: call it with the ADMIN client, and
// only after the route's token hash and email gate. The hash is sent again
// (migration 0158) so the function rechecks it under the invite row lock.
export interface AcceptWorkspaceInviteArgs {
  inviteId: string
  userId: string
  tokenHash: string
}

export async function acceptWorkspaceInvite(admin: Client, args: AcceptWorkspaceInviteArgs) {
  return admin.rpc('bunkai_accept_workspace_invite', {
    p_invite_id: args.inviteId,
    p_user_id: args.userId,
    p_token_hash: args.tokenHash,
  });
}

// BK-512 — Delete a workspace I own (ADR-0015: soft-delete, 30-day grace).
// The SECURITY DEFINER RPC (migration 0084) validates the caller is the
// active owner, stamps `deleted_at`, revokes the workspace's PATs and
// pending invites in the same transaction, writes the `workspace_deletions`
// audit tombstone, and returns the confirm-time recipient list for the
// app-layer email receipt (ADR-0015 point 9).
export interface RequestWorkspaceDeletionArgs {
  workspaceId: string
}

export async function requestWorkspaceDeletion(supabase: Client, args: RequestWorkspaceDeletionArgs) {
  return supabase.rpc('bunkai_request_workspace_deletion', {
    p_workspace_id: args.workspaceId,
  });
}

// BK-512 — restore during the grace period (ADR-0015 point 10): `deleted_at
// = null`, no data movement. Reachable even though the workspace is
// invisible via RLS while deleted — the RPC is SECURITY DEFINER.
export interface RestoreWorkspaceDeletionArgs {
  workspaceId: string
}

export async function restoreWorkspaceDeletion(supabase: Client, args: RestoreWorkspaceDeletionArgs) {
  return supabase.rpc('bunkai_restore_workspace_deletion', {
    p_workspace_id: args.workspaceId,
  });
}

// BK-21 unified the web editor's save onto bunkai_update_atc (the canonical
// edit RPC), so the legacy bunkai_save_atc wrapper (SECURITY INVOKER, no event
// emission) is no longer called from app code. The DB function is retained
// (migration 0007, append-only) but has no TS wrapper.

// BK-18 — ATC create/edit via the SECURITY DEFINER RPCs. These take the
// resolved actor user id explicitly (PAT callers have no auth.uid()) and the
// RPC gates workspace membership against it. They return the composed ATC json
// (header + ordered steps/assertions + acceptance_criterion_ids).

export interface AtcStepInput {
  position?: number
  content: string
  input_data?: string | null
  expected?: string | null
}

export interface AtcAssertionInput {
  content: string
}

export interface CreateAtcArgs {
  actorUserId: string
  moduleId: string
  userStoryId: string
  title: string
  layer: string
  tags: string[]
  steps: AtcStepInput[]
  assertions: AtcAssertionInput[]
  acIds: string[]
  // BK-399 — optional classification. Omitting either is identical to passing
  // null: the RPC parameter defaults to null and the column is written NULL
  // ("not specified"). Full-replace, exactly like `tags`.
  technique?: string | null
  priority?: string | null
}

export async function createAtc(supabase: Client, args: CreateAtcArgs) {
  return supabase.rpc('bunkai_create_atc', {
    p_actor_user_id: args.actorUserId,
    p_module_id: args.moduleId,
    p_user_story_id: args.userStoryId,
    p_title: args.title,
    p_layer: args.layer,
    p_tags: args.tags,
    p_steps: args.steps as unknown as Json,
    p_assertions: args.assertions as unknown as Json,
    p_ac_ids: args.acIds,
    // BK-399 — `text default null` on the widened 11-arg signature (migration
    // 0087), so an omitted key and an explicit null are equivalent: the column
    // is written NULL ("not specified"). Same `?? undefined` shape as every
    // other optional-param call site in this file.
    p_technique: args.technique ?? undefined,
    p_priority: args.priority ?? undefined,
  });
}

export interface UpdateAtcArgs {
  actorUserId: string
  atcId: string
  ifMatch: number | null
  title: string
  layer: string
  tags: string[]
  steps: AtcStepInput[]
  assertions: AtcAssertionInput[]
  acIds: string[]
  // BK-399 — see CreateAtcArgs. Omission clears, matching the PATCH route's
  // documented PUT-style full replace.
  technique?: string | null
  priority?: string | null
}

export async function updateAtc(supabase: Client, args: UpdateAtcArgs) {
  return supabase.rpc('bunkai_update_atc', {
    p_actor_user_id: args.actorUserId,
    p_atc_id: args.atcId,
    // The RPC param is `int` (typed non-null) but accepts NULL to skip the
    // If-Match version guard. supabase-js serializes null → SQL NULL.
    p_if_match: args.ifMatch as number,
    p_title: args.title,
    p_layer: args.layer,
    p_tags: args.tags,
    p_steps: args.steps as unknown as Json,
    p_assertions: args.assertions as unknown as Json,
    p_ac_ids: args.acIds,
    // BK-399 — see createAtc above; identical `text default null` contract.
    p_technique: args.technique ?? undefined,
    p_priority: args.priority ?? undefined,
  });
}

export async function getAtc(supabase: Client, args: { actorUserId: string, atcId: string }) {
  return supabase.rpc('bunkai_get_atc', {
    p_actor_user_id: args.actorUserId,
    p_atc_id: args.atcId,
  });
}

// BK-571 — archive / restore one ATC. Idempotent: a repeat is a success with
// `changed: false`, no write and no event. Execute is granted to service_role
// only (migration 0116), so these run through the API routes' admin client. A
// restore under an archived parent keeps `archived_at` set to the parent's
// timestamp and reports `held_by_parent`.
export async function archiveAtc(supabase: Client, args: { actorUserId: string, atcId: string }) {
  return supabase.rpc('bunkai_archive_atc', {
    p_actor_user_id: args.actorUserId,
    p_atc_id: args.atcId,
  });
}

export async function restoreAtc(supabase: Client, args: { actorUserId: string, atcId: string }) {
  return supabase.rpc('bunkai_restore_atc', {
    p_actor_user_id: args.actorUserId,
    p_atc_id: args.atcId,
  });
}

// BK-507, BK-2448 — bulk-edit one field on up to 200
// ATCs of one Project (ADR-0027). ONE field per call. Partial success is normal:
// the result lists one outcome per ATC (changed | unchanged | refused + reason),
// and a request-level failure (bad shape, bad destination, no write access)
// raises with nothing written. `dryRun` runs the same evaluation without a lock,
// a write or an event, so the confirmation can pre-report refusals. Execute is
// granted to service_role only (migrations 0124, 0156), so this runs through the API
// route's admin client with the actor named explicitly.
export interface BulkEditAtcsArgs {
  actorUserId: string
  projectId: string
  items: Array<{ id: string, version: number | null }>
  field: 'tags' | 'module' | 'layer' | 'technique' | 'priority'
  change: Record<string, unknown>
  dryRun?: boolean
}

export async function bulkEditAtcs(supabase: Client, args: BulkEditAtcsArgs) {
  return supabase.rpc('bunkai_bulk_edit_atcs', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_items: args.items as unknown as Json,
    p_field: args.field,
    p_change: args.change as unknown as Json,
    p_dry_run: args.dryRun ?? false,
  });
}

// BK-2098 — bulk-edit status or severity on up to 200 Bugs of one Project
// (migration 0146, ADR-0029). Execute is granted to service_role only, so this
// runs through the API route's admin client with the actor named explicitly.
export interface BulkEditBugsArgs {
  actorUserId: string
  projectId: string
  items: Array<{ id: string, version: number | null }>
  field: 'status' | 'severity'
  change: Record<string, unknown>
  dryRun?: boolean
}

export async function bulkEditBugs(supabase: Client, args: BulkEditBugsArgs) {
  return supabase.rpc('bunkai_bulk_edit_bugs', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_items: args.items as unknown as Json,
    p_field: args.field,
    p_change: args.change as unknown as Json,
    p_dry_run: args.dryRun ?? false,
  });
}

// BK-23 — deep-copy an ATC (header + ordered steps/assertions + AC bindings)
// into a new ATC with a fresh slug and version = 1. `title` is optional; when
// omitted the RPC defaults the copy's title to `<source> (copy)`. Same
// explicit-actor contract as the other ATC wrappers; returns the composed json
// of the NEW ATC.
export async function duplicateAtc(
  supabase: Client,
  args: { actorUserId: string, sourceAtcId: string, title?: string },
) {
  return supabase.rpc('bunkai_duplicate_atc', {
    p_actor_user_id: args.actorUserId,
    p_source_atc_id: args.sourceAtcId,
    p_title: args.title ?? undefined,
  });
}

// BK-20 — project-scoped ATC full-text search. The SECURITY DEFINER RPC takes
// the resolved actor explicitly (PAT callers have no auth.uid()) and restricts
// the result set to the actor's active workspace memberships — any caller scope
// is ignored — AND to the single project the caller names (projectId, required).
// A project the actor can't reach yields zero rows. Returns a jsonb array of
// lightweight rows (id/slug/title/layer/status/module_path), ranked relevance ×
// recency, capped by p_limit.
export interface SearchAtcsArgs {
  actorUserId: string
  query: string
  projectId: string
  moduleId?: string | null
  layer?: string | null
  limit?: number
  // BK-399 — optional classification narrows. Absent means "no narrow"; there
  // is no null-sentinel (searching for "unspecified" is client-side only).
  technique?: string | null
  priority?: string | null
}

export async function searchAtcs(supabase: Client, args: SearchAtcsArgs) {
  return supabase.rpc('bunkai_search_atcs', {
    p_actor_user_id: args.actorUserId,
    p_query: args.query,
    p_project_id: args.projectId,
    p_module_id: args.moduleId ?? undefined,
    p_layer: args.layer ?? undefined,
    p_limit: args.limit ?? undefined,
    // BK-399 — optional narrows on the widened 8-arg signature (migration
    // 0087). Absent means "no narrow", same as p_module_id / p_layer above.
    p_technique: args.technique ?? undefined,
    p_priority: args.priority ?? undefined,
  });
}

// BK-22 — read-only "used in N tests" report for one ATC. Same explicit-actor
// contract as the other ATC wrappers (PAT callers have no auth.uid()); the
// SECURITY DEFINER RPC resolves the ATC's workspace, gates the actor's active
// membership of it, then returns the distinct Tests that chain the ATC.
// Returns `{ count, used_in: [{ test_id, title, positions }] }`. A reachable
// ATC with no chaining Tests returns `count: 0` + `used_in: []` (not an error);
// a nonexistent / cross-workspace / archived ATC raises a uniform not_found.
export async function atcUsage(supabase: Client, args: { actorUserId: string, atcId: string }) {
  return supabase.rpc('bunkai_atc_usage', {
    p_actor_user_id: args.actorUserId,
    p_atc_id: args.atcId,
  });
}

// BK-27 — Test create via the SECURITY DEFINER RPC. Same explicit-actor
// contract as the ATC wrappers; returns the composed Test json (header +
// ordered chain steps).

export interface CreateTestArgs {
  actorUserId: string
  workspaceId: string
  title: string
  atcIds: string[]
}

export async function createTest(supabase: Client, args: CreateTestArgs) {
  return supabase.rpc('bunkai_create_test', {
    p_actor_user_id: args.actorUserId,
    p_workspace_id: args.workspaceId,
    p_title: args.title,
    p_atc_ids: args.atcIds,
  });
}

// BK-32 — read-only expanded Test view. Same explicit-actor contract as the
// other wrappers; returns the composed Test json (header + ordered chain of
// expanded ATCs).
export async function getTestExpanded(supabase: Client, args: { actorUserId: string, testId: string }) {
  return supabase.rpc('bunkai_get_test_expanded', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
  });
}

// BK-28 — reorder the ATC chain inside a Test. `stepIds` is the COMPLETE new
// order of existing test_steps.id values (a permutation). `ifMatch` is the
// optimistic-lock version token (null skips the guard). The RPC enforces set
// equality + version under FOR UPDATE, detects no-ops (no bump, no event), and
// returns the composed Test json — same explicit-actor contract as the others.
export interface ReorderTestStepsArgs {
  actorUserId: string
  testId: string
  ifMatch: number | null
  stepIds: string[]
}

export async function reorderTestSteps(supabase: Client, args: ReorderTestStepsArgs) {
  return supabase.rpc('bunkai_reorder_test_steps', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
    // The RPC param is `int` (typed non-null) but accepts NULL to skip the
    // If-Match guard. supabase-js serializes null → SQL NULL (mirrors updateAtc).
    p_if_match: args.ifMatch as number,
    p_step_ids: args.stepIds,
  });
}

// BK-33 — replace the whole tag set on a Test (PUT semantics). The SECURITY
// DEFINER RPC normalizes (trim, reserved-lowercase, dedupe), enforces the write
// gate + shape rules (count ≤ 20, len ≤ 50, comma-free), and guards the
// optimistic lock under FOR UPDATE — a no-op (set unchanged) skips the version
// bump / event. `ifMatch` null skips the guard. Returns the composed Test json
// (now carrying `tags`). Same explicit-actor contract as the other wrappers.
export interface SetTestTagsArgs {
  actorUserId: string
  testId: string
  ifMatch: number | null
  tags: string[]
}

export async function setTestTags(supabase: Client, args: SetTestTagsArgs) {
  return supabase.rpc('bunkai_set_test_tags', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
    // The RPC param is `int` (typed non-null) but accepts NULL to skip the
    // If-Match guard. supabase-js serializes null → SQL NULL (mirrors updateAtc).
    p_if_match: args.ifMatch as number,
    p_tags: args.tags,
  });
}

export interface BulkEditTestTagsArgs {
  actorUserId: string
  workspaceId: string
  testIds: string[]
  mode: 'add' | 'remove'
  tags: string[]
  dryRun?: boolean
}

export async function bulkEditTestTags(supabase: Client, args: BulkEditTestTagsArgs) {
  return supabase.rpc('bunkai_bulk_edit_test_tags', {
    p_actor_user_id: args.actorUserId,
    p_workspace_id: args.workspaceId,
    p_test_ids: args.testIds,
    p_mode: args.mode,
    p_tags: args.tags,
    p_dry_run: args.dryRun ?? false,
  });
}

// BK-596 — rename / archive / restore one Test. Idempotent: an identical name,
// a repeated archive and a restore of a live Test are successes with
// `changed: false`, no write and no event. An archived Test refuses a rename
// with 45127. Execute is granted to service_role only (migration 0134), so these
// run through the API routes' admin client. `ifMatch` null skips the version guard.
export async function renameTest(supabase: Client, args: { actorUserId: string, testId: string, title: string, ifMatch: number | null }) {
  return supabase.rpc('bunkai_rename_test', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
    p_title: args.title,
    p_if_match: args.ifMatch as number,
  });
}

export async function archiveTest(supabase: Client, args: { actorUserId: string, testId: string }) {
  return supabase.rpc('bunkai_archive_test', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
  });
}

export async function restoreTest(supabase: Client, args: { actorUserId: string, testId: string }) {
  return supabase.rpc('bunkai_restore_test', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
  });
}

// BK-227 — execute is granted to service_role only (0135): call it with the admin client.
export async function setTestAutomationStatus(supabase: Client, args: { actorUserId: string, testId: string, status: string }) {
  return supabase.rpc('bunkai_set_test_automation_status', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
    p_status: args.status,
  });
}

export async function getTestAutomationStatus(supabase: Client, args: { actorUserId: string, testId: string }) {
  return supabase.rpc('bunkai_get_test_automation_status', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
  });
}

// BK-33 — workspace-scoped filter of Tests carrying a single tag. The SECURITY
// DEFINER RPC restricts results to the actor's active memberships (any role) —
// caller scope is ignored — and matches via a GIN `@>` containment. The lookup
// tag is normalized the SAME way stored tags are, so `Smoke` matches `smoke`.
// An unused tag returns `[]`, never a 404, never a cross-workspace leak.
// Returns a jsonb array of lightweight rows (id/title/tags/step_count).
export interface FilterTestsByTagArgs {
  actorUserId: string
  tag: string
  limit?: number
  after?: { createdAt: string, id: string } | null
}

// BK-742 — one bounded page. Returns jsonb `{ items, next_after }`;
// `next_after` is the keyset position of the last item, null on the last page.
export async function filterTestsByTag(supabase: Client, args: FilterTestsByTagArgs) {
  return supabase.rpc('bunkai_filter_tests_by_tag', {
    p_actor_user_id: args.actorUserId,
    p_tag: args.tag,
    p_limit: args.limit,
    p_after_created: args.after?.createdAt,
    p_after_id: args.after?.id,
  });
}

// BK-34 — start a manual Run of a Test via the SECURITY DEFINER RPC. Same
// explicit-actor contract as the other wrappers; the RPC gates write-membership,
// validates the executor mode + environment + executable-steps, enforces the
// 24h same-token idempotency window, snapshots the Test's chain into
// run_atcs/run_steps, emits the run.started audit, and returns the composed Run
// json. The composed json carries a `replayed` boolean: `true` when the call hit
// an existing Run within the 24h window (HTTP 200), `false` when freshly created
// (HTTP 201).
export interface CreateRunArgs {
  actorUserId: string
  testId: string
  environmentId: string
  executorMode: string
  startToken: string
  // BK-223 — the access token that started the run (bearer callers only). The RPC
  // binds it to the actor and snapshots its name into runs.executor_name.
  tokenId?: string | null
  ci?: CiContext
}

function ciContextArgs(ci: CiContext | undefined) {
  return {
    p_ci_commit: ci?.commit ?? undefined,
    p_ci_branch: ci?.branch ?? undefined,
    p_ci_pipeline_name: ci?.pipeline_name ?? undefined,
    p_ci_pipeline_url: ci?.pipeline_url ?? undefined,
  };
}

export async function createRun(supabase: Client, args: CreateRunArgs) {
  return supabase.rpc('bunkai_create_run', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
    p_environment_id: args.environmentId,
    p_executor_mode: args.executorMode,
    p_start_token: args.startToken,
    p_token_id: args.tokenId ?? undefined,
    ...ciContextArgs(args.ci),
  });
}

// BK-222 — submit a finished automated Run in one call (0121_automated_run_submission.sql).
// Unlike `createRun`, pass the CALLER's impersonating client (`principal.db`), NOT
// `createAdminClient()`: the SECURITY DEFINER RPC binds `auth.uid()` to
// `p_actor_user_id` (ADR-0012), and the grant is `authenticated`/`service_role`.
// The RPC also binds `p_token_id` to the actor (the token's owner, active,
// run:execute, workspace-bound) and answers 404 for a missing or foreign Test.
// Returns the composed Run json plus `replayed` (true = the per-workspace 24h
// idempotency key hit an existing Run -> HTTP 200; false = created -> 201).
export interface SubmitAutomatedRunArgs {
  actorUserId: string
  tokenId: string | null
  testId: string
  environmentName: string
  verdict: string
  durationSeconds: number
  steps: { position: number, result: string }[]
  evidenceUrls: string[]
  idempotencyKey?: string
  ci?: CiContext
  upload?: {
    stepNotes: Record<string, string>
    report: { file_name: string, entry_count: number, unmapped: { index: number, name: string, classname: string, result: string }[] }
  }
}

export async function submitAutomatedRun(supabase: Client, args: SubmitAutomatedRunArgs) {
  return supabase.rpc('bunkai_submit_automated_run', {
    p_actor_user_id: args.actorUserId,
    p_token_id: args.tokenId as string,
    p_test_id: args.testId,
    p_environment_name: args.environmentName,
    p_verdict: args.verdict,
    p_duration_seconds: args.durationSeconds,
    p_steps: args.steps,
    p_evidence_urls: args.evidenceUrls,
    p_idempotency_key: args.idempotencyKey,
    ...ciContextArgs(args.ci),
    ...(args.upload
      ? { p_source: 'upload', p_step_notes: args.upload.stepNotes, p_report: args.upload.report }
      : {}),
  });
}

// BK-34 — read-only expanded Run view (header + ordered run_atcs + run_steps).
// Same explicit-actor contract; the SECURITY DEFINER RPC resolves the Run's
// workspace and gates the actor's active membership (any role). Powers the
// runner checklist + progress.
export async function getRunExpanded(supabase: Client, args: { actorUserId: string, runId: string }) {
  return supabase.rpc('bunkai_get_run_expanded', {
    p_actor_user_id: args.actorUserId,
    p_run_id: args.runId,
  });
}

// BK-442 — compare a Run against the previous Run of the same Test and
// Environment (0092_run_compare.sql). Unlike its sibling Run reads this RPC is
// SECURITY INVOKER and takes NO identity parameter: row-level security on the
// caller's own client is the only authorization. Pass the CALLER's RLS-scoped
// client (the cookie client in a page, `db` from `getAuth(ctx)` in a route),
// NEVER `createAdminClient()` — the function refuses a caller with no
// `auth.uid()` (service role bypasses RLS) with the same P0002 a missing Run
// raises. Returns `{ state, ... }`; see `RunComparison` in lib/runs/compare-view.ts.
export async function compareRun(supabase: Client, args: { runId: string }) {
  return supabase.rpc('bunkai_compare_run', { p_run_id: args.runId });
}

// BK-204 — Test Plan progress from run outcomes (0094_plan_progress.sql). Both
// functions are SECURITY INVOKER with NO identity parameter: row-level security on
// the caller's own client is the only authorization. Pass the CALLER's RLS-scoped
// client (the cookie client in a page), NEVER `createAdminClient()` — a caller with
// no `auth.uid()` is refused with P0002. `planProgress` raises P0002 for a missing
// or invisible plan; `plansProgress` leaves invisible plans out. Shapes:
// `PlanProgress` / `PlanProgressSummary` in lib/test-plans/progress-view.ts.
export async function planProgress(supabase: Client, args: { planId: string }) {
  return supabase.rpc('bunkai_plan_progress', { p_plan_id: args.planId });
}

export async function plansProgress(supabase: Client, args: { planIds: string[] }) {
  return supabase.rpc('bunkai_plans_progress', { p_plan_ids: args.planIds });
}

// BK-36 — abort an in-progress Run with a reason. Same explicit-actor contract;
// the SECURITY DEFINER RPC gates member+ write access, requires status 'running'
// (else run_not_abortable), trims + bounds the reason (3..500), closes the Run as
// 'aborted' (finished_at set, version bumped) and marks every not-yet-executed
// step 'skipped' while preserving recorded results. Returns the composed Run json.
//
// `via` (BK-211/12198) — the terminal call's session kind ('cookie' | 'bearer'),
// forwarded from `principal.via` — is a channel descriptor for the run-event
// notification trigger (0066_run_event_notifications.sql), never an identity or
// scope parameter. Optional: an omitted `via` lands on the RPC's own `p_via
// default null`, which the trigger reads as non-interactive and therefore
// notifies (the safe default — a missed terminal notification is silent).
export async function abortRun(
  supabase: Client,
  args: { actorUserId: string, runId: string, reason: string, via?: 'cookie' | 'bearer' },
) {
  return supabase.rpc('bunkai_abort_run', {
    p_actor_user_id: args.actorUserId,
    p_run_id: args.runId,
    p_reason: args.reason,
    // Deliberately `?? null`, NOT `?? undefined` — see this file's own
    // `lib/supabase/rpc.test.ts` ("defaults p_via to null (not undefined)
    // when via is omitted"): landing on an explicit `null` resolves the
    // RPC's `p_via text default null` directly rather than depending on
    // PostgREST's undefined-key handling. The regenerated Database types
    // (BK-398 types regen, migration 0071) type `p_via` as merely optional
    // with no `null` in the union — Supabase's codegen represents a SQL
    // `default null` param that way regardless of whether the underlying
    // column type is genuinely nullable, which it is here (`text`, no NOT
    // NULL). The cast documents that codegen imprecision rather than
    // silently reversing the deliberate `null` behavior the test locks in.
    p_via: (args.via ?? null) as string | undefined,
  });
}

// BK-39 — finish an in-progress Run with a final verdict. Same explicit-actor
// contract; the SECURITY DEFINER RPC gates member+ write access, requires status
// 'running' (else run_not_finishable), validates the verdict (passed | failed,
// else finish_verdict_invalid), refuses 'passed' while a step is failed or blocked
// (finish_verdict_contradicts_results, BK-2793), closes the Run with that verdict (finished_at set,
// version bumped) and marks every not-yet-executed step 'skipped' while preserving
// recorded results. Human / agent / ci callers pass the same gate. Returns the
// composed Run json.
//
// `via` — see abortRun's comment above; identical contract.
export async function finishRun(
  supabase: Client,
  args: { actorUserId: string, runId: string, verdict: 'passed' | 'failed', via?: 'cookie' | 'bearer' },
) {
  return supabase.rpc('bunkai_finish_run', {
    p_actor_user_id: args.actorUserId,
    p_run_id: args.runId,
    p_verdict: args.verdict,
    // Deliberately `?? null`, NOT `?? undefined` — see abortRun's comment above.
    p_via: (args.via ?? null) as string | undefined,
  });
}

// BK-35 — mark one run_steps row pass/failed/blocked via the SECURITY DEFINER
// RPC. Same explicit-actor contract; the RPC gates member+ write access,
// requires status 'running' (else run_step_marking_closed), backstops the
// status value (passed | failed | blocked only — 'pending' is never accepted,
// so a re-mark-to-pending attempt lands on the same step_status_invalid), and
// normalizes an empty/whitespace-only note/evidence_url to NULL server-side
// (Q8). UPDATEs the run_steps row in place — no history table, last-write-wins
// (AC6) — then recomputes the parent run_atcs verdict from the full current
// sibling set (AC2). Returns the composed Run json.
export async function markRunStep(
  supabase: Client,
  args: {
    actorUserId: string
    runId: string
    stepId: string
    status: 'passed' | 'failed' | 'blocked'
    note?: string | null
    evidenceUrl?: string | null
    // BK-223 — the session kind. 'bearer' makes a re-report of an already
    // reported step idempotent (identical) or a 45239 conflict (different);
    // a cookie session keeps last-write-wins.
    via?: string | null
  },
) {
  return supabase.rpc('bunkai_mark_run_step', {
    p_actor_user_id: args.actorUserId,
    p_run_id: args.runId,
    p_run_step_id: args.stepId,
    p_status: args.status,
    // The RPC params are typed `text` (non-null) but accept NULL — the
    // function normalizes empty/whitespace to NULL server-side either way
    // (Q8). supabase-js serializes null -> SQL NULL (mirrors updateAtc's
    // p_if_match cast).
    p_note: (args.note ?? null) as string,
    p_evidence_url: (args.evidenceUrl ?? null) as string,
    p_via: args.via ?? undefined,
  });
}

// BK-37 — read a Test's past Runs (history), newest first. Same explicit-actor
// contract; the SECURITY DEFINER RPC resolves the Test's workspace and gates the
// actor's active membership (any role — a viewer reads), then returns ONLY
// terminal Runs (passed | failed | aborted): an in-progress Run is never history
// and is never counted. `outcome` narrows to one terminal status; pagination is
// keyset on (started_at desc, id desc) via the cursor pair, so a Run landing
// mid-scroll can neither skip nor duplicate a row. Returns
// `{ items, totals, next_cursor }` — `totals` counts ALL terminal Runs of the
// Test (all-time, independent of both the filter and paging) and `next_cursor`
// is `{ started_at, id }` of the last returned row, or null when no further page
// exists. The route owns the opaque base64 encoding of that cursor.
export interface ListTestRunsArgs {
  actorUserId: string
  testId: string
  outcome?: string | null
  limit?: number
  cursorStartedAt?: string | null
  cursorId?: string | null
}

export async function listTestRuns(supabase: Client, args: ListTestRunsArgs) {
  return supabase.rpc('bunkai_list_test_runs', {
    p_actor_user_id: args.actorUserId,
    p_test_id: args.testId,
    p_outcome: args.outcome ?? undefined,
    p_limit: args.limit ?? undefined,
    p_cursor_started_at: args.cursorStartedAt ?? undefined,
    p_cursor_id: args.cursorId ?? undefined,
  });
}

// BK-38 — read a Project's Run report: every Run of the Project, filtered by
// date range / module / status / executor (AND-composed), with pass/fail
// totals recomputed from the SAME filtered set (Business Rule #3 — a
// deliberate divergence from listTestRuns's all-time totals). Same
// explicit-actor contract as the other wrappers; the SECURITY DEFINER RPC
// resolves the Project's workspace and gates the actor's active membership
// (any role — a viewer reads). Unlike listTestRuns, rows are NOT restricted to
// terminal statuses — a currently-`running` Run is a legitimate row, it just
// cannot be the target of the `status` filter. Pagination is keyset on
// (started_at desc, id desc) via the cursor pair, reusing BK-37's mechanism.
// Returns `{ items, totals, next_cursor }` — the route owns the opaque base64
// encoding of the cursor.
export interface ReportProjectRunsArgs {
  actorUserId: string
  projectId: string
  dateFrom?: string | null
  dateTo?: string | null
  moduleId?: string | null
  status?: string[] | null
  executorMode?: string[] | null
  limit?: number
  cursorStartedAt?: string | null
  cursorId?: string | null
  branch?: string | null
}

export async function reportProjectRuns(supabase: Client, args: ReportProjectRunsArgs) {
  return supabase.rpc('bunkai_report_project_runs', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_date_from: args.dateFrom ?? undefined,
    p_date_to: args.dateTo ?? undefined,
    p_module_id: args.moduleId ?? undefined,
    p_status: args.status ?? undefined,
    p_executor_mode: args.executorMode ?? undefined,
    p_limit: args.limit ?? undefined,
    p_cursor_started_at: args.cursorStartedAt ?? undefined,
    p_cursor_id: args.cursorId ?? undefined,
    p_branch: args.branch ?? undefined,
  });
}

export interface ExportProjectRunsArgs {
  projectId: string
  dateFrom?: string | null
  dateTo?: string | null
  moduleId?: string | null
  status?: string[] | null
  executorMode?: string[] | null
  branch?: string | null
  maxRows: number
}

export async function exportProjectRuns(supabase: Client, args: ExportProjectRunsArgs) {
  return supabase.rpc('bunkai_export_project_runs', {
    p_project_id: args.projectId,
    p_date_from: args.dateFrom ?? undefined,
    p_date_to: args.dateTo ?? undefined,
    p_module_id: args.moduleId ?? undefined,
    p_status: args.status ?? undefined,
    p_executor_mode: args.executorMode ?? undefined,
    p_branch: args.branch ?? undefined,
    p_max_rows: args.maxRows,
  });
}

export async function listProjectBranches(supabase: Client, projectId: string) {
  return supabase.rpc('bunkai_list_project_branches', { p_project_id: projectId });
}

// BK-513 — one page of a workspace's Runs, newest first, with each Run's
// passed / failed / blocked step counts. SECURITY INVOKER with NO actor
// parameter (0127, ADR-0012's preferred form): the caller's own RLS scopes
// every row, so pass the caller's client, never the admin client.
// `workspaceId` pins the page to the active workspace. Returns
// `{ items, next_cursor }` — the route owns the opaque cursor encoding.
export interface ListWorkspaceRunsArgs {
  workspaceId: string
  projectId?: string | null
  status?: string[] | null
  environmentName?: string | null
  mode?: string | null
  limit?: number
  cursorStartedAt?: string | null
  cursorId?: string | null
}

export async function listWorkspaceRunsRpc(supabase: Client, args: ListWorkspaceRunsArgs) {
  return supabase.rpc('bunkai_list_workspace_runs', {
    p_workspace_id: args.workspaceId,
    p_project_id: args.projectId ?? undefined,
    p_status: args.status ?? undefined,
    p_environment_name: args.environmentName ?? undefined,
    p_mode: args.mode ?? undefined,
    p_limit: args.limit ?? undefined,
    p_cursor_started_at: args.cursorStartedAt ?? undefined,
    p_cursor_id: args.cursorId ?? undefined,
  });
}

// BK-555 — one page of a workspace's defects across every Project, most severe
// first, with severity and status counts over the whole filtered set.
// SECURITY INVOKER with NO actor parameter (0132, ADR-0012's preferred form):
// the caller's own RLS scopes every row, so pass the caller's client, never the
// admin client. `workspaceId` pins the page to the active workspace. Returns
// `{ data, aggregates, next_cursor }`; the caller owns the opaque cursor.
export interface ListWorkspaceBugsArgs {
  workspaceId: string
  archivedOnly?: boolean
  projectId?: string | null
  statuses?: string[] | null
  severities?: string[] | null
  limit?: number
  cursorSeverity?: string | null
  cursorCreatedAt?: string | null
  cursorId?: string | null
}

export async function listWorkspaceBugsRpc(supabase: Client, args: ListWorkspaceBugsArgs) {
  return supabase.rpc('bunkai_list_workspace_bugs', {
    p_workspace_id: args.workspaceId,
    p_project_id: args.projectId ?? undefined,
    p_statuses: args.statuses ?? undefined,
    p_severities: args.severities ?? undefined,
    p_limit: args.limit ?? undefined,
    p_cursor_severity: args.cursorSeverity ?? undefined,
    p_cursor_created_at: args.cursorCreatedAt ?? undefined,
    p_cursor_id: args.cursorId ?? undefined,
    p_archived_only: args.archivedOnly || undefined,
  });
}

export interface AtcLatestResultsArgs {
  actorUserId: string
  projectId: string
  atcIds?: string[] | null
}

export async function atcLatestResults(supabase: Client, args: AtcLatestResultsArgs) {
  return supabase.rpc('bunkai_atc_latest_results', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_atc_ids: args.atcIds ?? undefined,
  });
}

// BK-46 — whole-project coverage rollup (untested ACs / not-run filter /
// fully-covered modules). Same explicit-actor contract; the SECURITY DEFINER
// RPC resolves the Project's workspace and gates the actor's active
// membership (any role — a viewer reads, same as reportProjectRuns). No
// pagination, no filter params — the RPC returns the whole payload and the UI
// filters client-side. Returns `{ kpis, modules, no_coverage }`.
export interface ReportProjectCoverageArgs {
  actorUserId: string
  projectId: string
}

export async function reportProjectCoverage(supabase: Client, args: ReportProjectCoverageArgs) {
  return supabase.rpc('bunkai_report_project_coverage', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
  });
}

// BK-1169 — the workspace-wide coverage kpis in ONE call (0109): the same
// per-AC states as reportProjectCoverage, summed over every project of the
// workspace inside Postgres. Same explicit-actor contract; a missing, foreign,
// deleted or non-member workspace raises the non-disclosing P0002. Returns
// `{ kpis, project_count }`.
export interface ReportWorkspaceCoverageArgs {
  actorUserId: string
  workspaceId: string
}

export async function reportWorkspaceCoverage(supabase: Client, args: ReportWorkspaceCoverageArgs) {
  return supabase.rpc('bunkai_report_workspace_coverage', {
    p_actor_user_id: args.actorUserId,
    p_workspace_id: args.workspaceId,
  });
}

// BK-47 — read a Project's per-user-story recovery-cycle report (first
// failing terminal run -> first subsequent all-passing terminal run). Same
// explicit-actor contract as reportProjectRuns/reportProjectCoverage; the
// SECURITY DEFINER RPC resolves the Project's workspace and gates the
// actor's active membership (any role — a viewer reads). No pagination, no
// filters — a whole-project, unpaged read (0049_recovery_cycle_report.sql).
// Returns `{ items }` raw (no median/duration) — lib/metrics/recovery-cycle.ts
// derives everything else (Decision 3).
export interface ReportProjectRecoveryCyclesArgs {
  actorUserId: string
  projectId: string
}

export async function reportProjectRecoveryCycles(supabase: Client, args: ReportProjectRecoveryCyclesArgs) {
  return supabase.rpc('bunkai_report_project_recovery_cycles', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
  });
}

// BK-42 — read a Project's per-module defect heatmap (count over the chosen
// window + week-over-week trend). Same explicit-actor contract as
// reportProjectRuns/reportProjectCoverage/reportProjectRecoveryCycles; the
// SECURITY DEFINER RPC resolves the Project's workspace and gates the
// actor's active membership (any role — a viewer reads). No pagination — a
// whole-project, unpaged read (0052_defect_heatmap_report.sql). Returns
// `{ window, generated_at, items }` raw (no heat bucket / trend derivation)
// — lib/metrics/defect-heatmap.ts derives everything else.
export interface ReportProjectDefectHeatmapArgs {
  actorUserId: string
  projectId: string
  window: '7d' | '30d' | '90d'
}

export async function reportProjectDefectHeatmap(supabase: Client, args: ReportProjectDefectHeatmapArgs) {
  return supabase.rpc('bunkai_report_project_defect_heatmap', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_window: args.window,
  });
}

// BK-148 — manage a Project's environments via the SECURITY DEFINER RPCs. Same
// explicit-actor contract as the other wrappers (PAT/cookie callers resolve to a
// user id the route passes in); each RPC gates member+ write access on the
// project's workspace via bunkai_assert_actor_can_write_project, trims + length-
// guards the name (1..50), and relies on the unique (project_id, lower(name))
// index for case-insensitive uniqueness. The delete RPC pre-counts referencing
// runs and BLOCKS removal (45211, count in message) when any run references the
// env. Each returns the composed environment json (or { deleted: true } for the
// delete).

export async function createEnvironment(
  supabase: Client,
  args: { actorUserId: string, projectId: string, name: string },
) {
  return supabase.rpc('bunkai_create_environment', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_name: args.name,
  });
}

export async function renameEnvironment(
  supabase: Client,
  args: { actorUserId: string, environmentId: string, name: string },
) {
  return supabase.rpc('bunkai_rename_environment', {
    p_actor_user_id: args.actorUserId,
    p_environment_id: args.environmentId,
    p_name: args.name,
  });
}

export async function deleteEnvironment(
  supabase: Client,
  args: { actorUserId: string, environmentId: string },
) {
  return supabase.rpc('bunkai_delete_environment', {
    p_actor_user_id: args.actorUserId,
    p_environment_id: args.environmentId,
  });
}

export interface SetProjectRepositoryUrlArgs {
  actorUserId: string
  projectId: string
  repositoryUrl: string | null
}

export async function setProjectRepositoryUrl(supabase: Client, args: SetProjectRepositoryUrlArgs) {
  return supabase.rpc('bunkai_set_project_repository_url', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_repository_url: args.repositoryUrl as string,
  });
}

// BK-371 — save a Project's Jira defect-sync settings (migration 0091). The
// SECURITY INVOKER RPC is granted to `service_role` ONLY (ADR-0012), so the
// `supabase` argument MUST be the admin client; it takes the gateway's
// `principal.userId` as the explicit actor, binds and authorizes it (owner or
// admin), validates, upserts, re-queues the Project's stranded Bugs and writes
// the audit row in one transaction. `confirmQueueCount` is the N the user saw
// in the confirmation dialog (null when no dialog was shown).
export interface UpsertProjectTrackerSettingsArgs {
  actorUserId: string
  projectId: string
  destinationProjectKey: string
  issueTypeName: string
  enabled: boolean
  confirmQueueCount?: number | null
}

export async function upsertProjectTrackerSettings(
  supabase: Client,
  args: UpsertProjectTrackerSettingsArgs,
) {
  return supabase.rpc('bunkai_upsert_project_tracker_settings', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_destination_project_key: args.destinationProjectKey,
    p_issue_type_name: args.issueTypeName,
    p_enabled: args.enabled,
    ...(args.confirmQueueCount === null || args.confirmQueueCount === undefined
      ? {}
      : { p_confirm_queue_count: args.confirmQueueCount }),
  });
}

// BK-1170 — a workspace's own Jira connection (site URL, email, API token in
// Supabase Vault). Migration 0119, granted to service_role only, explicit actor
// as in the wrappers above. The token travels one way: into the RPC. Nothing
// returns it, except `getWorkspaceJiraCredentials`, whose only caller is
// lib/jira/credentials.ts.
export interface UpsertWorkspaceJiraConnectionArgs {
  actorUserId: string
  workspaceId: string
  siteUrl: string
  email: string
  apiToken?: string | null
}

export async function upsertWorkspaceJiraConnection(
  supabase: Client,
  args: UpsertWorkspaceJiraConnectionArgs,
) {
  return supabase.rpc('bunkai_upsert_workspace_jira_connection', {
    p_actor_user_id: args.actorUserId,
    p_workspace_id: args.workspaceId,
    p_site_url: args.siteUrl,
    p_email: args.email,
    ...(args.apiToken === null || args.apiToken === undefined ? {} : { p_api_token: args.apiToken }),
  });
}

export async function deleteWorkspaceJiraConnection(
  supabase: Client,
  args: { actorUserId: string, workspaceId: string },
) {
  return supabase.rpc('bunkai_delete_workspace_jira_connection', {
    p_actor_user_id: args.actorUserId,
    p_workspace_id: args.workspaceId,
  });
}

export async function getWorkspaceJiraCredentials(supabase: Client, workspaceId: string) {
  return supabase.rpc('bunkai_get_workspace_jira_credentials', { p_workspace_id: workspaceId });
}

// BK-40 — file a TMS-native bug, either linked to a failed run step or
// standalone. Same explicit-actor contract as the other wrappers; the
// SECURITY DEFINER RPC re-validates member+ write access via
// bunkai_assert_actor_can_write_project, re-validates module ∈ project
// (defense in depth — the run-linked HTTP path already derived both together
// from the run), backstops title/severity/evidence-count, inserts (status
// always 'open'), emits `bug.filed`, and returns the composed bug json (header
// + nested module `{id, name, path}`). `runId`/`runStepId`/`atcId` are
// provenance-only and null for a standalone bug.
export interface CreateBugArgs {
  actorUserId: string
  projectId: string
  moduleId: string
  title: string
  severity: string
  description?: string | null
  stepsToReproduce?: string
  evidenceUrls?: string[]
  runId?: string | null
  runStepId?: string | null
  atcId?: string | null
  // BK-594 — uploads to claim (the actor's own committed, unclaimed uploads)
  // and the position of each one in the combined evidence list.
  evidenceAttachmentIds?: string[]
  evidenceOrder?: number[] | null
}

export async function createBug(supabase: Client, args: CreateBugArgs) {
  return supabase.rpc('bunkai_create_bug', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_module_id: args.moduleId,
    p_title: args.title,
    p_severity: args.severity,
    // The RPC param is typed `text` (non-null) but accepts NULL — normalizes
    // empty/whitespace to NULL server-side either way (mirrors markRunStep's
    // p_note/p_evidence_url cast).
    p_description: (args.description ?? null) as string,
    p_steps_to_reproduce: args.stepsToReproduce ?? '',
    p_evidence_urls: args.evidenceUrls ?? [],
    p_run_id: (args.runId ?? null) as string,
    p_run_step_id: (args.runStepId ?? null) as string,
    p_atc_id: (args.atcId ?? null) as string,
    p_evidence_attachment_ids: args.evidenceAttachmentIds ?? [],
    // Null lets the RPC place the uploads after the links.
    p_evidence_order: (args.evidenceOrder ?? null) as number[],
  });
}

// BK-594 — defect evidence uploads (0131). init, commit and discard are
// SECURITY DEFINER with NO identity parameter (ADR-0012): they MUST run
// through the caller's own RLS-scoped client, never `createAdminClient()`.
export interface InitBugEvidenceArgs {
  projectId: string
  draftId: string
  filename: string
  contentType: string
  byteSize: number
}

// Returns `{ attachment, storage_path }`; the route signs the upload URL for
// `storage_path` and never echoes the path to the client.
export async function initBugEvidence(supabase: Client, args: InitBugEvidenceArgs) {
  return supabase.rpc('bunkai_init_bug_evidence', {
    p_project_id: args.projectId,
    p_draft_id: args.draftId,
    p_filename: args.filename,
    p_content_type: args.contentType,
    p_byte_size: args.byteSize,
  });
}

// `byteSize` is the size the route read from Storage metadata. Idempotent.
export async function commitBugEvidence(supabase: Client, args: { attachmentId: string, byteSize: number }) {
  return supabase.rpc('bunkai_commit_bug_evidence', {
    p_attachment_id: args.attachmentId,
    p_byte_size: args.byteSize,
  });
}

// Uploader only, never a claimed row. Returns `{ id, storage_path, status }`.
export async function discardBugEvidence(supabase: Client, args: { attachmentId: string }) {
  return supabase.rpc('bunkai_discard_bug_evidence', { p_attachment_id: args.attachmentId });
}

// Sweep helper, service role only.
export async function expireBugEvidence(supabase: Client, args: { limit?: number } = {}) {
  return supabase.rpc('bunkai_expire_bug_evidence', { p_limit: args.limit ?? 500 });
}

// BK-337 — read ONE bug's full composed record (`GET /api/v1/bugs/{id}`).
// `bunkai_bug_json` (0046_bugs.sql, widened by 0070_bug_detail_composer.sql)
// is `language sql stable`, no `security definer` — it runs as the caller
// (INVOKER), so this MUST be called through the caller's own RLS-scoped
// client (never `createAdminClient()`). Returns `null` (not an error) both
// when the bug does not exist and when RLS hides it from this caller —
// `throwBugNotFound()` is the route's job on either `null` result.
export async function getBugJson(supabase: Client, bugId: string) {
  return supabase.rpc('bunkai_bug_json', { p_bug_id: bugId });
}

// BK-40 — read a Project's bugs, newest first (bare list — BK-41 adds filters
// and real pagination). Same explicit-actor contract as the other wrappers;
// the SECURITY DEFINER RPC resolves the Project's workspace and gates the
// actor's active membership (any role — a viewer reads). Returns `{ items }`,
// each item carrying a nested module `{id, name, path}` object.
export async function listProjectBugs(supabase: Client, args: { actorUserId: string, projectId: string, includeArchived?: boolean }) {
  return supabase.rpc('bunkai_list_project_bugs', {
    p_actor_user_id: args.actorUserId,
    p_project_id: args.projectId,
    p_include_archived: args.includeArchived || undefined,
  });
}

// BK-41 — filtered, paginated, aggregate-bearing read of a Project's bugs
// (migration 0051_bugs_list.sql). UNLIKE `createBug`/`listProjectBugs`,
// `bunkai_list_bugs` is SECURITY INVOKER and takes NO explicit actor param —
// same shape as `listActivity` below. It runs its SELECT under the CALLING
// role, so RLS's `bugs_select_workspace_member` (0046_bugs.sql) evaluates
// against the caller's own auth.uid(). The `supabase` argument passed here
// MUST be the caller's own RLS-scoped client (`getAuth(ctx).db`) — NEVER
// `createAdminClient()`. An admin client has no authenticated auth.uid(),
// which would make that RLS check moot and reopen the exact cross-project
// leak `lib/bugs/list-isolation.test.ts` exists to prove closed.
export interface ListBugsArgs {
  projectId: string
  includeArchived?: boolean
  moduleId?: string | null
  statuses?: string[] | null
  severities?: string[] | null
  limit?: number
  cursorSeverity?: string | null
  cursorCreatedAt?: string | null
  cursorId?: string | null
}

export async function listBugs(supabase: Client, args: ListBugsArgs) {
  return supabase.rpc('bunkai_list_bugs', {
    p_project_id: args.projectId,
    // Every param below is OPTIONAL on the RPC signature (`p_module_id?:
    // string`, etc — migration 0051's own `default null` params), so the
    // generated type accepts `undefined`, never `null` (mirrors
    // `searchAtcs`'s own `?? undefined` pattern for the same optional-param
    // shape) — unlike `createBug`'s NOT-null-typed-but-null-accepting params,
    // which use the `(x ?? null) as string` cast instead.
    p_module_id: args.moduleId ?? undefined,
    p_statuses: args.statuses ?? undefined,
    p_severities: args.severities ?? undefined,
    p_limit: args.limit ?? undefined,
    p_cursor_severity: args.cursorSeverity ?? undefined,
    p_cursor_created_at: args.cursorCreatedAt ?? undefined,
    p_cursor_id: args.cursorId ?? undefined,
    p_include_archived: args.includeArchived || undefined,
  });
}

// BK-49 — read-only workspace activity feed (migration
// 0045_activity_stream.sql). UNLIKE every other wrapper in this file,
// bunkai_list_activity is SECURITY INVOKER and takes NO explicit actor
// param: it runs its SELECT under the CALLING role, so RLS's
// activity_log_select_workspace_member (0009_cross_cutting.sql) evaluates
// against the caller's own auth.uid(). The `supabase` argument passed here
// MUST be the caller's own RLS-scoped client (`getAuth(ctx).db`) — never
// `createAdminClient()`. An admin client has no authenticated auth.uid(),
// which would make that RLS check moot and reopen the exact cross-workspace
// leak this story exists to close (Risk R2, implementation-plan.md; see also
// `app/api/v1/activity/route.ts`'s own comment on this same call).
export interface ListActivityArgs {
  workspaceId: string
  limit?: number
  cursorCreatedAt?: string | null
  cursorId?: string | null
  actions: readonly string[]
  person?: string | null
}

export async function listActivity(supabase: Client, args: ListActivityArgs) {
  const feed = {
    p_workspace_id: args.workspaceId,
    p_limit: args.limit ?? undefined,
    p_cursor_created_at: args.cursorCreatedAt ?? undefined,
    p_cursor_id: args.cursorId ?? undefined,
    p_actions: [...args.actions],
  };
  if (args.person) {
    return supabase.rpc('bunkai_list_activity', { ...feed, p_person: args.person });
  }
  return supabase.rpc('bunkai_list_activity', feed);
}

// BK-264 — assign / reassign / unassign a bug via the SECURITY DEFINER RPC
// (migration 0054_bug_assignment_status.sql). UNLIKE createBug/listProjectBugs,
// this RPC takes NO p_actor_user_id — it reads auth.uid() directly and is
// GRANTED TO `authenticated` ONLY (no `service_role` grant). The `supabase`
// argument passed here MUST therefore be the caller's own RLS-scoped client
// (`getAuth(ctx).db`) — NEVER `createAdminClient()`, which would either fail
// outright (service_role holds no EXECUTE on this function) or, if it ever
// somehow ran, see a NULL auth.uid() and always fail the write-role gate.
// `assigneeUserId: null` unassigns; omitting the RPC arg (via `?? undefined`)
// lets Postgres apply the function's own `default null`, same shape as
// `listBugs`'s optional params.
export async function assignBug(
  supabase: Client,
  args: { bugId: string, assigneeUserId: string | null },
) {
  return supabase.rpc('bunkai_assign_bug', {
    p_bug_id: args.bugId,
    p_assignee_user_id: args.assigneeUserId ?? undefined,
  });
}

// BK-264 — advance a bug's status one lifecycle stage at a time via the
// SECURITY DEFINER RPC (migration 0054_bug_assignment_status.sql). Same
// no-p_actor_user_id / `authenticated`-only shape as assignBug above — same
// caller's-own-RLS-scoped-client requirement applies.
export async function transitionBugStatus(
  supabase: Client,
  args: { bugId: string, newStatus: string },
) {
  return supabase.rpc('bunkai_transition_bug_status', {
    p_bug_id: args.bugId,
    p_new_status: args.newStatus,
  });
}

// BK-1835 — correct a defect's title, severity, description and steps.
// `bunkai_correct_bug` (migration 0129) is SECURITY DEFINER with no actor
// parameter and is granted to `authenticated` only, so it runs through the
// caller's own client, like `transitionBugStatus` above. An omitted field is
// left unchanged; the call returns `{ bug, changed }`.
export async function correctBug(
  supabase: Client,
  args: {
    bugId: string
    expectedVersion: number
    title?: string
    severity?: string
    description?: string
    stepsToReproduce?: string
  },
) {
  return supabase.rpc('bunkai_correct_bug', {
    p_bug_id: args.bugId,
    p_expected_version: args.expectedVersion,
    p_title: args.title,
    p_severity: args.severity,
    p_description: args.description,
    p_steps_to_reproduce: args.stepsToReproduce,
  });
}

export async function archiveBug(supabase: Client, args: { bugId: string }) {
  return supabase.rpc('bunkai_archive_bug', { p_bug_id: args.bugId });
}

export async function restoreBug(supabase: Client, args: { bugId: string }) {
  return supabase.rpc('bunkai_restore_bug', { p_bug_id: args.bugId });
}

// BK-49 — batch-resolve actor emails for one page of activity rows
// (ADR-0011). SECURITY DEFINER: asserts the CALLER's own co-membership of
// `workspaceId` in-band (auth.uid(), non-spoofable, no explicit actor param)
// before returning `email` for the requested ids. Also safe to call with the
// caller's own RLS-scoped client — no admin client needed for this RPC
// either, since it carries its own escalation internally.
export async function resolveActivityActors(
  supabase: Client,
  args: { workspaceId: string, userIds: string[] },
) {
  return supabase.rpc('bunkai_resolve_activity_actors', {
    p_workspace_id: args.workspaceId,
    p_user_ids: args.userIds,
  });
}

// BK-209 (Slice 2: API) — the caller's own notification inbox for one
// workspace, newest first + unread count (migration 0053_notifications.sql).
// `bunkai_list_notifications` is SECURITY INVOKER and takes NO explicit actor
// param: it runs its SELECT under the CALLING role, so RLS's
// notifications_select_recipient_member_retained evaluates against the
// caller's own auth.uid(). The `supabase` argument passed here MUST be the
// caller's own RLS-scoped client (`getAuth(ctx).db`) — never
// `createAdminClient()`. An admin client has no authenticated auth.uid(),
// which would make that RLS check moot (same Risk R2 shape as
// `listActivity`/`listBugs` above).
export interface ListNotificationsArgs {
  workspaceId: string
  limit?: number
  cursorCreatedAt?: string | null
  cursorId?: string | null
}

export async function listNotifications(supabase: Client, args: ListNotificationsArgs) {
  return supabase.rpc('bunkai_list_notifications', {
    p_workspace_id: args.workspaceId,
    p_limit: args.limit ?? undefined,
    p_cursor_created_at: args.cursorCreatedAt ?? undefined,
    p_cursor_id: args.cursorId ?? undefined,
  });
}

// BK-205 — create / edit a Milestone via the SECURITY DEFINER RPCs (migration
// 0064_milestones.sql). UNLIKE createEnvironment/createBug, these RPCs carry
// NO p_actor_user_id — they read auth.uid() directly and are granted to
// `authenticated` ONLY (no `service_role` grant), the same
// `bunkai_assign_bug` shape. The `supabase` argument passed here MUST
// therefore be the caller's own RLS-scoped client (`getAuth(ctx).db`) —
// NEVER `createAdminClient()`, which would either fail outright (service_role
// holds no EXECUTE on these functions) or, if it ever somehow ran, see a NULL
// auth.uid() and always fail the write-role gate.
export interface CreateMilestoneArgs {
  projectId: string
  name: string
  targetDate: string
  description?: string
}

export async function createMilestone(supabase: Client, args: CreateMilestoneArgs) {
  return supabase.rpc('bunkai_create_milestone', {
    p_project_id: args.projectId,
    p_name: args.name,
    p_target_date: args.targetDate,
    p_description: args.description ?? '',
  });
}

export interface UpdateMilestoneArgs {
  milestoneId: string
  name: string
  targetDate: string
  description?: string
}

export async function updateMilestone(supabase: Client, args: UpdateMilestoneArgs) {
  return supabase.rpc('bunkai_update_milestone', {
    p_milestone_id: args.milestoneId,
    p_name: args.name,
    p_target_date: args.targetDate,
    p_description: args.description ?? '',
  });
}

// BK-206 — attach / detach Test Plans on a Milestone (0112_milestone_plans.sql).
// Same posture as the Milestone pair above: SECURITY DEFINER, NO
// p_actor_user_id, auth.uid() read inside, granted to `authenticated` only. Call
// them ONLY through the caller's own RLS-scoped client (`getAuth(ctx).db`).
export async function attachPlansToMilestone(supabase: Client, args: { milestoneId: string, testPlanIds: string[] }) {
  return supabase.rpc('bunkai_attach_plans_to_milestone', {
    p_milestone_id: args.milestoneId,
    p_test_plan_ids: args.testPlanIds,
  });
}

export async function detachPlanFromMilestone(supabase: Client, args: { milestoneId: string, testPlanId: string }) {
  return supabase.rpc('bunkai_detach_plan_from_milestone', {
    p_milestone_id: args.milestoneId,
    p_test_plan_id: args.testPlanId,
  });
}

// BK-1899 — archive / restore a Milestone (0130_milestone_archive_restore.sql).
// SECURITY DEFINER, NO p_actor_user_id, granted to `authenticated` only (revoked
// from service_role): call them ONLY through the caller's own RLS-scoped client.
// Idempotent: `changed: false` when the Milestone was already in that state.
export async function archiveMilestone(supabase: Client, args: { milestoneId: string }) {
  return supabase.rpc('bunkai_archive_milestone', { p_milestone_id: args.milestoneId });
}

export async function restoreMilestone(supabase: Client, args: { milestoneId: string }) {
  return supabase.rpc('bunkai_restore_milestone', { p_milestone_id: args.milestoneId });
}

// BK-206 — pooled readiness of a set of milestones plus the per-plan rows behind
// it, in ONE read (0112). SECURITY INVOKER: RLS on the caller's own client is the
// only authorization, and a caller with no session is refused with P0002, so the
// admin client must never call it. Milestones the caller cannot see are left out.
export async function milestonesReadiness(supabase: Client, args: { milestoneIds: string[] }) {
  return supabase.rpc('bunkai_milestones_readiness', { p_milestone_ids: args.milestoneIds });
}

// BK-45 — read a User Story's full AC -> ATC -> Test -> Run -> Defect
// evidence chain in one round trip. Same explicit-actor contract as
// reportProjectCoverage/reportProjectRecoveryCycles/reportProjectDefectHeatmap
// (0068_story_traceability_report.sql); the SECURITY DEFINER RPC resolves
// the story's Project via module_id (never the nullable
// user_stories.project_id) and gates the actor's active workspace
// membership (any role — a viewer reads, per the PO's role-gate ruling). No
// pagination — one story's chain is small and bounded. Grain is the story,
// not the project: `bunkai_report_project_coverage` and this RPC are
// deliberately NOT interchangeable.
export interface ReportStoryTraceabilityArgs {
  actorUserId: string
  userStoryId: string
}

export async function reportStoryTraceability(supabase: Client, args: ReportStoryTraceabilityArgs) {
  return supabase.rpc('bunkai_report_story_traceability', {
    p_actor_user_id: args.actorUserId,
    p_user_story_id: args.userStoryId,
  });
}

// BK-398 — cross-entity Command Palette search. UNLIKE every other wrapper in
// this file, this RPC is SECURITY INVOKER with NO actor parameter (Jira
// comment 12406, AI Tech Lead ruling — follows the standing BK-267/BK-49
// preference for INVOKER over a DEFINER + actor-bind guard). It runs AS the
// caller, so each of its six UNION branches re-evaluates that table's own
// workspace-member RLS SELECT policy against the REAL `auth.uid()`. The
// `supabase` argument passed here MUST be the caller's own RLS-scoped client
// (`getAuth(ctx).db`) — an admin/service-role client has no `auth.uid()` and
// every branch's RLS policy silently empties, which defeats the feature
// rather than leaking anything (fails closed), but is still wrong to ship.
export interface SearchWorkspaceArgs {
  query: string
  workspaceId: string
  limit?: number
}

export async function searchWorkspace(supabase: Client, args: SearchWorkspaceArgs) {
  return supabase.rpc('bunkai_search_workspace', {
    p_query: args.query,
    p_workspace_id: args.workspaceId,
    p_limit: args.limit ?? undefined,
  });
}

// BK-229 — the Billing overview's raw read: plan key + live seat/project/
// retention counts. SAME shape as `searchWorkspace` above — SECURITY INVOKER,
// NO caller-supplied actor parameter (Jira comment 12414 TQ2, unchanged by
// the later TQ1 reversal in 12417). The step-0 admin gate lives inside the
// function itself (`bunkai_is_workspace_admin`, DEFINER, self-binds to
// `auth.uid()`), so this MUST be called through the caller's own RLS-scoped
// client (`getAuth(ctx).db`) — NEVER `createAdminClient()`, or `auth.uid()`
// is NULL and the gate always returns false, silently breaking the feature.
// Returns `null` (not an error) for a non-admin caller, an unknown
// workspace, or a workspace the caller cannot see — the route's job is to
// collapse that into a 404, never a 403.
export async function getWorkspaceBillingOverview(supabase: Client, workspaceId: string) {
  return supabase.rpc('bunkai_workspace_billing_overview', {
    p_workspace_id: workspaceId,
  });
}

// BK-202 — create / edit a Test Plan via the SECURITY DEFINER RPCs (migration
// 0073_test_plans.sql). Same contract as the Milestone pair: NO
// p_actor_user_id — they read auth.uid() directly (ADR-0012 satisfied by
// parameter removal, not by a guard). The `supabase` argument passed here
// MUST therefore be the caller's own RLS-scoped client (`getAuth(ctx).db`) —
// NEVER `createAdminClient()`, whose auth.uid() is NULL and would fail the
// write-role gate on every call.
//
// There is deliberately no `deleteTestPlan`: ratified T4 (2026-08-14) makes
// Close the sole exit from Open, epic-wide, and the migration ships no DELETE
// policy and no delete RPC to back one.
export interface CreateTestPlanArgs {
  projectId: string
  name: string
  description?: string
  goal?: string
}

export async function createTestPlan(supabase: Client, args: CreateTestPlanArgs) {
  return supabase.rpc('bunkai_create_test_plan', {
    p_project_id: args.projectId,
    p_name: args.name,
    p_description: args.description ?? '',
    p_goal: args.goal ?? '',
  });
}

export interface UpdateTestPlanArgs {
  testPlanId: string
  name: string
  description?: string
  goal?: string
}

export async function updateTestPlan(supabase: Client, args: UpdateTestPlanArgs) {
  return supabase.rpc('bunkai_update_test_plan', {
    p_test_plan_id: args.testPlanId,
    p_name: args.name,
    p_description: args.description ?? '',
    p_goal: args.goal ?? '',
  });
}

export interface DuplicateTestPlanArgs {
  testPlanId: string
  name: string
  description?: string
  goal?: string
}

export async function duplicateTestPlan(supabase: Client, args: DuplicateTestPlanArgs) {
  return supabase.rpc('bunkai_duplicate_test_plan', {
    p_test_plan_id: args.testPlanId,
    p_name: args.name,
    p_description: args.description,
    p_goal: args.goal,
  });
}

// BK-207 — close and reopen a Test Plan (0095_plan_close.sql). Same posture as
// create/update: NO p_actor_user_id, auth.uid() is read inside the SECURITY DEFINER
// function, so call these ONLY through the caller's own RLS-scoped client, never
// `createAdminClient()` (the service role has no auth.uid() and is refused with P0002).
export interface CloseTestPlanArgs {
  testPlanId: string
  verdict: string
  // Already normalized (trimmed, null when blank); the RPC re-applies the same rules.
  summary: string | null
}

export async function closeTestPlan(supabase: Client, args: CloseTestPlanArgs) {
  return supabase.rpc('bunkai_close_test_plan', {
    p_test_plan_id: args.testPlanId,
    p_verdict: args.verdict,
    // The generated type says `string | undefined`; an omitted key sends SQL NULL.
    p_summary: args.summary ?? undefined,
  });
}

export async function reopenTestPlan(supabase: Client, args: { testPlanId: string }) {
  return supabase.rpc('bunkai_reopen_test_plan', { p_test_plan_id: args.testPlanId });
}

export async function archiveTestPlan(supabase: Client, args: { testPlanId: string }) {
  return supabase.rpc('bunkai_archive_test_plan', { p_test_plan_id: args.testPlanId });
}

export async function restoreTestPlan(supabase: Client, args: { testPlanId: string }) {
  return supabase.rpc('bunkai_restore_test_plan', { p_test_plan_id: args.testPlanId });
}

// BK-230 — webhook-only. The caller MUST be createAdminClient() (migration
// 0077's own comment: the webhook request carries no Supabase session, so
// this RPC is SECURITY DEFINER and granted to service_role only — passing
// the caller's RLS-scoped client here would fail with a permission error).
export interface ApplyBillingCheckoutWebhookEventArgs {
  stripeEventId: string
  stripeEventType: string
  stripeCheckoutSessionId: string
  // Review item 2/1 (PR #208): the row is looked up by clientReferenceId
  // FIRST (our own billing_checkout_sessions.id, round-tripped through
  // Stripe), falling back to stripeCheckoutSessionId. paymentStatus gates
  // whether a completed/async_payment_succeeded event actually flips the
  // plan (only on 'paid' — see migration 0077's RPC comment for the BLOCKER
  // this closes). stripeCustomerId/stripeSubscriptionId are captured for
  // review item 4 (BK-231 will need them; this is the only moment they are
  // free to record).
  clientReferenceId: string | null
  paymentStatus: string | null
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
}

export async function applyBillingCheckoutWebhookEvent(supabase: Client, args: ApplyBillingCheckoutWebhookEventArgs) {
  return supabase.rpc('bunkai_apply_billing_checkout_webhook_event', {
    p_stripe_event_id: args.stripeEventId,
    p_stripe_event_type: args.stripeEventType,
    p_stripe_checkout_session_id: args.stripeCheckoutSessionId,
    // The generated Args type marks these `string` (Supabase's type
    // generator does not infer nullability for a plpgsql text param with no
    // DEFAULT), but the SQL body genuinely accepts and relies on NULL for
    // each of these (nullif/coalesce/`is distinct from`) — a real `null`
    // reaches Postgres fine over the wire; only the compile-time type is
    // wrong. Same cast shape as `p_steps`/`p_assertions` above.
    p_client_reference_id: args.clientReferenceId as unknown as string,
    p_payment_status: args.paymentStatus as unknown as string,
    p_stripe_customer_id: args.stripeCustomerId as unknown as string,
    p_stripe_subscription_id: args.stripeSubscriptionId as unknown as string,
  });
}

// BK-203 — Test Plan membership. Both mutating wrappers carry NO
// actor/scope argument (auth.uid() is read internally by the RPC, same
// posture as createTestPlan/updateTestPlan above) — call them ONLY through
// the caller's own RLS-scoped client, never `createAdminClient()`.
export interface AddTestsToPlanArgs {
  testPlanId: string
  testIds: string[]
}

export async function addTestsToPlan(supabase: Client, args: AddTestsToPlanArgs) {
  return supabase.rpc('bunkai_add_tests_to_plan', {
    p_test_plan_id: args.testPlanId,
    p_test_ids: args.testIds,
  });
}

export interface RemoveTestFromPlanArgs {
  testPlanId: string
  testId: string
}

export async function removeTestFromPlan(supabase: Client, args: RemoveTestFromPlanArgs) {
  return supabase.rpc('bunkai_remove_test_from_plan', {
    p_test_plan_id: args.testPlanId,
    p_test_id: args.testId,
  });
}

// BK-203 — Test library search for the add-tests picker. Explicit actor +
// admin client (mirrors searchAtcs/filterTestsByTag above): search endpoints
// in this codebase consistently take an explicit actor, unlike the no-actor
// test_plans mutation RPCs.
export interface SearchTestsArgs {
  actorUserId: string
  query: string
  projectId: string
  limit?: number
}

export async function searchTests(supabase: Client, args: SearchTestsArgs) {
  return supabase.rpc('bunkai_search_tests', {
    p_actor_user_id: args.actorUserId,
    p_query: args.query,
    p_project_id: args.projectId,
    p_limit: args.limit ?? undefined,
  });
}

// BK-593 - run step evidence attachments. The three writers are SECURITY DEFINER with NO
// identity parameter (the actor is auth.uid(), ADR-0012), so each MUST run through the
// caller's own RLS-scoped client (`getAuth(ctx).db`) - never `createAdminClient()`, whose
// auth.uid() is null and is refused with P0002.
export interface InitRunStepAttachmentArgs {
  runId: string
  stepId: string
  filename: string
  contentType: string
  byteSize: number
}

// Authorizes, locks the Run, checks the quotas and inserts a `pending` row. Returns
// `{ attachment, storage_path }`; the route signs the upload URL for `storage_path` and
// never echoes the path to the client.
export async function initRunStepAttachment(supabase: Client, args: InitRunStepAttachmentArgs) {
  return supabase.rpc('bunkai_init_run_step_attachment', {
    p_run_id: args.runId,
    p_run_step_id: args.stepId,
    p_filename: args.filename,
    p_content_type: args.contentType,
    p_byte_size: args.byteSize,
  });
}

// `byteSize` is the size the route read from Storage metadata, never the declared one.
// Idempotent: an already committed row answers with the same body.
export async function commitRunStepAttachment(supabase: Client, args: { attachmentId: string, byteSize: number }) {
  return supabase.rpc('bunkai_commit_run_step_attachment', {
    p_attachment_id: args.attachmentId,
    p_byte_size: args.byteSize,
  });
}

// Uploader only, while the Run is running. Returns `{ id, storage_path, status }`.
export async function removeRunStepAttachment(supabase: Client, args: { attachmentId: string }) {
  return supabase.rpc('bunkai_remove_run_step_attachment', { p_attachment_id: args.attachmentId });
}

// Sweep helper, service role only (EXECUTE is granted to nobody else).
export async function expirePendingRunStepAttachments(supabase: Client, args: { limit?: number } = {}) {
  return supabase.rpc('bunkai_expire_pending_run_step_attachments', { p_limit: args.limit ?? 500 });
}

// BK-215 — Team Chat roster (migration 0104). SECURITY DEFINER, asserts the
// caller's active membership first (raises 42501 otherwise), returns active
// members with role + email.
export async function chatRoster(supabase: Client, args: { workspaceId: string }) {
  return supabase.rpc('bunkai_chat_roster', { p_workspace_id: args.workspaceId });
}

// BK-215 — emails for message authors (incl. members who have since left).
export async function chatResolveAuthors(supabase: Client, args: { workspaceId: string, userIds: string[] }) {
  return supabase.rpc('bunkai_chat_resolve_authors', {
    p_workspace_id: args.workspaceId,
    p_user_ids: args.userIds,
  });
}

// BK-219 — edit own message (author, live, within 15 min) / delete (author or
// admin/owner). SECURITY DEFINER (migration 0105); coded errors in `message`.
// BK-217 (migration 0123): `mentionIds` is the COMPLETE mention set of the
// edited message (diffed server-side: only added members are notified);
// `undefined` leaves the stored mentions untouched.
export async function chatEditMessage(supabase: Client, args: { messageId: string, body: string, mentionIds?: string[] }) {
  return supabase.rpc('bunkai_chat_edit_message', {
    p_message_id: args.messageId,
    p_body: args.body,
    ...(args.mentionIds === undefined ? {} : { p_mention_ids: args.mentionIds }),
  });
}

// BK-217 — send a message and its mentions in one transaction (migration
// 0123). SECURITY DEFINER bound to auth.uid(); invalid or non-member mention
// ids are dropped server-side.
export async function chatSendMessage(supabase: Client, args: { workspaceId: string, body: string, mentionIds?: string[] }) {
  return supabase.rpc('bunkai_chat_send_message', {
    p_workspace_id: args.workspaceId,
    p_body: args.body,
    p_mention_ids: args.mentionIds ?? [],
  });
}

export async function chatDeleteMessage(supabase: Client, args: { messageId: string }) {
  return supabase.rpc('bunkai_chat_delete_message', { p_message_id: args.messageId });
}
