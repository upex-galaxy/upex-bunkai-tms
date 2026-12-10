import { parseWorkspaceName, WORKSPACE_NAME_COPY, workspaceNameMessage } from '@lib/workspaces/name';

export type RenameWorkspaceOutcome
  = | { kind: 'renamed', name: string }
    | { kind: 'invalid', message: string }
    | { kind: 'forbidden', message: string }
    | { kind: 'error', message: string };

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

interface ValidationBody {
  error?: { details?: unknown }
}

async function validationMessage(response: Response, name: string): Promise<string> {
  const json = await response.json().catch(() => null) as ValidationBody | null;
  const details = json?.error?.details;
  const first = Array.isArray(details) ? details[0] as { message?: unknown } | undefined : undefined;
  if (typeof first?.message === 'string' && first.message.length > 0) {
    return first.message;
  }
  const parsed = parseWorkspaceName(name);
  return parsed.ok ? WORKSPACE_NAME_COPY.invalidCharacters : workspaceNameMessage(parsed.issue);
}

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
    return { kind: 'invalid', message: await validationMessage(response, name) };
  }
  return { kind: 'error', message: WORKSPACE_NAME_COPY.saveFailed };
}
