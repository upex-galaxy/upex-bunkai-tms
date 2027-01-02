import { ACTIVITY_KINDS } from '@lib/activity/kinds';
import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

// BK-49 — the activity feed's response contract. `payload` is NEVER
// `z.record()`/`z.unknown()`: the whole `ActivityItem` is a discriminated
// union keyed on `action`, one branch per migration
// 0045_activity_stream.sql's positive per-action `payload` projection (API
// design § "ActivityItemSchema"). A generic object type would silently
// promise "whatever the server sends" and would leak the raw-payload
// security property — only an allowlisted subset per action ever reaches
// this response — out of the published contract. `run.aborted`'s branch
// carries `skipped_steps` only: `reason` is never selected by the RPC
// (Decision 3, Risk R3) and therefore never appears in this schema either.

const ActivityActorSchema = z
  .object({
    user_id: z.string().uuid().nullable().describe('null when the row has no actor (a system-originated event).'),
    email: z.string().nullable().describe('null when the actor is unresolvable (e.g. a departed member) — a safe fallback, never a crash.'),
  })
  .openapi('ActivityActor');

const ActivityItemLabelSchema = z
  .object({
    label: z.string().describe('Payload-derived where a usable field exists (e.g. a title, a path); the generic "a <entity_type>" fallback otherwise.'),
    entity_id: z.string().uuid().nullable(),
    href: z.string().nullable().describe('The page of the ATC, Test, Run, Bug, Milestone or Test Plan the entry is about, relative to the app; null when there is no page to open (a Module, Member, Workspace or Billing entry, or an item that no longer exists).'),
  })
  .openapi('ActivityItemLabel');

// One item variant per allowlisted action. Common fields are repeated per
// variant (not `.extend()`-merged) so each branch's `.openapi()` name maps
// 1:1 to the discriminator's literal `action` value.
function activityItemVariant<
  Action extends string,
  EntityType extends string,
  Payload extends z.ZodRawShape,
>(name: string, action: Action, entityType: EntityType, payloadShape: Payload) {
  return z
    .object({
      id: z.string().uuid().describe('activity_log row id — stable React key.'),
      entity_type: z.literal(entityType),
      action: z.literal(action),
      action_label: z.string().describe('Server-rendered, from ACTION_LABELS — never re-derived client-side.'),
      actor: ActivityActorSchema,
      item: ActivityItemLabelSchema,
      payload: z.object(payloadShape).openapi(`ActivityPayload${name}`),
      // Postgres serializes a timestamptz as `2026-07-29T11:52:00+00:00`;
      // `offset: true` is required — bare `.datetime()` accepts only the
      // `Z`-suffixed form and would reject every timestamp this endpoint
      // actually returns (mirrors RunHistoryItem.started_at).
      created_at: z.string().datetime({ offset: true }),
    })
    .openapi(`ActivityItem${name}`);
}

const ActivityItemSchema = z
  .discriminatedUnion('action', [
    activityItemVariant('ModuleRenamed', 'module.renamed', 'module', {
      name: z.string().nullable(),
      new_path: z.string().nullable(),
    }),
    activityItemVariant('ModuleDescriptionUpdated', 'module.description_updated', 'module', {}),
    activityItemVariant('ModuleMoved', 'module.moved', 'module', {
      new_path: z.string().nullable(),
    }),
    activityItemVariant('ModuleArchived', 'module.archived', 'module', {
      name: z.string().nullable(),
      modules: z.number().int().nullable(),
      user_stories: z.number().int().nullable(),
      acceptance_criteria: z.number().int().nullable(),
      atcs: z.number().int().nullable(),
    }),
    // BK-601 — projection of migration 0117. `modules` counts the Module itself.
    activityItemVariant('ModuleRestored', 'module.restored', 'module', {
      name: z.string().nullable(),
      modules: z.number().int().nullable(),
      user_stories: z.number().int().nullable(),
      acceptance_criteria: z.number().int().nullable(),
      atcs: z.number().int().nullable(),
    }),
    activityItemVariant('ModuleDuplicated', 'module.duplicated', 'module', {
      name: z.string().nullable(),
      source_module_id: z.string().uuid().nullable(),
      source_name: z.string().nullable(),
      modules: z.number().int().nullable(),
      user_stories: z.number().int().nullable(),
      acceptance_criteria: z.number().int().nullable(),
      atcs: z.number().int().nullable(),
      atcs_skipped: z.number().int().nullable(),
    }),
    activityItemVariant('UserStoryRestored', 'user_story.restored', 'user_story', {
      title: z.string().nullable(),
      acceptance_criteria: z.number().int().nullable(),
      atcs: z.number().int().nullable(),
    }),
    activityItemVariant('UserStoryMoved', 'user_story.moved', 'user_story', {
      title: z.string().nullable(),
      old_module_id: z.string().uuid().nullable(),
      old_module: z.string().nullable().describe('Module names from the top, joined with ` / `, at the moment of the move.'),
      new_module_id: z.string().uuid().nullable(),
      new_module: z.string().nullable(),
      atcs_moved: z.number().int().nullable(),
      atcs_archived: z.number().int().nullable(),
    }),
    activityItemVariant('AtcCreated', 'atc.created', 'atc', {
      title: z.string().nullable(),
    }),
    // BK-268 — projection of migration 0101: title, TRUE affected count and
    // up to 3 resolved Test titles (RLS-scoped, sorted by title).
    activityItemVariant('AtcUpdated', 'atc.updated', 'atc', {
      title: z.string().nullable(),
      affected_test_count: z.number().int().nullable(),
      affected_tests: z.array(z.object({ id: z.string().uuid(), title: z.string() })).nullable(),
    }),
    // BK-571 — projection of migration 0116.
    activityItemVariant('AtcArchived', 'atc.archived', 'atc', {
      title: z.string().nullable(),
    }),
    activityItemVariant('AtcRestored', 'atc.restored', 'atc', {
      title: z.string().nullable(),
    }),
    activityItemVariant('TestCreated', 'test.created', 'test', {
      title: z.string().nullable(),
    }),
    activityItemVariant('RunFinished', 'run.finished', 'run', {
      verdict: z.enum(['passed', 'failed']).nullable(),
      skipped_steps: z.number().int().nullable(),
    }),
    activityItemVariant('RunAborted', 'run.aborted', 'run', {
      // `reason` is DELIBERATELY absent (Decision 3, Risk R3) — the RPC never
      // selects it, so it can never be part of this contract.
      skipped_steps: z.number().int().nullable(),
    }),
    // BK-264 (Slice 4) — the 4 Bug-triage actions. `entity_type` is `bug`
    // (0054_bug_assignment_status.sql:526, :611) and each payload is exactly
    // the projection 0055_activity_bug_events.sql:133-152 allowlists — no
    // wider. The assign/reassign/unassign trio share one shape because a
    // single RPC writes all three, branching only on the action label.
    activityItemVariant('BugAssigned', 'bug.assigned', 'bug', {
      previous_assignee_user_id: z.string().uuid().nullable(),
      assignee_user_id: z.string().uuid().nullable(),
    }),
    activityItemVariant('BugReassigned', 'bug.reassigned', 'bug', {
      previous_assignee_user_id: z.string().uuid().nullable(),
      assignee_user_id: z.string().uuid().nullable(),
    }),
    activityItemVariant('BugUnassigned', 'bug.unassigned', 'bug', {
      previous_assignee_user_id: z.string().uuid().nullable(),
      assignee_user_id: z.string().uuid().nullable(),
    }),
    activityItemVariant('BugStatusChanged', 'bug.status_changed', 'bug', {
      previous_status: z.enum(['open', 'in_progress', 'resolved', 'closed']).nullable(),
      status: z.enum(['open', 'in_progress', 'resolved', 'closed']).nullable(),
      assignee_user_id: z.string().uuid().nullable(),
    }),
    // BK-572 — projection of migration 0114. `item.label` is the removed
    // teammate's email ("a former member" when it does not resolve).
    activityItemVariant('MemberRemoved', 'member.removed', 'workspace_member', {
      removed_user_id: z.string().uuid().nullable(),
      removed_role: z.enum(['viewer', 'member', 'admin', 'owner']).nullable(),
    }),
    // BK-2542 — projection of migration 0144. `item.label` is the teammate's
    // email ("a former member" when it does not resolve).
    activityItemVariant('MemberRoleChanged', 'member.role_changed', 'workspace_member', {
      user_id: z.string().uuid().nullable(),
      previous_role: z.enum(['viewer', 'member', 'admin']).nullable(),
      role: z.enum(['viewer', 'member', 'admin']).nullable(),
    }),
    // BK-1619 — projection of migration 0120. `item.label` is the Jira site
    // host; the payload never carries the token, the secret id or the email.
    activityItemVariant('JiraConnectionConnected', 'jira_connection.connected', 'workspace_jira_connection', {
      site_host: z.string().nullable(),
    }),
    activityItemVariant('JiraConnectionChanged', 'jira_connection.changed', 'workspace_jira_connection', {
      site_host: z.string().nullable(),
    }),
    activityItemVariant('JiraConnectionDisconnected', 'jira_connection.disconnected', 'workspace_jira_connection', {
      site_host: z.string().nullable(),
    }),
    // BK-1835 — projection of migration 0129. `item.label` is the defect's
    // title after the correction. Description and steps are named in
    // `changed_fields` only; their text never leaves the database here.
    activityItemVariant('BugCorrected', 'bug.corrected', 'bug', {
      title: z.string().nullable(),
      changed_fields: z.array(z.enum(['description', 'severity', 'steps_to_reproduce', 'title'])),
      title_change: z.object({ from: z.string(), to: z.string() }).nullable(),
      severity_change: z.object({ from: z.enum(['P1', 'P2', 'P3', 'P4']), to: z.enum(['P1', 'P2', 'P3', 'P4']) }).nullable(),
    }),
    activityItemVariant('BugArchived', 'bug.archived', 'bug', {
      title: z.string().nullable(),
    }),
    activityItemVariant('BugRestored', 'bug.restored', 'bug', {
      title: z.string().nullable(),
    }),
    // BK-1899 — projection of migration 0130: the Milestone's name.
    activityItemVariant('MilestoneArchived', 'milestone.archived', 'milestone', {
      name: z.string().nullable(),
    }),
    activityItemVariant('MilestoneRestored', 'milestone.restored', 'milestone', {
      name: z.string().nullable(),
    }),
    activityItemVariant('TestPlanArchived', 'test_plan.archived', 'test_plan', {
      name: z.string().nullable(),
    }),
    activityItemVariant('TestPlanRestored', 'test_plan.restored', 'test_plan', {
      name: z.string().nullable(),
    }),
    activityItemVariant('TestRenamed', 'test.renamed', 'test', {
      old_title: z.string().nullable(),
      new_title: z.string().nullable(),
    }),
    activityItemVariant('TestArchived', 'test.archived', 'test', {
      title: z.string().nullable(),
    }),
    activityItemVariant('TestRestored', 'test.restored', 'test', {
      title: z.string().nullable(),
    }),
    activityItemVariant('TestAutomationStatusChanged', 'test.automation_status_changed', 'test', {
      title: z.string().nullable(),
      from_status: z.enum(['manual-only', 'candidate', 'automated']).nullable(),
      to_status: z.enum(['manual-only', 'candidate', 'automated']).nullable(),
    }),
    // BK-3100 — the seven billing events (migration 0154). `entity_type` is
    // `workspace`, `actor.user_id` is null (a system-originated event) and only
    // an active workspace owner receives them. `item.label` is derived from the
    // payload; the Stripe checkout session id is never projected.
    activityItemVariant('WorkspacePlanUpgraded', 'workspace.plan_upgraded', 'workspace', {
      plan: z.string().nullable(),
      seat_quantity: z.number().int().nullable(),
    }),
    activityItemVariant('WorkspacePlanDowngraded', 'workspace.plan_downgraded', 'workspace', {
      plan: z.string().nullable(),
      read_only_projects: z.number().int().nullable(),
    }),
    activityItemVariant('WorkspaceSubscriptionCancelScheduled', 'workspace.subscription_cancel_scheduled', 'workspace', {
      ends_at: z.string().nullable(),
    }),
    activityItemVariant('WorkspaceSubscriptionResumed', 'workspace.subscription_resumed', 'workspace', {}),
    activityItemVariant('WorkspacePaymentFailed', 'workspace.payment_failed', 'workspace', {
      grace_ends_at: z.string().nullable(),
    }),
    activityItemVariant('WorkspacePaymentRecovered', 'workspace.payment_recovered', 'workspace', {}),
    activityItemVariant('WorkspacePaymentMethodUpdated', 'workspace.payment_method_updated', 'workspace', {}),
  ])
  .openapi('ActivityItem');

const ActivityPageSchema = z
  .object({
    items: z.array(ActivityItemSchema).describe('The page, ordered newest first (created_at desc, id desc).'),
    next_cursor: z
      .string()
      .nullable()
      .describe('Opaque token for the next (older) page, or null when this is the last page. base64url — echo it back verbatim as `?cursor=`; never construct or parse one.'),
  })
  .openapi('ActivityPage');

const WorkspaceIdParam = {
  name: 'workspace_id',
  in: 'query' as const,
  required: false,
  schema: { type: 'string' as const, format: 'uuid' as const },
  description: 'Cookie sessions: optional, falls back to the active-workspace cookie. Bearer/PAT callers: REQUIRED — omitting it is a 422 (known gap, tracked as BK-182).',
};

const LimitParam = {
  name: 'limit',
  in: 'query' as const,
  required: false,
  schema: { type: 'integer' as const, minimum: 1, maximum: 50, default: 30 },
  description: 'Page size, 1..50 (default 30). Out of range is rejected (422); the RPC additionally clamps for direct callers.',
};

const CursorParam = {
  name: 'cursor',
  in: 'query' as const,
  required: false,
  schema: { type: 'string' as const },
  description: 'Opaque page token taken verbatim from the previous response\'s `next_cursor`. A malformed token returns 400 — it never silently falls back to the first page.',
};

const KindParam = {
  name: 'kind',
  in: 'query' as const,
  required: false,
  schema: { type: 'string' as const, enum: [...ACTIVITY_KINDS] },
  description: 'Narrow the feed to one kind of item, lower case, one value. Omit it for the full feed. An unknown, mixed-case or repeated value is a 422. `billing` is Owner only: asked by anyone else it is ignored and the full feed is returned. The narrowing applies to every page, so pass the same `kind` with each `cursor`.',
};

const PersonParam = {
  name: 'person',
  in: 'query' as const,
  required: false,
  schema: { type: 'string' as const, format: 'uuid', example: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' },
  description: 'Narrow the feed to the entries performed by one current member of the workspace, given as the member\'s user id (any case). Omit it for every member. It combines with `kind`. A malformed, empty or repeated value is a 422. A well-formed id that is not a current member of the workspace (a former member, a member of another workspace, an unknown id) returns 200 with no items, the same answer as a member with nothing to show. Entries with no performer (billing events sent by the payment provider, runs closed automatically for inactivity) never match a person. The narrowing applies to every page, so pass the same `person` with each `cursor`.',
};

registry.registerPath({
  method: 'get',
  path: '/api/v1/activity',
  tags: ['Activity'],
  summary: 'List the workspace activity feed, newest first',
  description: 'Bearer `atc:read` (or cookie session). The whole workspace shared feed, which is why it takes the read scope while a personal notification inbox does not (mirrors `GET /api/v1/tests/{id}/runs`). `bunkai_list_activity` is SECURITY INVOKER — it runs under the caller\'s own RLS, so a non-member workspace_id silently returns an empty page rather than leaking existence. Read-only, MVP-allowlisted event set only (8 of 12 write-site actions); no realtime, no defect activity. Pagination is KEYSET on `(created_at desc, id desc)`. An empty `items` is always a valid 200 — this endpoint never answers 404.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [WorkspaceIdParam, LimitParam, CursorParam, KindParam, PersonParam],
  responses: {
    200: { description: 'One page of the activity feed (possibly empty).', content: { 'application/json': { schema: ActivityPageSchema } } },
    400: { description: 'An undecodable `cursor` (`bad_request`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:read scope.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'Validation failed — `workspace_id` missing for a Bearer/PAT caller, `limit` outside 1..50, a `kind` that is unknown, mixed-case or repeated, or a `person` that is malformed, empty or repeated (`validation_failed`).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});

export { ActivityItemSchema, ActivityPageSchema };
