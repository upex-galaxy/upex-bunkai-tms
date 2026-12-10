import { parseWorkspaceName, WORKSPACE_NAME_COPY, workspaceNameMessage } from '@lib/workspaces/name';

export type RenameWorkspaceOutcome
  = | { kind: 'renamed', name: string }
    | { kind: 'invalid', message: string }
    | { kind: 'forbidden', message: string }
    | { kind: 'error', message: string };

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export async function renameWorkspace(
  { workspaceId, name }: { workspaceId: string, name: string },
  fetchImpl: FetchLike = fetch,
): Promise<RenameWorkspaceOutcome> {
  let response: Response;
  try {
    response = await fetchImpl(`/api/v1/workspaces/${workspaceId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  }
  catch {
    return { kind: 'error', message: WORKSPACE_NAME_COPY.saveFailed };
  }

  if (response.ok) {
    const json = await response.json().catch(() => null) as { workspace?: { name?: unknown } } | null;
    const stored = json?.workspace?.name;
    return { kind: 'renamed', name: typeof stored === 'string' ? stored : name };
  }
  if (response.status === 403) {
    return { kind: 'forbidden', message: WORKSPACE_NAME_COPY.notAllowed };
  }
  if (response.status === 422) {
    const parsed = parseWorkspaceName(name);
    return { kind: 'invalid', message: parsed.ok ? WORKSPACE_NAME_COPY.saveFailed : workspaceNameMessage(parsed.issue) };
  }
  return { kind: 'error', message: WORKSPACE_NAME_COPY.saveFailed };
}
