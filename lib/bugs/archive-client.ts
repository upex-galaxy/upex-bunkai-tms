interface ApiErrorBody {
  error?: { message?: string, details?: { reason?: string } }
}

interface ArchiveResponseBody {
  changed?: unknown
  bug?: { module?: { archived_at?: string | null } | null }
}

export type BugArchiveOutcome
  = | { ok: true, changed: boolean, moduleArchived: boolean }
    | { ok: false, errorMessage: string };

export function bugArchiveErrorMessage(status: number, body: ApiErrorBody): string {
  if (status === 403) {
    return 'You do not have permission to archive or restore defects in this workspace.';
  }
  if (status === 404) {
    return 'This defect is no longer available.';
  }
  return body.error?.message ?? 'The server did not say why.';
}

async function send(bugId: string, action: 'archive' | 'restore'): Promise<BugArchiveOutcome> {
  try {
    const response = await fetch(`/api/v1/bugs/${bugId}/${action}`, { method: 'POST' });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, errorMessage: bugArchiveErrorMessage(response.status, (body ?? {}) as ApiErrorBody) };
    }
    const result = (body ?? {}) as ArchiveResponseBody;
    return { ok: true, changed: result.changed === true, moduleArchived: result.bug?.module?.archived_at != null };
  }
  catch {
    return { ok: false, errorMessage: 'Network error.' };
  }
}

export async function archiveBug(bugId: string): Promise<BugArchiveOutcome> {
  return send(bugId, 'archive');
}

export async function restoreBug(bugId: string): Promise<BugArchiveOutcome> {
  return send(bugId, 'restore');
}
