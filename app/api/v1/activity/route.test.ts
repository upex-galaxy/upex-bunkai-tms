import type { ApiErrorCode } from '@lib/api/error-envelope';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { ACTIVITY_ALLOWED_ACTIONS } from '@lib/activity/constants';
import { decodeActivityCursor, parseActivityParams } from '@lib/activity/history-validation';
import { ACTIVITY_KIND_ACTIONS } from '@lib/activity/kinds';
import { ApiError } from '@lib/api/error-envelope';
import { describe, expect, it } from 'bun:test';
import {
  buildActivityItem,
  deriveItemLabel,
  fetchActivityPage,
  mapActivityRpcError,
  resolveActivityWorkspaceId,
  resolveCallerActivityKind,
} from './response';

// BK-49 (Slice 2: API) — GET /api/v1/activity. The route itself is a thin
// `withApiHandler` wrapper (no dedicated test harness for mocking
// NextRequest/ctx exists in this repo — same convention noted in
// `workspaces/[id]/membership/route.test.ts`); every branch that needs
// coverage lives in the pure/DB-parametrized functions in `./response.ts`,
// tested directly with the fake-chainable-`db` + throwing-`NEVER_DB` style
// `lib/api/pat.test.ts` established. The one exception is Risk R2
// (implementation-plan.md): "route uses `principal.db`, never
// `createAdminClient()`" is checked with a static source-text assertion
// below, since that risk is specifically about what `route.ts` imports and
// calls, not about `response.ts`'s testable functions.

const WS = '11111111-1111-1111-1111-111111111111';
const FOREIGN_WS = '99999999-9999-9999-9999-999999999999';
const USER_A = '22222222-2222-2222-2222-222222222222';
const USER_B = '33333333-3333-3333-3333-333333333333';
const ROW_1 = '44444444-4444-4444-4444-444444444444';
const ROW_2 = '55555555-5555-5555-5555-555555555555';

interface RpcResult { data: unknown, error: { code?: string, message: string } | null }
interface RpcCall { fn: string, args: unknown }

// db that throws if it is ever consulted — proves a code path short-circuits
// before touching the database (mirrors `lib/api/pat.test.ts`'s NEVER_DB).
const NEVER_DB = {
  from() { throw new Error('db.from must not be called on this path'); },
  rpc() { throw new Error('db.rpc must not be called on this path'); },
} as unknown as SupabaseClient<Database>;

// Minimal stand-in for the `db.from('workspaces').select('id').order(...)`
// chain `resolveActivityWorkspaceId`'s cookie-fallback branch calls.
function fakeWorkspacesDb(workspaceIds: string[]): SupabaseClient<Database> {
  const chain = {
    select: () => chain,
    order: async () => ({ data: workspaceIds.map(id => ({ id })), error: null }),
  };
  return { from: () => chain } as unknown as SupabaseClient<Database>;
}

// Records every `db.rpc(fn, args)` call and answers with the configured
// fixture per function name — the seam `fetchActivityPage` calls through.
function fakeRpcDb(
  responses: { list?: RpcResult, resolve?: RpcResult, owner?: RpcResult },
  calls: RpcCall[] = [],
): SupabaseClient<Database> {
  return {
    rpc: async (fn: string, args: unknown) => {
      calls.push({ fn, args });
      if (fn === 'bunkai_list_activity') {
        return responses.list ?? { data: null, error: { message: 'unconfigured: bunkai_list_activity' } };
      }
      if (fn === 'bunkai_resolve_activity_actors') {
        return responses.resolve ?? { data: null, error: { message: 'unconfigured: bunkai_resolve_activity_actors' } };
      }
      if (fn === 'bunkai_is_workspace_owner') {
        return responses.owner ?? { data: null, error: { message: 'unconfigured: bunkai_is_workspace_owner' } };
      }
      throw new Error(`unexpected rpc: ${fn}`);
    },
  } as unknown as SupabaseClient<Database>;
}

describe('resolveActivityWorkspaceId (API design step 2)', () => {
  it('an explicit workspace_id wins and never touches the db', async () => {
    const resolved = await resolveActivityWorkspaceId(NEVER_DB, {
      explicitWorkspaceId: WS,
      principal: { via: 'cookie' },
      cookieActiveWorkspaceId: null,
    });
    expect(resolved).toBe(WS);
  });

  it('a cookie session with no explicit value falls back to the active-workspace cookie', async () => {
    const db = fakeWorkspacesDb([WS, FOREIGN_WS]);
    const resolved = await resolveActivityWorkspaceId(db, {
      explicitWorkspaceId: null,
      principal: { via: 'cookie' },
      cookieActiveWorkspaceId: FOREIGN_WS,
    });
    expect(resolved).toBe(FOREIGN_WS);
  });

  it('a cookie session with no explicit value and no valid cookie falls back to the oldest visible workspace', async () => {
    const db = fakeWorkspacesDb([WS, FOREIGN_WS]);
    const resolved = await resolveActivityWorkspaceId(db, {
      explicitWorkspaceId: null,
      principal: { via: 'cookie' },
      cookieActiveWorkspaceId: null,
    });
    expect(resolved).toBe(WS);
  });

  it('a cookie session with zero visible workspaces throws validation_failed (422)', async () => {
    const db = fakeWorkspacesDb([]);
    await expectApiError(
      resolveActivityWorkspaceId(db, { explicitWorkspaceId: null, principal: { via: 'cookie' }, cookieActiveWorkspaceId: null }),
      'validation_failed',
      422,
    );
  });

  it('a Bearer/PAT caller with no explicit workspace_id is rejected WITHOUT ever querying the db (missing-workspace-for-PAT → 422)', async () => {
    await expectApiError(
      resolveActivityWorkspaceId(NEVER_DB, { explicitWorkspaceId: null, principal: { via: 'bearer' }, cookieActiveWorkspaceId: null }),
      'validation_failed',
      422,
    );
  });
});

describe('mapActivityRpcError', () => {
  it('maps activity_cursor_invalid (45214) to 400 bad_request', () => {
    try {
      mapActivityRpcError({ code: '45214', message: 'activity_cursor_invalid' });
      throw new Error('expected to throw');
    }
    catch (err) {
      expect((err as ApiError).code).toBe('bad_request');
      expect((err as ApiError).status).toBe(400);
      expect((err as ApiError).details).toEqual({ reason: 'activity_cursor_invalid' });
    }
  });

  it('maps not_workspace_member (42501) to 403 forbidden', () => {
    try {
      mapActivityRpcError({ code: '42501', message: 'not_workspace_member' });
      throw new Error('expected to throw');
    }
    catch (err) {
      expect((err as ApiError).code).toBe('forbidden');
      expect((err as ApiError).status).toBe(403);
    }
  });

  it('maps an unrecognized error code to 500 internal_error', () => {
    try {
      mapActivityRpcError({ code: '99999', message: 'boom' });
      throw new Error('expected to throw');
    }
    catch (err) {
      expect((err as ApiError).code).toBe('internal_error');
      expect((err as ApiError).status).toBe(500);
    }
  });
});

describe('deriveItemLabel / buildActivityItem (payload projection table)', () => {
  it('module.renamed uses payload.name', () => {
    expect(deriveItemLabel({ action: 'module.renamed', entity_type: 'module', payload: { name: 'Checkout', new_path: '/checkout' } })).toBe('Checkout');
  });

  it('module.renamed falls back to "a module" when name is missing (AC1 1.5 safe fallback)', () => {
    expect(deriveItemLabel({ action: 'module.renamed', entity_type: 'module', payload: {} })).toBe('a module');
  });

  it('module.moved uses payload.new_path', () => {
    expect(deriveItemLabel({ action: 'module.moved', entity_type: 'module', payload: { new_path: '/new/path' } })).toBe('/new/path');
  });

  it('atc.updated uses payload.title (post-edit title)', () => {
    expect(deriveItemLabel({ action: 'atc.updated', entity_type: 'atc', payload: { title: 'New name' } })).toBe('New name');
  });

  it('atc.created uses payload.title', () => {
    expect(deriveItemLabel({ action: 'atc.created', entity_type: 'atc', payload: { title: 'Login succeeds' } })).toBe('Login succeeds');
  });

  it('test.created uses payload.title', () => {
    expect(deriveItemLabel({ action: 'test.created', entity_type: 'test', payload: { title: 'Smoke suite' } })).toBe('Smoke suite');
  });

  it('module.description_updated always falls back generic (source payload is always {})', () => {
    expect(deriveItemLabel({ action: 'module.description_updated', entity_type: 'module', payload: {} })).toBe('a module');
  });

  it('module.archived and module.restored name the Module when the feed projected it', () => {
    expect(deriveItemLabel({ action: 'module.archived', entity_type: 'module', payload: { name: 'Checkout' } })).toBe('Checkout');
    expect(deriveItemLabel({ action: 'module.restored', entity_type: 'module', payload: { name: 'Checkout' } })).toBe('Checkout');
    expect(deriveItemLabel({ action: 'module.restored', entity_type: 'module', payload: {} })).toBe('a module');
  });

  it('BK-3318: a Module duplicate is labelled with the new Module', () => {
    expect(deriveItemLabel({ action: 'module.duplicated', entity_type: 'module', payload: { name: 'Checkout (copy)', source_name: 'Checkout' } })).toBe('Checkout (copy)');
    expect(deriveItemLabel({ action: 'module.duplicated', entity_type: 'module', payload: {} })).toBe('a module');
  });

  it('BK-3317: a User Story restore is labelled with the story\'s title', () => {
    expect(deriveItemLabel({ action: 'user_story.restored', entity_type: 'user_story', payload: { title: 'Pay by card' } })).toBe('Pay by card');
    expect(deriveItemLabel({ action: 'user_story.restored', entity_type: 'user_story', payload: { title: null } })).toBe('a user story');
  });

  it('BK-3349: a User Story move is labelled with the story\'s title', () => {
    expect(deriveItemLabel({ action: 'user_story.moved', entity_type: 'user_story', payload: { title: 'Pay by card', new_module: 'Checkout' } })).toBe('Pay by card');
    expect(deriveItemLabel({ action: 'user_story.moved', entity_type: 'user_story', payload: {} })).toBe('a user story');
  });

  it('BK-1899: a Milestone archive or restore is labelled with the Milestone\'s name', () => {
    expect(deriveItemLabel({ action: 'milestone.archived', entity_type: 'milestone', payload: { name: 'Release 1.0' } })).toBe('Release 1.0');
    expect(deriveItemLabel({ action: 'milestone.restored', entity_type: 'milestone', payload: { name: 'Release 1.0' } })).toBe('Release 1.0');
    expect(deriveItemLabel({ action: 'milestone.restored', entity_type: 'milestone', payload: {} })).toBe('a milestone');
    expect(deriveItemLabel({ action: 'test_plan.archived', entity_type: 'test_plan', payload: { name: 'Sprint 12' } })).toBe('Sprint 12');
    expect(deriveItemLabel({ action: 'test_plan.restored', entity_type: 'test_plan', payload: {} })).toBe('a test plan');
    // BK-596 — a Test's name; a rename names the Test by its new name.
    expect(deriveItemLabel({ action: 'test.archived', entity_type: 'test', payload: { title: 'Checkout - guest' } })).toBe('Checkout - guest');
    expect(deriveItemLabel({ action: 'test.restored', entity_type: 'test', payload: { title: 'Checkout - guest' } })).toBe('Checkout - guest');
    expect(deriveItemLabel({ action: 'test.renamed', entity_type: 'test', payload: { old_title: 'A', new_title: 'B' } })).toBe('B');
    expect(deriveItemLabel({ action: 'test.renamed', entity_type: 'test', payload: {} })).toBe('a test');
  });

  it('BK-2239: an automation-status change is labelled with the Test\'s name', () => {
    expect(deriveItemLabel({ action: 'test.automation_status_changed', entity_type: 'test', payload: { title: 'Checkout - guest', from_status: 'candidate', to_status: 'automated' } })).toBe('Checkout - guest');
    expect(deriveItemLabel({ action: 'test.automation_status_changed', entity_type: 'test', payload: {} })).toBe('a test');
  });

  it('BK-1835: a defect correction is labelled with the defect\'s corrected title', () => {
    expect(deriveItemLabel({ action: 'bug.corrected', entity_type: 'bug', payload: { title: 'Checkout button does nothing on the second click' } })).toBe('Checkout button does nothing on the second click');
    expect(deriveItemLabel({ action: 'bug.corrected', entity_type: 'bug', payload: {} })).toBe('a bug');
    expect(deriveItemLabel({ action: 'bug.archived', entity_type: 'bug', payload: { title: 'Test defect - ignore' } })).toBe('Test defect - ignore');
    expect(deriveItemLabel({ action: 'bug.restored', entity_type: 'bug', payload: { title: 'Test defect - ignore' } })).toBe('Test defect - ignore');
  });

  it('BK-1619: the Jira connection events name the site host, never a raw entity type', () => {
    for (const action of ['jira_connection.connected', 'jira_connection.changed', 'jira_connection.disconnected']) {
      expect(deriveItemLabel({ action, entity_type: 'workspace_jira_connection', payload: { site_host: 'acme.atlassian.net' } })).toBe('acme.atlassian.net');
      expect(deriveItemLabel({ action, entity_type: 'workspace_jira_connection', payload: {} })).toBe('the Jira connection');
    }
  });

  it('module.archived falls back generic', () => {
    expect(deriveItemLabel({ action: 'module.archived', entity_type: 'module', payload: { modules: 2, atcs: 5 } })).toBe('a module');
  });

  it('run.finished falls back generic', () => {
    expect(deriveItemLabel({ action: 'run.finished', entity_type: 'run', payload: { verdict: 'passed' } })).toBe('a run');
  });

  it('run.aborted falls back generic', () => {
    expect(deriveItemLabel({ action: 'run.aborted', entity_type: 'run', payload: { skipped_steps: 1 } })).toBe('a run');
  });

  it('buildActivityItem populates action_label from ACTION_LABELS and passes payload through unchanged', () => {
    const item = buildActivityItem({
      row: {
        id: ROW_1,
        entity_type: 'atc',
        entity_id: 'aa000000-0000-0000-0000-000000000000',
        action: 'atc.created',
        actor_user_id: USER_A,
        created_at: '2026-07-29T11:52:00+00:00',
        payload: { title: 'Login succeeds' },
      },
      actorEmail: 'alice@example.com',
      assigneeEmail: null,
    });
    expect(item.action_label).toBe('created an ATC');
    expect(item.actor).toEqual({ user_id: USER_A, email: 'alice@example.com' });
    expect(item.item).toEqual({ label: 'Login succeeds', entity_id: 'aa000000-0000-0000-0000-000000000000', href: null });
    expect(item.payload).toEqual({ title: 'Login succeeds' });
  });

  it('buildActivityItem never surfaces an email when actor_user_id is null, even if one was passed in by mistake', () => {
    const item = buildActivityItem({
      row: {
        id: ROW_1,
        entity_type: 'module',
        entity_id: null,
        action: 'module.archived',
        actor_user_id: null,
        created_at: '2026-07-29T11:52:00+00:00',
        payload: {},
      },
      actorEmail: 'should-not-appear@example.com',
      assigneeEmail: null,
    });
    expect(item.actor).toEqual({ user_id: null, email: null });
  });

  // BK-264 (Slice 4) — the 4 Bug-triage actions' dynamic action_label,
  // exercised at this layer (not just `resolveActionLabel` in isolation) so
  // the assignee-email wiring through `buildActivityItem`'s object param is
  // covered too.
  it('buildActivityItem renders bug.assigned with the resolved assignee email', () => {
    const item = buildActivityItem({
      row: {
        id: ROW_1,
        entity_type: 'bug',
        entity_id: 'cc000000-0000-0000-0000-000000000000',
        action: 'bug.assigned',
        actor_user_id: USER_A,
        created_at: '2026-08-03T11:52:00+00:00',
        payload: { previous_assignee_user_id: null, assignee_user_id: USER_B },
      },
      actorEmail: 'mateo.silva@example.com',
      assigneeEmail: 'sara.iglesias@example.com',
    });
    expect(item.action_label).toBe('assigned this defect to sara.iglesias@example.com');
  });

  it('buildActivityItem renders bug.status_changed to "closed" with the AC\'s special-cased copy, never "moved this defect to closed"', () => {
    const item = buildActivityItem({
      row: {
        id: ROW_1,
        entity_type: 'bug',
        entity_id: 'cc000000-0000-0000-0000-000000000000',
        action: 'bug.status_changed',
        actor_user_id: USER_A,
        created_at: '2026-08-03T11:52:00+00:00',
        payload: { previous_status: 'resolved', status: 'closed', assignee_user_id: USER_B },
      },
      actorEmail: 'elena.vargas@example.com',
      assigneeEmail: null,
    });
    expect(item.action_label).toBe('closed this defect');
  });
});

describe('fetchActivityPage (API design steps 4-6)', () => {
  it('cross-workspace isolation: a foreign workspace_id\'s RLS-emptied result stays an empty 200, and the actor resolver is never called', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({ list: { data: { items: [], next_cursor: null }, error: null } }, calls);

    const page = await fetchActivityPage(db, {
      workspaceId: FOREIGN_WS,
      limit: 30,
      cursorCreatedAt: null,
      cursorId: null,
    });

    expect(page).toEqual({ items: [], next_cursor: null });
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe('bunkai_list_activity');
  });

  it('always passes the full MVP allowlist explicitly (Decision 2) — never a caller-supplied or partial set', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({ list: { data: { items: [], next_cursor: null }, error: null } }, calls);

    await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    const args = calls[0].args as { p_actions: string[] };
    expect(args.p_actions).toEqual([...ACTIVITY_ALLOWED_ACTIONS]);
  });

  it('forwards limit and cursor to the RPC call args unchanged', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({ list: { data: { items: [], next_cursor: null }, error: null } }, calls);

    await fetchActivityPage(db, {
      workspaceId: WS,
      limit: 17,
      cursorCreatedAt: '2026-07-29T11:52:00+00:00',
      cursorId: ROW_1,
    });

    const args = calls[0].args as { p_workspace_id: string, p_limit: number, p_cursor_created_at: string, p_cursor_id: string };
    expect(args.p_workspace_id).toBe(WS);
    expect(args.p_limit).toBe(17);
    expect(args.p_cursor_created_at).toBe('2026-07-29T11:52:00+00:00');
    expect(args.p_cursor_id).toBe(ROW_1);
  });

  it('pagination boundary: a non-null next_cursor from the RPC round-trips through the opaque wire token', async () => {
    const db = fakeRpcDb({
      list: {
        data: { items: [], next_cursor: { created_at: '2026-07-29T11:52:00+00:00', id: ROW_2 } },
        error: null,
      },
    });

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    expect(page.next_cursor).not.toBeNull();
    const decoded = decodeActivityCursor(page.next_cursor!);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.cursor.createdAt).toBe('2026-07-29T11:52:00+00:00');
      expect(decoded.cursor.id).toBe(ROW_2);
    }
  });

  it('pagination boundary: a null next_cursor (last page) stays null on the wire', async () => {
    const db = fakeRpcDb({ list: { data: { items: [], next_cursor: null }, error: null } });
    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });
    expect(page.next_cursor).toBeNull();
  });

  it('batch-resolves distinct non-null actor ids in one call and maps emails back onto each row', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({
      list: {
        data: {
          items: [
            { id: ROW_1, entity_type: 'atc', entity_id: null, action: 'atc.created', actor_user_id: USER_A, created_at: '2026-07-29T11:52:01+00:00', payload: { title: 'A' } },
            { id: ROW_2, entity_type: 'atc', entity_id: null, action: 'atc.created', actor_user_id: USER_A, created_at: '2026-07-29T11:52:00+00:00', payload: { title: 'B' } },
          ],
          next_cursor: null,
        },
        error: null,
      },
      resolve: { data: [{ user_id: USER_A, email: 'alice@example.com' }], error: null },
    }, calls);

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    const resolveCalls = calls.filter(c => c.fn === 'bunkai_resolve_activity_actors');
    expect(resolveCalls).toHaveLength(1);
    expect((resolveCalls[0].args as { p_user_ids: string[] }).p_user_ids).toEqual([USER_A]);
    expect(page.items.every(item => item.actor.email === 'alice@example.com')).toBe(true);
  });

  // BK-264 (Slice 4) — a bug.assigned row's assignee_user_id must join the
  // SAME resolver batch as actor_user_id (ADR-0011: one resolver, one call),
  // never a second RPC round-trip.
  it('folds a bug.assigned row\'s assignee_user_id into the SAME actor-resolver batch, in one call', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({
      list: {
        data: {
          items: [
            {
              id: ROW_1,
              entity_type: 'bug',
              entity_id: 'cc000000-0000-0000-0000-000000000000',
              action: 'bug.assigned',
              actor_user_id: USER_A,
              created_at: '2026-08-03T11:52:00+00:00',
              payload: { previous_assignee_user_id: null, assignee_user_id: USER_B },
            },
          ],
          next_cursor: null,
        },
        error: null,
      },
      resolve: { data: [{ user_id: USER_A, email: 'mateo.silva@example.com' }, { user_id: USER_B, email: 'sara.iglesias@example.com' }], error: null },
    }, calls);

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    const resolveCalls = calls.filter(c => c.fn === 'bunkai_resolve_activity_actors');
    expect(resolveCalls).toHaveLength(1);
    expect((resolveCalls[0].args as { p_user_ids: string[] }).p_user_ids).toEqual([USER_A, USER_B]);
    expect(page.items[0].actor.email).toBe('mateo.silva@example.com');
    expect(page.items[0].action_label).toBe('assigned this defect to sara.iglesias@example.com');
  });

  it('BK-572: folds a member.removed row\'s removed_user_id into the same batch and labels the item with that email', async () => {
    const calls: RpcCall[] = [];
    const row = {
      id: ROW_1,
      entity_type: 'workspace_member',
      entity_id: USER_B,
      action: 'member.removed',
      actor_user_id: USER_A,
      created_at: '2026-11-02T11:52:00+00:00',
      payload: { removed_user_id: USER_B, removed_role: 'member' },
    };
    const db = fakeRpcDb({
      list: { data: { items: [row], next_cursor: null }, error: null },
      resolve: { data: [{ user_id: USER_A, email: 'ana.owner@example.com' }, { user_id: USER_B, email: 'leo@example.com' }], error: null },
    }, calls);

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    const resolveCalls = calls.filter(c => c.fn === 'bunkai_resolve_activity_actors');
    expect(resolveCalls).toHaveLength(1);
    expect((resolveCalls[0].args as { p_user_ids: string[] }).p_user_ids).toEqual([USER_A, USER_B]);
    expect(page.items[0].actor.email).toBe('ana.owner@example.com');
    expect(page.items[0].action_label).toBe('removed a teammate');
    expect(page.items[0].item).toEqual({ label: 'leo@example.com', entity_id: USER_B, href: null });
    expect(page.items[0].payload).toEqual({ removed_user_id: USER_B, removed_role: 'member' });
  });

  it('BK-2542: folds a member.role_changed row\'s user_id into the same batch and labels the item with that email', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({
      list: {
        data: {
          items: [{ id: ROW_1, entity_type: 'workspace_member', entity_id: USER_B, action: 'member.role_changed', actor_user_id: USER_A, created_at: '2026-11-27T11:52:00+00:00', payload: { user_id: USER_B, previous_role: 'viewer', role: 'member' } }],
          next_cursor: null,
        },
        error: null,
      },
      resolve: { data: [{ user_id: USER_A, email: 'ana.owner@example.com' }, { user_id: USER_B, email: 'leo@example.com' }], error: null },
    }, calls);

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    const resolveCalls = calls.filter(c => c.fn === 'bunkai_resolve_activity_actors');
    expect(resolveCalls).toHaveLength(1);
    expect((resolveCalls[0].args as { p_user_ids: string[] }).p_user_ids).toEqual([USER_A, USER_B]);
    expect(page.items[0].action_label).toBe('changed a teammate\'s role');
    expect(page.items[0].item).toEqual({ label: 'leo@example.com', entity_id: USER_B, href: null });
    expect(page.items[0].payload).toEqual({ user_id: USER_B, previous_role: 'viewer', role: 'member' });
  });

  it('BK-3100: a billing row has no actor, triggers no actor lookup and labels the item with its payload date', async () => {
    const calls: RpcCall[] = [];
    const row = {
      id: ROW_1,
      entity_type: 'workspace',
      entity_id: WS,
      action: 'workspace.subscription_cancel_scheduled',
      actor_user_id: null,
      created_at: '2026-12-04T14:04:52+00:00',
      payload: { ends_at: '2027-01-04T14:04:52+00:00' },
    };
    const db = fakeRpcDb({ list: { data: { items: [row], next_cursor: null }, error: null } }, calls);

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    expect(calls.filter(c => c.fn === 'bunkai_resolve_activity_actors')).toHaveLength(0);
    expect(page.items[0].actor).toEqual({ user_id: null, email: null });
    expect(page.items[0].action_label).toBe('scheduled the subscription cancellation');
    expect(page.items[0].item).toEqual({ label: 'ends 2027-01-04 14:04 UTC', entity_id: WS, href: null });
  });

  it('BK-3100: the billing allowlist reaches the RPC and each billing item label falls back safely', () => {
    expect(ACTIVITY_ALLOWED_ACTIONS).toContain('workspace.payment_failed');
    const base = { entity_type: 'workspace' };
    expect(deriveItemLabel({ ...base, action: 'workspace.plan_upgraded', payload: { plan: 'cloud', seat_quantity: 5 } })).toBe('Cloud plan');
    expect(deriveItemLabel({ ...base, action: 'workspace.plan_downgraded', payload: { plan: 'community' } })).toBe('Community plan');
    expect(deriveItemLabel({ ...base, action: 'workspace.payment_failed', payload: { grace_ends_at: '2026-12-11T10:00:00+00:00' } })).toBe('grace period ends 2026-12-11 10:00 UTC');
    expect(deriveItemLabel({ ...base, action: 'workspace.payment_failed', payload: {} })).toBe('the workspace');
    expect(deriveItemLabel({ ...base, action: 'workspace.subscription_cancel_scheduled', payload: {} })).toBe('the workspace');
    expect(deriveItemLabel({ ...base, action: 'workspace.subscription_resumed', payload: {} })).toBe('the workspace');
  });

  it('BK-572: an unresolved removed teammate falls back to "a former member", never a raw id', async () => {
    const db = fakeRpcDb({
      list: {
        data: {
          items: [{ id: ROW_1, entity_type: 'workspace_member', entity_id: USER_B, action: 'member.removed', actor_user_id: USER_A, created_at: '2026-11-02T11:52:00+00:00', payload: { removed_user_id: USER_B, removed_role: 'viewer' } }],
          next_cursor: null,
        },
        error: null,
      },
      resolve: { data: [{ user_id: USER_A, email: 'ana.owner@example.com' }], error: null },
    });
    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });
    expect(page.items[0].item.label).toBe('a former member');
  });

  it('skips the actor-resolver RPC entirely when every row has a null actor', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({
      list: {
        data: {
          items: [{ id: ROW_1, entity_type: 'module', entity_id: null, action: 'module.archived', actor_user_id: null, created_at: '2026-07-29T11:52:00+00:00', payload: {} }],
          next_cursor: null,
        },
        error: null,
      },
    }, calls);

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    expect(calls.some(c => c.fn === 'bunkai_resolve_activity_actors')).toBe(false);
    expect(page.items[0].actor).toEqual({ user_id: null, email: null });
  });

  it('resolves an actor missing from the actor-resolver response to a safe null email (never a crash)', async () => {
    const db = fakeRpcDb({
      list: {
        data: {
          items: [{ id: ROW_1, entity_type: 'atc', entity_id: null, action: 'atc.created', actor_user_id: USER_B, created_at: '2026-07-29T11:52:00+00:00', payload: { title: 'X' } }],
          next_cursor: null,
        },
        error: null,
      },
      // The resolver returns zero rows (e.g. a departed user) — the route must
      // not throw, must fall back to `email: null`.
      resolve: { data: [], error: null },
    });

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });
    expect(page.items[0].actor).toEqual({ user_id: USER_B, email: null });
  });

  it('run.aborted.reason is absent from the response body (Risk R3) — the RPC\'s real projection carries skipped_steps only', async () => {
    const db = fakeRpcDb({
      list: {
        data: {
          items: [{
            id: ROW_1,
            entity_type: 'run',
            entity_id: 'bb000000-0000-0000-0000-000000000000',
            action: 'run.aborted',
            actor_user_id: USER_A,
            created_at: '2026-07-29T11:52:00+00:00',
            // Exactly what migration 0045_activity_stream.sql's `case (action)`
            // projects for run.aborted — `reason` is never selected there.
            payload: { skipped_steps: 2 },
          }],
          next_cursor: null,
        },
        error: null,
      },
      resolve: { data: [{ user_id: USER_A, email: 'alice@example.com' }], error: null },
    });

    const page = await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    expect(Object.keys(page.items[0].payload).sort()).toEqual(['skipped_steps']);
    expect(JSON.stringify(page)).not.toMatch(/reason/i);
  });

  it('propagates a bunkai_list_activity RPC error through mapActivityRpcError', async () => {
    const db = fakeRpcDb({ list: { data: null, error: { code: '45214', message: 'activity_cursor_invalid' } } });
    await expectApiError(
      fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null }),
      'bad_request',
      400,
    );
  });

  it('propagates a bunkai_resolve_activity_actors RPC error through mapActivityRpcError', async () => {
    const db = fakeRpcDb({
      list: {
        data: {
          items: [{ id: ROW_1, entity_type: 'atc', entity_id: null, action: 'atc.created', actor_user_id: USER_A, created_at: '2026-07-29T11:52:00+00:00', payload: { title: 'A' } }],
          next_cursor: null,
        },
        error: null,
      },
      resolve: { data: null, error: { code: '42501', message: 'not_workspace_member' } },
    });
    await expectApiError(
      fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null }),
      'forbidden',
      403,
    );
  });
});

describe('route.ts source guard (Risk R2 — admin-client route regression)', () => {
  const source = readFileSync(new URL('./route.ts', import.meta.url), 'utf-8');

  it('never imports lib/supabase/admin — the caller\'s own principal.db (getAuth) is the ONLY Supabase client this route may construct', () => {
    // A structural check, not a string-ban: the route's own comment
    // legitimately DISCUSSES createAdminClient (why not to use it here), so
    // asserting on the import path — the only way the symbol could actually
    // reach a call site — is the precise regression guard, not a substring
    // match that would also flag the explanatory comment.
    expect(source).not.toMatch(/@lib\/supabase\/admin/);
  });

  it('obtains its Supabase client from getAuth(ctx), not a fresh client construction', () => {
    expect(source).toMatch(/getAuth\(ctx\)/);
    expect(source).toMatch(/\{\s*principal,\s*db\s*\}\s*=\s*getAuth\(ctx\)/);
  });
});

describe('BK-3101 narrowing the feed by kind', () => {
  const EMPTY_LIST = { data: { items: [], next_cursor: null }, error: null };

  it('passes only the actions of the chosen kind to the RPC', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({ list: EMPTY_LIST }, calls);

    await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null, kind: 'runs' });

    expect((calls[0].args as { p_actions: string[] }).p_actions).toEqual([...ACTIVITY_KIND_ACTIONS.runs]);
  });

  it('keeps the full allowlist when no kind is given', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({ list: EMPTY_LIST }, calls);

    await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null, kind: null });

    expect((calls[0].args as { p_actions: string[] }).p_actions).toEqual([...ACTIVITY_ALLOWED_ACTIONS]);
  });

  it('a kind other than billing never asks who the caller is', async () => {
    expect(await resolveCallerActivityKind(NEVER_DB, { workspaceId: WS, kind: 'bugs' })).toBe('bugs');
    expect(await resolveCallerActivityKind(NEVER_DB, { workspaceId: WS, kind: undefined })).toBeNull();
  });

  it('billing stays billing for the Owner', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({ owner: { data: true, error: null } }, calls);

    expect(await resolveCallerActivityKind(db, { workspaceId: WS, kind: 'billing' })).toBe('billing');
    expect(calls).toEqual([{ fn: 'bunkai_is_workspace_owner', args: { ws_id: WS } }]);
  });

  it('billing asked by a non-Owner falls back to the full feed', async () => {
    const db = fakeRpcDb({ owner: { data: false, error: null } });

    expect(await resolveCallerActivityKind(db, { workspaceId: WS, kind: 'billing' })).toBeNull();
  });

  it('a failed owner check is a 500, never a silent full feed', async () => {
    const db = fakeRpcDb({ owner: { data: null, error: { message: 'boom' } } });

    await expectApiError(resolveCallerActivityKind(db, { workspaceId: WS, kind: 'billing' }), 'internal_error', 500);
  });

  it('parses a single lower-case kind and leaves it out when absent', () => {
    expect(parseActivityParams(new URLSearchParams('kind=runs')).kind).toBe('runs');
    expect(parseActivityParams(new URLSearchParams('')).kind).toBeUndefined();
  });

  it('rejects an unknown, mixed-case, empty or repeated kind', () => {
    for (const query of ['kind=nope', 'kind=Runs', 'kind=', 'kind=runs&kind=bugs']) {
      expect(() => parseActivityParams(new URLSearchParams(query))).toThrow();
    }
  });
});

async function expectApiError(promise: Promise<unknown>, code: ApiErrorCode, status: number): Promise<void> {
  try {
    await promise;
    throw new Error('expected an ApiError but none was thrown');
  }
  catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(code);
    expect((err as ApiError).status).toBe(status);
  }
}

describe('BK-3217 narrowing the feed by person', () => {
  const EMPTY_LIST = { data: { items: [], next_cursor: null }, error: null };
  const MEMBER = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

  it('sends the person to the RPC only when one is chosen', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({ list: EMPTY_LIST }, calls);

    await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null, person: MEMBER });
    await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null, person: null });
    await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: null, cursorId: null });

    expect((calls[0].args as { p_person?: string }).p_person).toBe(MEMBER);
    expect('p_person' in (calls[1].args as object)).toBe(false);
    expect('p_person' in (calls[2].args as object)).toBe(false);
  });

  it('keeps the kind actions and the cursor beside the person', async () => {
    const calls: RpcCall[] = [];
    const db = fakeRpcDb({ list: EMPTY_LIST }, calls);

    await fetchActivityPage(db, { workspaceId: WS, limit: 30, cursorCreatedAt: '2026-01-01T00:00:00Z', cursorId: ROW_1, kind: 'runs', person: MEMBER });

    expect(calls[0].args).toMatchObject({
      p_workspace_id: WS,
      p_person: MEMBER,
      p_cursor_created_at: '2026-01-01T00:00:00Z',
      p_cursor_id: ROW_1,
      p_actions: [...ACTIVITY_KIND_ACTIONS.runs],
    });
  });

  it('parses one person id and lower-cases it', () => {
    expect(parseActivityParams(new URLSearchParams(`person=${MEMBER}`)).person).toBe(MEMBER);
    expect(parseActivityParams(new URLSearchParams(`person=${MEMBER.toUpperCase()}`)).person).toBe(MEMBER);
    expect(parseActivityParams(new URLSearchParams('')).person).toBeUndefined();
  });

  it('rejects a malformed, padded, empty or repeated person', () => {
    const queries = [
      'person=leo@kata.test',
      'person=not-an-id',
      `person=%20${MEMBER}`,
      `person=${MEMBER}%20`,
      'person=',
      `person=${MEMBER}&person=${MEMBER}`,
      `person=${MEMBER}&person=${USER_A}`,
      `person=${MEMBER}'%20or%20'1'='1`,
    ];
    for (const query of queries) {
      expect(() => parseActivityParams(new URLSearchParams(query))).toThrow();
    }
  });

  it('keeps the kind and the person together', () => {
    const parsed = parseActivityParams(new URLSearchParams(`kind=bugs&person=${MEMBER}`));
    expect(parsed.kind).toBe('bugs');
    expect(parsed.person).toBe(MEMBER);
  });

  it('hands the parsed person to the page fetch in the route source', () => {
    expect(readFileSync(new URL('./route.ts', import.meta.url), 'utf8')).toMatch(/person:\s*query\.person \?\? null/);
  });
});

describe('BK-3218 the address of the item an entry is about', () => {
  const ATC_ID = 'aa000000-0000-4000-8000-000000000001';
  const BUG_ID = 'aa000000-0000-4000-8000-000000000002';
  const GONE_BUG_ID = 'aa000000-0000-4000-8000-000000000003';
  const PROJECT = 'bb000000-0000-4000-8000-000000000001';
  const MODULE_ID = 'cc000000-0000-4000-8000-000000000001';

  function row(id: string, entityType: string, entityId: string | null, action: string, payload: Record<string, unknown>) {
    return { id, entity_type: entityType, entity_id: entityId, action, actor_user_id: null, created_at: '2026-12-18T10:00:00+00:00', payload };
  }

  const ROWS = [
    row(ROW_1, 'atc', ATC_ID, 'atc.created', { title: 'Pay with a saved card' }),
    row(ROW_2, 'bug', BUG_ID, 'bug.status_changed', { to_status: 'closed' }),
    row('66666666-6666-4666-8666-666666666666', 'bug', GONE_BUG_ID, 'bug.status_changed', { to_status: 'closed' }),
    row('77777777-7777-4777-8777-777777777777', 'module', MODULE_ID, 'module.renamed', { name: 'Payments' }),
  ];

  function dbWithTables(calls: string[]): SupabaseClient<Database> {
    const rpcDb = fakeRpcDb({ list: { data: { items: ROWS, next_cursor: null }, error: null } });
    const tables: Record<string, unknown[]> = {
      atcs: [{ id: ATC_ID, project_id: PROJECT }],
      bugs: [{ id: BUG_ID, project_id: PROJECT }],
      projects: [{ id: PROJECT, slug: 'checkout' }],
    };
    return {
      rpc: (rpcDb as unknown as { rpc: unknown }).rpc,
      from(table: string) {
        calls.push(table);
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          then: (resolve: (value: unknown) => void) => resolve({ data: tables[table] ?? [], error: null }),
        };
        return chain;
      },
    } as unknown as SupabaseClient<Database>;
  }

  it('carries the page of each item, and none for a Module or a deleted Bug', async () => {
    const tables: string[] = [];
    const page = await fetchActivityPage(dbWithTables(tables), {
      workspaceId: WS,
      limit: 30,
      cursorCreatedAt: null,
      cursorId: null,
      withItemHrefs: true,
    });

    expect(page.items.map(item => item.item.href)).toEqual([
      `/projects/checkout/atcs/${ATC_ID}`,
      `/projects/checkout/bugs/${BUG_ID}`,
      null,
      null,
    ]);
  });

  it('resolves the whole page together: one read per item type and one for the Projects', async () => {
    const tables: string[] = [];
    await fetchActivityPage(dbWithTables(tables), {
      workspaceId: WS,
      limit: 30,
      cursorCreatedAt: null,
      cursorId: null,
      withItemHrefs: true,
    });

    expect(tables.sort()).toEqual(['atcs', 'bugs', 'projects']);
  });

  it('leaves every address empty and reads no table when the caller does not ask for them', async () => {
    const tables: string[] = [];
    const page = await fetchActivityPage(dbWithTables(tables), {
      workspaceId: WS,
      limit: 30,
      cursorCreatedAt: null,
      cursorId: null,
    });

    expect(page.items.every(item => item.item.href === null)).toBe(true);
    expect(tables).toEqual([]);
  });

  it('asks for the addresses from the route and from the Activity page', () => {
    expect(readFileSync(new URL('./route.ts', import.meta.url), 'utf8')).toMatch(/withItemHrefs:\s*true/);
    expect(readFileSync(new URL('../../../(app)/activity/page.tsx', import.meta.url), 'utf8')).toMatch(/withItemHrefs:\s*true/);
  });

  it('documents item.href in the OpenAPI schema', () => {
    expect(readFileSync(new URL('./route.openapi.ts', import.meta.url), 'utf8')).toMatch(/href:\s*z\.string\(\)\.nullable\(\)/);
  });
});
