import type { MeterState } from '@lib/billing/plan-tiers';
import type { WorkspacePlan } from '@lib/types';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { effectiveSeatLimit, meterState, PLAN_TIERS } from '@lib/billing/plan-tiers';
import { chatRoster } from '@lib/supabase/rpc';

// BK-232 — plan-limit warnings. One module owns what the banner (approaching
// the cap) and the modal (the cap refused an action) say, so every plan-limited
// resource reads the same numbers and the same role split. Projects are the
// first resource; a later one adds a key to `PlanLimitResource` and its copy.
//
// Every read here goes through the CALLER's client: workspaces, grace periods
// and projects are member-readable under RLS, `bunkai_is_workspace_owner` and
// `bunkai_chat_roster` assert membership themselves (ADR-0012), and the
// effective plan comes from the same SQL function the enforcement trigger and
// the BK-229 meters use (ADR-0021), so a grace-ended workspace shows Community
// numbers everywhere.

type Client = SupabaseClient<Database>;

export type PlanLimitResource = 'projects' | 'seats';

export type PlanLimitReason = 'project_limit_reached' | 'seat_limit_reached';

const REASON: Record<PlanLimitResource, PlanLimitReason> = {
  projects: 'project_limit_reached',
  seats: 'seat_limit_reached',
};

export interface PlanLimitOwner {
  user_id: string
  // Bunkai stores no display name; the email is the one owner identity a
  // member can already read (`bunkai_chat_roster`, migration 0104).
  email: string
}

// The `details` object of the 422 `project_limit_reached` and
// `seat_limit_reached` envelopes.
export interface PlanLimitDetails {
  reason: PlanLimitReason
  resource: PlanLimitResource
  plan: WorkspacePlan
  limit: number | null
  used: number
  is_owner: boolean
  owners: PlanLimitOwner[]
}

const RESOURCE_NOUN: Record<PlanLimitResource, { plural: string, singular: string }> = {
  projects: { plural: 'projects', singular: 'project' },
  seats: { plural: 'seats', singular: 'seat' },
};

function isPlan(value: unknown): value is WorkspacePlan {
  return value === 'community' || value === 'cloud' || value === 'enterprise';
}

export interface EffectivePlanUsage {
  plan: WorkspacePlan
  limit: number | null
}

// The plan whose limits apply right now (grace aware, ADR-0021). `null` when the
// workspace row is not visible to the caller.
async function loadEffectivePlan(db: Client, workspaceId: string): Promise<{ plan: WorkspacePlan, purchasedSeats: number | null } | null> {
  const [workspace, grace] = await Promise.all([
    db.from('workspaces').select('plan, purchased_seats').eq('id', workspaceId).maybeSingle(),
    db.from('workspace_grace_periods').select('ends_at').eq('workspace_id', workspaceId).maybeSingle(),
  ]);
  const stored = workspace.data?.plan;
  if (workspace.error || !stored) {
    return null;
  }
  const { data, error } = await db.rpc('bunkai_effective_plan', {
    p_plan: stored,
    p_grace_ends_at: grace.data?.ends_at ?? null as unknown as string,
  });
  if (error || !isPlan(data)) {
    return null;
  }
  return { plan: data, purchasedSeats: workspace.data?.purchased_seats ?? null };
}

export async function loadEffectiveProjectPlan(db: Client, workspaceId: string): Promise<EffectivePlanUsage | null> {
  const effective = await loadEffectivePlan(db, workspaceId);
  return effective && { plan: effective.plan, limit: PLAN_TIERS[effective.plan].projectLimit };
}

// Purchased seats apply to Cloud only, exactly as bunkai_enforce_seat_limit reads them (migration 0152).
export async function loadEffectiveSeatPlan(db: Client, workspaceId: string): Promise<EffectivePlanUsage | null> {
  const effective = await loadEffectivePlan(db, workspaceId);
  if (!effective) {
    return null;
  }
  const purchased = effective.plan === 'cloud' ? effective.purchasedSeats : null;
  return { plan: effective.plan, limit: effectiveSeatLimit(PLAN_TIERS[effective.plan], purchased) };
}

export async function countProjects(db: Client, workspaceId: string): Promise<number> {
  const { count } = await db
    .from('projects')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId);
  return count ?? 0;
}

// Must count exactly what bunkai_enforce_seat_limit counts (migration 0152).
export async function countSeats(db: Client, workspaceId: string): Promise<number> {
  const [members, invites] = await Promise.all([
    db.from('workspace_members').select('user_id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('status', 'active'),
    db.from('workspace_invites').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).is('accepted_at', null).is('revoked_at', null).gt('expires_at', new Date().toISOString()),
  ]);
  return (members.count ?? 0) + (invites.count ?? 0);
}

export async function loadOwnership(db: Client, workspaceId: string): Promise<{ isOwner: boolean, owners: PlanLimitOwner[] }> {
  const [ownerCheck, roster] = await Promise.all([
    db.rpc('bunkai_is_workspace_owner', { ws_id: workspaceId }),
    chatRoster(db, { workspaceId }),
  ]);
  const owners = (roster.data ?? [])
    .filter(row => row.role === 'owner' && row.email)
    .map(row => ({ user_id: row.user_id, email: row.email }));
  return { isOwner: ownerCheck.data === true, owners };
}

// What the API puts in `details` when the trigger refuses a creation (45700).
// Read live on every attempt, so a retry after an upgrade needs no cache
// bust; a retry that beats the webhook gets the same details again.
export async function buildProjectLimitDetails(db: Client, workspaceId: string): Promise<PlanLimitDetails> {
  const [effective, used, ownership] = await Promise.all([
    loadEffectiveProjectPlan(db, workspaceId),
    countProjects(db, workspaceId),
    loadOwnership(db, workspaceId),
  ]);
  const plan = effective?.plan ?? 'community';
  return {
    reason: REASON.projects,
    resource: 'projects',
    plan,
    limit: effective ? effective.limit : PLAN_TIERS.community.projectLimit,
    used,
    is_owner: ownership.isOwner,
    owners: ownership.owners,
  };
}

export async function buildSeatLimitDetails(db: Client, workspaceId: string): Promise<PlanLimitDetails> {
  const [effective, used, ownership] = await Promise.all([
    loadEffectiveSeatPlan(db, workspaceId),
    countSeats(db, workspaceId),
    loadOwnership(db, workspaceId),
  ]);
  return {
    reason: REASON.seats,
    resource: 'seats',
    plan: effective?.plan ?? 'community',
    limit: effective ? effective.limit : PLAN_TIERS.community.seatLimit,
    used,
    is_owner: ownership.isOwner,
    owners: ownership.owners,
  };
}

export function ownerLabel(owners: PlanLimitOwner[]): string | null {
  if (owners.length === 0) {
    return null;
  }
  return owners.map(o => o.email).join(', ');
}

// Role-aware API message. Owners are pointed at the upgrade; everyone else is
// told who to ask and is never shown a checkout.
export function projectLimitMessage(details: Pick<PlanLimitDetails, 'is_owner' | 'owners'>): string {
  return limitMessage('projects', details);
}

export function seatLimitMessage(details: Pick<PlanLimitDetails, 'is_owner' | 'owners'>): string {
  return limitMessage('seats', details);
}

const LIMIT_COPY: Record<PlanLimitResource, { base: string, upgrade: string }> = {
  projects: { base: 'This workspace has reached its plan\'s project limit.', upgrade: 'Upgrade to create more projects.' },
  seats: { base: 'This workspace has no free seat left on its plan: active members and pending invitations each hold one. Revoking an invitation or removing a member frees a seat.', upgrade: 'Or upgrade to invite more teammates.' },
};

function limitMessage(resource: PlanLimitResource, details: Pick<PlanLimitDetails, 'is_owner' | 'owners'>): string {
  const { base, upgrade } = LIMIT_COPY[resource];
  if (details.is_owner) {
    return `${base} ${upgrade}`;
  }
  const label = ownerLabel(details.owners);
  return label
    ? `${base} Ask the workspace owner (${label}) to upgrade.`
    : `${base} Ask the workspace owner to upgrade.`;
}

export interface PlanLimitView {
  resource: PlanLimitResource
  state: MeterState
  used: number
  limit: number | null
  planName: string
}

// The state the banner renders. Approaching = 80% or more; at the cap the
// banner turns into a non-blocking "limit reached" notice. Unlimited plans
// never warn.
export function planLimitView(resource: PlanLimitResource, plan: WorkspacePlan, used: number, limit: number | null): PlanLimitView {
  return { resource, state: meterState(used, limit), used, limit, planName: PLAN_TIERS[plan].displayName };
}

export function usageLine(resource: PlanLimitResource, used: number, limit: number | null): string {
  const { plural } = RESOURCE_NOUN[resource];
  return limit === null ? `${used} ${plural} used` : `${used} of ${limit} ${plural} used`;
}

export function resourceNoun(resource: PlanLimitResource): { plural: string, singular: string } {
  return RESOURCE_NOUN[resource];
}

export interface ResourceCopy {
  creating: string
  creatingOne: string
  verb: string
  note: string
  untouched: string
  untouchedDetail: string
}

const RESOURCE_COPY: Record<PlanLimitResource, ResourceCopy> = {
  projects: {
    creating: 'creating a new project',
    creatingOne: 'creating a new one',
    verb: 'create',
    note: '',
    untouched: 'Your existing projects are untouched.',
    untouchedDetail: 'Your existing projects and their data are untouched: limits only gate new ones.',
  },
  seats: {
    creating: 'inviting a new teammate',
    creatingOne: 'inviting a new teammate',
    verb: 'invite',
    note: 'A pending invitation holds a seat until it is accepted, revoked or expires.',
    untouched: 'Current members are untouched. A pending invitation holds a seat until it is accepted, revoked or expires, so revoking an invitation or removing a member frees one.',
    untouchedDetail: 'Current members are untouched. A pending invitation holds a seat until it is accepted, revoked or expires, so revoking an invitation or removing a member frees one.',
  },
};

export function resourceCopy(resource: PlanLimitResource): ResourceCopy {
  return RESOURCE_COPY[resource];
}

// Only projects turn read-only over the cap (ADR-0028); members never do.
export function readOnlyOverCount(resource: PlanLimitResource, used: number, limit: number | null): number {
  return resource === 'projects' ? overLimitCount(used, limit) : 0;
}

// The same `count - limit` the database lock derives (ADR-0028).
export function overLimitCount(used: number, limit: number | null): number {
  return limit === null ? 0 : Math.max(0, used - limit);
}

export function readOnlyLine(resource: PlanLimitResource, over: number): string {
  const { plural, singular } = RESOURCE_NOUN[resource];
  return over === 1
    ? `Your oldest ${singular} is read-only. It stays viewable and nothing was deleted.`
    : `Your ${over} oldest ${plural} are read-only. They stay viewable and nothing was deleted.`;
}

// Narrows an untyped error `details` value (client side) to PlanLimitDetails.
export function parsePlanLimitDetails(value: unknown): PlanLimitDetails | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const v = value as Record<string, unknown>;
  if ((v.resource !== 'projects' && v.resource !== 'seats') || v.reason !== REASON[v.resource] || !isPlan(v.plan)) {
    return null;
  }
  const resource = v.resource;
  if (typeof v.used !== 'number' || (v.limit !== null && typeof v.limit !== 'number')) {
    return null;
  }
  const owners = Array.isArray(v.owners)
    ? v.owners.filter((o): o is PlanLimitOwner => typeof o === 'object' && o !== null && typeof (o as PlanLimitOwner).email === 'string')
    : [];
  return {
    reason: REASON[resource],
    resource,
    plan: v.plan,
    limit: v.limit,
    used: v.used,
    is_owner: v.is_owner === true,
    owners,
  };
}
