import type { Principal } from '@lib/api/principal';
import { ApiError } from '@lib/api/error-envelope';

export type WorkspaceScopedResource
  = | 'project'
    | 'bug'
    | 'module'
    | 'user_story'
    | 'acceptance_criterion'
    | 'atc'
    | 'test'
    | 'test_plan'
    | 'milestone'
    | 'environment'
    | 'run'
    | 'run_step';

export type TokenWorkspacePrincipal = Pick<Principal, 'via' | 'workspaceId'>;
export type ResourceTokenWorkspacePrincipal = Pick<Principal, 'via' | 'workspaceId' | 'db'>;

interface ResourceSpec {
  table:
    | 'projects'
    | 'bugs'
    | 'modules'
    | 'user_stories'
    | 'acceptance_criteria'
    | 'atcs'
    | 'tests'
    | 'test_plans'
    | 'milestones'
    | 'project_environments'
    | 'runs'
    | 'run_steps'
  select: string
  path: readonly string[]
  notFoundMessage: string
  notFoundDetails?: Record<string, unknown>
  resolveErrorMessage: string
}

const RESOURCE_SPECS: Record<WorkspaceScopedResource, ResourceSpec> = {
  project: {
    table: 'projects',
    select: 'workspace_id',
    path: ['workspace_id'],
    notFoundMessage: 'Project not found.',
    resolveErrorMessage: 'Failed to resolve the Project.',
  },
  bug: {
    table: 'bugs',
    select: 'workspace_id',
    path: ['workspace_id'],
    notFoundMessage: 'Bug not found.',
    notFoundDetails: { reason: 'not_found' },
    resolveErrorMessage: 'Failed to resolve the Bug.',
  },
  module: {
    table: 'modules',
    select: 'projects!inner(workspace_id)',
    path: ['projects', 'workspace_id'],
    notFoundMessage: 'Module not found.',
    resolveErrorMessage: 'Failed to resolve the Module.',
  },
  user_story: {
    table: 'user_stories',
    select: 'modules!inner(projects!inner(workspace_id))',
    path: ['modules', 'projects', 'workspace_id'],
    notFoundMessage: 'User story not found.',
    resolveErrorMessage: 'Failed to resolve the User Story.',
  },
  acceptance_criterion: {
    table: 'acceptance_criteria',
    select: 'user_stories!inner(modules!inner(projects!inner(workspace_id)))',
    path: ['user_stories', 'modules', 'projects', 'workspace_id'],
    notFoundMessage: 'Acceptance criterion not found.',
    resolveErrorMessage: 'Failed to resolve the Acceptance Criterion.',
  },
  atc: {
    table: 'atcs',
    select: 'projects!inner(workspace_id)',
    path: ['projects', 'workspace_id'],
    notFoundMessage: 'ATC not found.',
    resolveErrorMessage: 'Failed to resolve the ATC.',
  },
  test: {
    table: 'tests',
    select: 'workspace_id',
    path: ['workspace_id'],
    notFoundMessage: 'Test not found.',
    resolveErrorMessage: 'Failed to resolve the Test.',
  },
  test_plan: {
    table: 'test_plans',
    select: 'workspace_id',
    path: ['workspace_id'],
    notFoundMessage: 'Test plan not found.',
    resolveErrorMessage: 'Failed to resolve the Test Plan.',
  },
  milestone: {
    table: 'milestones',
    select: 'workspace_id',
    path: ['workspace_id'],
    notFoundMessage: 'Milestone not found.',
    resolveErrorMessage: 'Failed to resolve the Milestone.',
  },
  environment: {
    table: 'project_environments',
    select: 'projects!inner(workspace_id)',
    path: ['projects', 'workspace_id'],
    notFoundMessage: 'Environment not found.',
    resolveErrorMessage: 'Failed to resolve the Environment.',
  },
  run: {
    table: 'runs',
    select: 'workspace_id',
    path: ['workspace_id'],
    notFoundMessage: 'Run not found.',
    resolveErrorMessage: 'Failed to resolve the Run.',
  },
  run_step: {
    table: 'run_steps',
    select: 'run_atcs!inner(runs!inner(workspace_id))',
    path: ['run_atcs', 'runs', 'workspace_id'],
    notFoundMessage: 'Run step not found.',
    notFoundDetails: { reason: 'not_found' },
    resolveErrorMessage: 'Failed to resolve the Run Step.',
  },
};

function extractWorkspaceId(row: unknown, path: readonly string[]): string | null {
  let current: unknown = row;
  for (const key of path) {
    if (Array.isArray(current)) {
      current = current[0];
    }
    if (current === null || typeof current !== 'object' || !(key in current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'string' ? current : null;
}

export function assertTokenWorkspaceMatch(
  principal: TokenWorkspacePrincipal,
  targetWorkspaceId: string,
): void {
  if (principal.via !== 'bearer' || principal.workspaceId === null) {
    return;
  }
  if (targetWorkspaceId.toLowerCase() !== principal.workspaceId.toLowerCase()) {
    throw new ApiError('forbidden', 'This token is scoped to a different workspace.', {
      details: { reason: 'token_workspace_mismatch' },
    });
  }
}

export async function assertResourceTokenWorkspace(
  principal: ResourceTokenWorkspacePrincipal,
  resource: WorkspaceScopedResource,
  id: string,
): Promise<void> {
  if (principal.via !== 'bearer' || principal.workspaceId === null) {
    return;
  }
  const spec = RESOURCE_SPECS[resource];
  const { data, error } = await principal.db
    .from(spec.table)
    .select(spec.select)
    .eq('id', id)
    .maybeSingle();
  if (error) {
    throw new ApiError('internal_error', spec.resolveErrorMessage);
  }
  if (!data) {
    throw new ApiError(
      'not_found',
      spec.notFoundMessage,
      spec.notFoundDetails ? { details: spec.notFoundDetails } : undefined,
    );
  }
  const workspaceId = extractWorkspaceId(data, spec.path);
  if (!workspaceId) {
    throw new ApiError('internal_error', spec.resolveErrorMessage);
  }
  assertTokenWorkspaceMatch(principal, workspaceId);
}
