import type { QueryCall, QueryResult, RpcHandler } from '@lib/billing/test-doubles';
import { ApiError } from '@lib/api/error-envelope';
import { buildProjectLimitDetails, buildSeatLimitDetails, overLimitCount, parsePlanLimitDetails, planLimitView, projectLimitMessage, readOnlyLine, readOnlyOverCount, seatLimitMessage, usageLine } from '@lib/billing/plan-limit';
import { fakeSupabase, WORKSPACE_ID } from '@lib/billing/test-doubles';
import { describe, expect, test } from 'bun:test';
import { seatLimitReached } from '../../app/api/v1/workspaces/[id]/invites/response';
import { projectLimitReached } from '../../app/api/v1/workspaces/[id]/projects/response';

// BK-232 — plan-limit copy, thresholds and the details the API sends with a
// refused project creation. Database behaviour (the trigger itself) is covered
// by the live isolation suites; here the Supabase client is a recording double.

const OWNER = { user_id: 'u-owner', email: 'mateo@acme.test', role: 'owner' };
const MEMBER = { user_id: 'u-member', email: 'elena@acme.test', role: 'member' };

interface World {
  plan: string
  graceEndsAt?: string | null
  projects: number
  isOwner: boolean
  roster: Array<{ user_id: string, email: string, role: string }>
}

function db(world: World) {
  const resolver = (call: QueryCall): QueryResult | undefined => {
    if (call.table === 'workspaces') { return { data: { plan: world.plan }, error: null }; }
    if (call.table === 'workspace_grace_periods') {
      return { data: world.graceEndsAt ? { ends_at: world.graceEndsAt } : null, error: null };
    }
    if (call.table === 'projects') {
      return { data: null, error: null, count: world.projects } as QueryResult;
    }
    return undefined;
  };
  const rpcs: Record<string, RpcHandler> = {
    bunkai_effective_plan: args => ({
      // The SQL function: a Cloud workspace past its grace end reads as community.
      data: args.p_plan === 'cloud' && typeof args.p_grace_ends_at === 'string' && Date.parse(args.p_grace_ends_at) <= Date.now() ? 'community' : args.p_plan,
      error: null,
    }),
    bunkai_is_workspace_owner: () => ({ data: world.isOwner, error: null }),
    bunkai_chat_roster: () => ({ data: world.roster, error: null }),
  };
  return fakeSupabase(resolver, rpcs);
}

describe('planLimitView thresholds', () => {
  test('Cloud: 38 and 39 of 50 are silent (78%), 40 of 50 is the first warning', () => {
    expect(planLimitView('projects', 'cloud', 38, 50).state).toBe('normal');
    expect(planLimitView('projects', 'cloud', 39, 50).state).toBe('normal');
    expect(planLimitView('projects', 'cloud', 40, 50).state).toBe('warning');
    expect(planLimitView('projects', 'cloud', 49, 50).state).toBe('warning');
    expect(planLimitView('projects', 'cloud', 50, 50).state).toBe('limit-reached');
  });

  test('Community: 2 of 3 is silent (67%), 3 of 3 is the limit; the 80% band is unreachable for projects', () => {
    expect(planLimitView('projects', 'community', 2, 3).state).toBe('normal');
    expect(planLimitView('projects', 'community', 3, 3).state).toBe('limit-reached');
  });

  test('Enterprise is unlimited and never warns', () => {
    expect(planLimitView('projects', 'enterprise', 500, null).state).toBe('normal');
  });

  test('carries the display name, never the storage literal', () => {
    expect(planLimitView('projects', 'community', 3, 3).planName).toBe('Community');
  });
});

describe('projectLimitMessage', () => {
  test('owner is pointed at the upgrade', () => {
    expect(projectLimitMessage({ is_owner: true, owners: [] })).toContain('Upgrade to create more projects.');
  });

  test('a non-owner is told who to ask, with no upgrade wording', () => {
    const message = projectLimitMessage({ is_owner: false, owners: [{ user_id: 'u', email: 'mateo@acme.test' }] });
    expect(message).toContain('Ask the workspace owner (mateo@acme.test) to upgrade.');
    expect(message).not.toContain('Upgrade to create');
  });

  test('several owners are all named; none falls back to the generic ask', () => {
    expect(projectLimitMessage({ is_owner: false, owners: [{ user_id: 'a', email: 'a@x.test' }, { user_id: 'b', email: 'b@x.test' }] })).toContain('a@x.test, b@x.test');
    expect(projectLimitMessage({ is_owner: false, owners: [] })).toContain('Ask the workspace owner to upgrade.');
  });
});

describe('usageLine', () => {
  test('"3 of 3 projects used"', () => {
    expect(usageLine('projects', 3, 3)).toBe('3 of 3 projects used');
  });
});

describe('buildProjectLimitDetails', () => {
  test('member at the Community cap: 3 of 3, owner named, not owner', async () => {
    const { client } = db({ plan: 'community', projects: 3, isOwner: false, roster: [OWNER, MEMBER] });
    expect(await buildProjectLimitDetails(client, WORKSPACE_ID)).toEqual({
      reason: 'project_limit_reached',
      resource: 'projects',
      plan: 'community',
      limit: 3,
      used: 3,
      is_owner: false,
      owners: [{ user_id: 'u-owner', email: 'mateo@acme.test' }],
    });
  });

  test('owner at the cap is flagged so the UI can offer the upgrade', async () => {
    const { client } = db({ plan: 'community', projects: 3, isOwner: true, roster: [OWNER] });
    expect((await buildProjectLimitDetails(client, WORKSPACE_ID)).is_owner).toBe(true);
  });

  test('grace ended on a Cloud workspace reports Community numbers (ADR-0021), not Cloud', async () => {
    const { client } = db({ plan: 'cloud', graceEndsAt: '2020-01-01T00:00:00.000Z', projects: 10, isOwner: true, roster: [OWNER] });
    const details = await buildProjectLimitDetails(client, WORKSPACE_ID);
    expect(details.plan).toBe('community');
    expect(details.limit).toBe(3);
    expect(details.used).toBe(10);
  });

  test('an upgrade is visible on the very next attempt: the plan is read live, nothing is cached', async () => {
    const world: World = { plan: 'community', projects: 3, isOwner: false, roster: [OWNER] };
    const { client } = db(world);
    expect((await buildProjectLimitDetails(client, WORKSPACE_ID)).limit).toBe(3);
    world.plan = 'cloud';
    expect((await buildProjectLimitDetails(client, WORKSPACE_ID)).limit).toBe(50);
  });

  test('an owner without an email row is not listed; the roster is the only identity source', async () => {
    const { client } = db({ plan: 'community', projects: 3, isOwner: false, roster: [{ user_id: 'u-x', email: '', role: 'owner' }] });
    expect((await buildProjectLimitDetails(client, WORKSPACE_ID)).owners).toEqual([]);
  });
});

describe('projectLimitReached (the 422 the route sends)', () => {
  test('keeps the contract: 422 project_limit_reached, enriched details, role-aware message', async () => {
    const { client } = db({ plan: 'community', projects: 3, isOwner: false, roster: [OWNER] });
    const err = await projectLimitReached(client, WORKSPACE_ID);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(422);
    expect(err.code).toBe('project_limit_reached');
    expect(err.message).toContain('mateo@acme.test');
    expect((err.details as { used: number }).used).toBe(3);
  });

  test('a failure while reading the context still yields the plain 422, never a 500', async () => {
    const broken = {
      from: () => { throw new Error('boom'); },
      rpc: async () => { throw new Error('boom'); },
    } as unknown as Parameters<typeof projectLimitReached>[0];
    const err = await projectLimitReached(broken, WORKSPACE_ID);
    expect(err.status).toBe(422);
    expect(err.details).toEqual({ reason: 'project_limit_reached' });
  });
});

describe('parsePlanLimitDetails', () => {
  test('accepts what the API sends and rejects a bare or foreign details object', () => {
    const sent = { reason: 'project_limit_reached', resource: 'projects', plan: 'cloud', limit: 50, used: 50, is_owner: true, owners: [{ user_id: 'u', email: 'a@x.test' }] };
    expect(parsePlanLimitDetails(sent)?.limit).toBe(50);
    expect(parsePlanLimitDetails({ reason: 'project_limit_reached' })).toBeNull();
    expect(parsePlanLimitDetails({ reason: 'name_too_short' })).toBeNull();
    expect(parsePlanLimitDetails(undefined)).toBeNull();
  });
});

describe('overLimitCount and readOnlyLine (BK-2496)', () => {
  test('counts the projects beyond the limit, never below zero, none on an unlimited plan', () => {
    expect(overLimitCount(4, 3)).toBe(1);
    expect(overLimitCount(3, 3)).toBe(0);
    expect(overLimitCount(1, 3)).toBe(0);
    expect(overLimitCount(80, null)).toBe(0);
  });

  test('singular and plural read-only lines', () => {
    expect(readOnlyLine('projects', 1)).toBe('Your oldest project is read-only. It stays viewable and nothing was deleted.');
    expect(readOnlyLine('projects', 3)).toBe('Your 3 oldest projects are read-only. They stay viewable and nothing was deleted.');
  });
});

describe('seats (BK-1734)', () => {
  interface SeatWorld {
    plan: string
    purchasedSeats: number | null
    graceEndsAt?: string | null
    members: number
    pendingInvites: number
    isOwner: boolean
  }

  function seatDb(world: SeatWorld) {
    const resolver = (call: QueryCall): QueryResult | undefined => {
      if (call.table === 'workspaces') { return { data: { plan: world.plan, purchased_seats: world.purchasedSeats }, error: null }; }
      if (call.table === 'workspace_grace_periods') {
        return { data: world.graceEndsAt ? { ends_at: world.graceEndsAt } : null, error: null };
      }
      if (call.table === 'workspace_members') {
        return { data: null, error: null, count: world.members } as QueryResult;
      }
      if (call.table === 'workspace_invites') {
        return { data: null, error: null, count: world.pendingInvites } as QueryResult;
      }
      return undefined;
    };
    return fakeSupabase(resolver, {
      bunkai_effective_plan: args => ({
        data: args.p_plan === 'cloud' && typeof args.p_grace_ends_at === 'string' && Date.parse(args.p_grace_ends_at) <= Date.now() ? 'community' : args.p_plan,
        error: null,
      }),
      bunkai_is_workspace_owner: () => ({ data: world.isOwner, error: null }),
      bunkai_chat_roster: () => ({ data: [OWNER], error: null }),
    });
  }

  test('a seat is an active member or a pending invite, counted as the trigger counts it', async () => {
    const { client, calls } = seatDb({ plan: 'community', purchasedSeats: null, members: 3, pendingInvites: 2, isOwner: false });
    expect(await buildSeatLimitDetails(client, WORKSPACE_ID)).toEqual({
      reason: 'seat_limit_reached',
      resource: 'seats',
      plan: 'community',
      limit: 5,
      used: 5,
      is_owner: false,
      owners: [{ user_id: 'u-owner', email: 'mateo@acme.test' }],
    });
    const members = calls.find(c => c.table === 'workspace_members');
    expect(members?.filters).toContainEqual(['status', 'eq', 'active']);
    const invites = calls.find(c => c.table === 'workspace_invites');
    expect(invites?.filters).toContainEqual(['accepted_at', 'is', null]);
    expect(invites?.filters).toContainEqual(['revoked_at', 'is', null]);
    expect(invites?.filters.some(([column, op]) => column === 'expires_at' && op === 'gt')).toBe(true);
  });

  test('Cloud caps at the purchased seats, not the flat 25', async () => {
    const { client } = seatDb({ plan: 'cloud', purchasedSeats: 8, members: 8, pendingInvites: 0, isOwner: true });
    expect((await buildSeatLimitDetails(client, WORKSPACE_ID)).limit).toBe(8);
  });

  test('purchased seats apply to Cloud only, as the trigger reads them', async () => {
    const enterprise = seatDb({ plan: 'enterprise', purchasedSeats: 12, members: 12, pendingInvites: 0, isOwner: true });
    expect((await buildSeatLimitDetails(enterprise.client, WORKSPACE_ID)).limit).toBeNull();
    const community = seatDb({ plan: 'community', purchasedSeats: 12, members: 5, pendingInvites: 0, isOwner: true });
    expect((await buildSeatLimitDetails(community.client, WORKSPACE_ID)).limit).toBe(5);
  });

  test('a Cloud workspace past its grace end is capped at the Community 5, whatever it purchased', async () => {
    const { client } = seatDb({ plan: 'cloud', purchasedSeats: 20, graceEndsAt: '2020-01-01T00:00:00.000Z', members: 6, pendingInvites: 0, isOwner: true });
    const details = await buildSeatLimitDetails(client, WORKSPACE_ID);
    expect(details.plan).toBe('community');
    expect(details.limit).toBe(5);
  });

  test('the 422 message points the owner at the upgrade and an admin at the owner', () => {
    expect(seatLimitMessage({ is_owner: true, owners: [] })).toBe('This workspace has no free seat left on its plan: active members and pending invitations each hold one. Revoking an invitation or removing a member frees a seat. Or upgrade to invite more teammates.');
    expect(seatLimitMessage({ is_owner: false, owners: [{ user_id: 'u', email: 'mateo@acme.test' }] }))
      .toBe('This workspace has no free seat left on its plan: active members and pending invitations each hold one. Revoking an invitation or removing a member frees a seat. Ask the workspace owner (mateo@acme.test) to upgrade.');
  });

  test('parsePlanLimitDetails accepts a seat refusal and rejects a mismatched reason', () => {
    const sent = { reason: 'seat_limit_reached', resource: 'seats', plan: 'community', limit: 5, used: 5, is_owner: false, owners: [] };
    expect(parsePlanLimitDetails(sent)?.resource).toBe('seats');
    expect(parsePlanLimitDetails({ ...sent, reason: 'project_limit_reached' })).toBeNull();
  });

  test('members never turn read-only, so seats over the cap print no read-only count', () => {
    expect(readOnlyOverCount('seats', 7, 5)).toBe(0);
    expect(readOnlyOverCount('projects', 4, 3)).toBe(1);
  });
});

describe('seatLimitReached (the 422 the invite route sends)', () => {
  test('422 seat_limit_reached with the seat details', async () => {
    const resolver = (call: QueryCall): QueryResult | undefined => {
      if (call.table === 'workspaces') { return { data: { plan: 'community', purchased_seats: null }, error: null }; }
      if (call.table === 'workspace_members') { return { data: null, error: null, count: 5 } as QueryResult; }
      if (call.table === 'workspace_invites') { return { data: null, error: null, count: 0 } as QueryResult; }
      return undefined;
    };
    const { client } = fakeSupabase(resolver, {
      bunkai_effective_plan: args => ({ data: args.p_plan, error: null }),
      bunkai_is_workspace_owner: () => ({ data: true, error: null }),
      bunkai_chat_roster: () => ({ data: [OWNER], error: null }),
    });
    const err = await seatLimitReached(client, WORKSPACE_ID);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(422);
    expect(err.code).toBe('seat_limit_reached');
    expect(err.message).toContain('Or upgrade to invite more teammates.');
    expect((err.details as { resource: string, used: number })).toMatchObject({ resource: 'seats', used: 5 });
  });

  test('a failure while reading the context still yields the plain 422', async () => {
    const broken = {
      from: () => { throw new Error('boom'); },
      rpc: async () => { throw new Error('boom'); },
    } as unknown as Parameters<typeof seatLimitReached>[0];
    const err = await seatLimitReached(broken, WORKSPACE_ID);
    expect(err.status).toBe(422);
    expect(err.details).toEqual({ reason: 'seat_limit_reached' });
  });
});
