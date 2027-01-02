import type { ActivityAction } from '@lib/activity/constants';
import { BILLING_ACTIVITY_ACTIONS } from '@lib/activity/constants';

export const ACTIVITY_KINDS = [
  'modules',
  'atcs',
  'tests',
  'runs',
  'bugs',
  'milestones',
  'plans',
  'members',
  'workspace',
  'billing',
] as const;

export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const ALL_ACTIVITY_LABEL = 'All activity';

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  modules: 'Modules',
  atcs: 'ATCs',
  tests: 'Tests',
  runs: 'Runs',
  bugs: 'Bugs',
  milestones: 'Milestones',
  plans: 'Test Plans',
  members: 'Members',
  workspace: 'Workspace',
  billing: 'Billing',
};

export const ACTIVITY_KIND_ACTIONS: Record<ActivityKind, readonly ActivityAction[]> = {
  modules: [
    'module.renamed',
    'module.description_updated',
    'module.moved',
    'module.archived',
    'module.restored',
    'module.duplicated',
    'user_story.restored',
    'user_story.moved',
  ],
  atcs: ['atc.created', 'atc.updated', 'atc.archived', 'atc.restored'],
  tests: [
    'test.created',
    'test.renamed',
    'test.archived',
    'test.restored',
    'test.automation_status_changed',
  ],
  runs: ['run.finished', 'run.aborted'],
  bugs: [
    'bug.assigned',
    'bug.reassigned',
    'bug.unassigned',
    'bug.status_changed',
    'bug.corrected',
    'bug.archived',
    'bug.restored',
  ],
  milestones: ['milestone.archived', 'milestone.restored'],
  plans: ['test_plan.archived', 'test_plan.restored'],
  members: ['member.removed', 'member.role_changed'],
  workspace: [
    'export.requested',
    'export.downloaded',
    'jira_connection.connected',
    'jira_connection.changed',
    'jira_connection.disconnected',
  ],
  billing: BILLING_ACTIVITY_ACTIONS,
};

export function isActivityKind(value: unknown): value is ActivityKind {
  return typeof value === 'string' && (ACTIVITY_KINDS as readonly string[]).includes(value);
}

export function visibleActivityKinds(canSeeBilling: boolean): readonly ActivityKind[] {
  return canSeeBilling ? ACTIVITY_KINDS : ACTIVITY_KINDS.filter(kind => kind !== 'billing');
}

export function resolveActivityKind(
  raw: string | readonly string[] | null | undefined,
  canSeeBilling: boolean,
): ActivityKind | null {
  if (!isActivityKind(raw)) {
    return null;
  }
  return visibleActivityKinds(canSeeBilling).includes(raw) ? raw : null;
}
