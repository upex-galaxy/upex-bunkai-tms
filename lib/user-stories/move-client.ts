export interface UserStoryMove {
  changed: boolean
  atcs_moved: number
  atcs_archived: number
}

export type UserStoryMoveResult
  = | { ok: true, move: UserStoryMove }
    | { ok: false, errorMessage: string };

async function send(storyId: string, body: { module_id: string, dry_run?: true }): Promise<UserStoryMoveResult> {
  try {
    const response = await fetch(`/api/v1/user-stories/${storyId}/move`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const failure = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, errorMessage: failure.error?.message ?? 'The server did not say why.' };
    }
    return { ok: true, move: await response.json() as UserStoryMove };
  }
  catch {
    return { ok: false, errorMessage: 'Network error.' };
  }
}

export async function previewUserStoryMove(storyId: string, moduleId: string): Promise<UserStoryMoveResult> {
  return send(storyId, { module_id: moduleId, dry_run: true });
}

export async function moveUserStory(storyId: string, moduleId: string): Promise<UserStoryMoveResult> {
  return send(storyId, { module_id: moduleId });
}
